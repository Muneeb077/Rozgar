/**
 * Grounding verifier (SYSTEM_DESIGN §2 "Tailoring engine", SECURITY §4.5). Pure, no AI.
 *
 * The model's tailoring draft is untrusted. Every bullet must cite a real pool item that belongs to
 * the chosen entry, and every number, percentage, date, skill/technology, title, employer or other
 * proper noun, credential and scope claim in the rewrite must appear in the **cited source** (the
 * bullet plus its own heading's title/org/dates/location). Look-alike or invisible characters the
 * source does not have, rewrites that share too little with the source, and out-of-bounds lengths are
 * rejected too. A rejected rewrite falls back to the original bullet; a bullet that cites nothing
 * usable is dropped. Each rejection is a `GroundingIssue`.
 *
 * Skill claims (terms.ts): every lexicon / pool / job term is detected case-insensitively on word
 * boundaries (`rust`, `go`, `spark` count like `Rust`, `Go`, `Spark`). Each must be named by the
 * cited source, where an ordinary English word never stands in for a technology (`next` does not
 * back Next.js). One exception (product decision 2026-11-12): a skill from the user's skill pool may
 * be added to a bullet when the **same entry** (another of its bullets, its title or organisation,
 * its own heading text) already mentions that skill. A pool skill that only another entry or only
 * the Skills section mentions stays out of the bullet.
 *
 * Structure rules: entries must be top-level pool items of the section they are listed in (contact
 * is never selectable), duplicates are dropped, sections follow the master layout order, education
 * and experience are always present, an entry whose bullets were all rejected keeps its master
 * bullets, and skills must exist verbatim in the pool (`poolSkills`).
 */
import type { ContentItem, ContentSection } from '../../shared/contracts/content';
import type { GroundingIssue, GroundingIssueKind, TailoredSection } from '../../shared/contracts/tailoring';
import type { ResumeSelection } from '../resume/renderer';
import { poolSkills } from '../resume/skills';
import {
  BRAND_WORDS,
  canonicalSkillKey,
  CLAIM_PHRASES,
  CREDENTIAL_WORDS,
  GENERIC_TECH_KEYS,
  KNOWN_ORGANISATIONS,
  KNOWN_PROPER_NOUNS,
  MONTH_WORDS,
  ROLE_WORDS,
  SAFE_LEADING_WORDS,
  SCOPE_WORDS,
  TECH_TERM_WORDS,
  TITLE_WORDS,
} from './lexicon';
import { extractNumbers, isNumberToken, isNumberWord, supported } from './numbers';
import { FUNCTION_WORDS, GENERIC_FORMS, knownForm, lemmaSet } from './prose-words';
import { isSupplementary } from './pool-context';
import { detectTerms, splitJoined, termContext, termGrounded, termIndex, type Term, type TermContext, type TermIndex } from './terms';
import { canon, canonCase, caseTokens, clean, containsPhrase, stripBold, suspiciousChars, words, type CaseToken } from './text';

export { splitJoined } from './terms';

export interface DraftBullet {
  sourceItemId: string;
  text: string;
}
export interface DraftItem {
  itemId: string;
  bullets: readonly DraftBullet[];
}
export interface DraftSection {
  section: ContentSection;
  items: readonly DraftItem[];
}
/** What the model (or the user, in `saveDraft`) proposes. */
export interface TailorDraft {
  sections: readonly DraftSection[];
  skills: readonly string[];
}

export interface GroundingOptions {
  /** Extra terms that count as skill claims (e.g. the skills extracted from the job posting). */
  extraTerms?: readonly string[];
  /** Section order of the master layout; default summary, education, experience, project, skills. */
  sectionOrder?: readonly ContentSection[];
  /** Sections that are always rendered (master bullets if the draft omits them). Default education, experience. */
  requiredSections?: readonly ContentSection[];
  /** Max bullets per entry (default 8). */
  maxBulletsPerItem?: number;
  /** The posting's company: its name counts as an organisation name (round 4, B2-X01). */
  companyName?: string;
}

export interface GroundingResult {
  selection: ResumeSelection;
  issues: GroundingIssue[];
}

export interface Violation {
  kind: GroundingIssueKind;
  detail: string;
}

const DEFAULT_ORDER: readonly ContentSection[] = ['summary', 'education', 'experience', 'project', 'skills'];
const SELECTABLE = new Set<ContentSection>(['summary', 'education', 'experience', 'project', 'skills']);
const MAX_ISSUES = 200;
const MAX_BULLET_CHARS = 1000;
const STOP = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'by', 'at', 'from', 'as', 'into', 'so',
  'that', 'this', 'it', 'its', 'is', 'are', 'was', 'were', 'be', 'been', 'which', 'while', 'across', 'through',
  'using', 'via', 'over', 'their', 'our', 'every', 'each', 'all', 'any', 'can', 'could', 'never', 'not', 'no',
]);

const clip = (s: string, n = 1000) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const stem = (w: string) => (w.length > 5 ? w.replace(/(ing|ed|es|ly|s)$/, '') : w);
const plainLength = (s: string) => stripBold(s).replace(/\s+/g, ' ').trim().length;

/**
 * The text a bullet may draw on: the bullet itself plus its own heading's title/org/location/dates.
 * The heading's free text is not included (for an imported project it is an untrusted README excerpt).
 */
export function sourceContext(source: ContentItem, parent: ContentItem | null): string {
  const parts = [source.text];
  const heading = parent ?? (source.parentId === null ? source : null);
  if (heading) {
    const f = heading.fields;
    parts.push(f.title ?? '', f.org ?? '', f.location ?? '', f.startDate ?? '', f.endDate ?? '');
  }
  return parts.filter((p) => p !== '').join(' \n ');
}

/**
 * The entry a bullet belongs to, for the skill-addition rule: everything the entry says (all of its
 * bullets, its title and organisation, and its own heading text unless that is an imported README
 * excerpt) and the user's pool skills.
 */
export interface EntryGrounding {
  ctx: TermContext;
  /** Canonical keys of the pool's skills. */
  poolSkillKeys: ReadonlySet<string>;
  /** B2-F01: words of the entry's own organisation, the only name an employer context may use. */
  org: readonly string[];
  /**
   * Round 4 (B2-X01): name words of the pool's organisations and the posting's company. With
   * `KNOWN_ORGANISATIONS` and `BRAND_WORDS`, a rewrite may not mention one more often than its source.
   */
  nameWords: ReadonlySet<string>;
}

/** Words that do not identify an organisation on their own ("Data" of "Lighthouse Data Systems"). */
const GENERIC_ORG_WORDS = new Set([
  'the', 'and', 'of', 'for', 'a', 'an', 'in', 'on', 'at', 'to', 'de', 'la', 'le', 'du', 'des', 'et',
  'inc', 'incorporated', 'ltd', 'limited', 'llc', 'llp', 'lp', 'corp', 'corporation', 'co', 'plc', 'gmbh', 'ulc', 'ltee', 'sa', 'ag',
  'data', 'systems', 'system', 'solutions', 'technologies', 'technology', 'tech', 'software', 'labs', 'lab', 'group', 'services',
  'consulting', 'digital', 'global', 'international', 'company', 'partners', 'studio', 'studios', 'university', 'college', 'school',
  'institute', 'academy', 'bank', 'financial', 'health', 'media', 'networks', 'cloud', 'platform', 'analytics', 'ventures',
  'capital', 'holdings', 'industries', 'enterprises', 'research', 'center', 'centre', 'foundation', 'canada', 'north', 'america',
]);

/** Letters and digits only, split on anything else ("Shopify-HQ" → shopify, hq; "Stripe's" → stripe, s). */
export const nameTokens = (s: string): string[] => canon(s).split(/[^\p{L}\p{N}+#]+/u).filter((x) => x !== '');

/** Identifying words of organisation names (generic words dropped; a name made only of generic words keeps them all). */
export function orgNameWords(names: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const n of names) {
    const ws = nameTokens(n).filter((w) => w.length >= 2);
    const id = ws.filter((w) => !GENERIC_ORG_WORDS.has(w));
    for (const w of id.length > 0 ? id : ws) out.add(w);
  }
  return out;
}

/** Text of an entry for the skill-addition rule. */
export function entryText(pool: readonly ContentItem[], top: ContentItem): string {
  const parts = [top.fields.title ?? '', top.fields.org ?? ''];
  if (!isSupplementary(top)) parts.push(top.text);
  for (const c of pool) if (c.parentId === top.id) parts.push(c.text);
  return parts.filter((p) => p.trim() !== '').join(' \n ');
}

export function entryGrounding(pool: readonly ContentItem[], top: ContentItem, poolSkillKeys?: ReadonlySet<string>, nameWords?: ReadonlySet<string>): EntryGrounding {
  return {
    ctx: termContext(entryText(pool, top)),
    poolSkillKeys: poolSkillKeys ?? new Set(poolSkills(pool).map(canonicalSkillKey)),
    org: words(top.fields.org ?? ''),
    nameWords: nameWords ?? poolNameWords(pool),
  };
}

/** Words of a brand skill that do not identify it on their own ("CI" of "GitLab CI", "Test" of "Google Test"). */
const GENERIC_SKILL_WORDS = new Set([
  'test', 'tests', 'testing', 'ci', 'cd', 'actions', 'pages', 'app', 'apps', 'api', 'apis', 'sdk', 'js', 'ui', 'db',
  'web', 'code', 'server', 'office', 'ads', 'sql', 'studio', 'engine', 'connect', 'functions', 'pay', 'payments',
]);

/**
 * Round 5 (B2-E05, user decision 2026-11-17): name words of the pool skills that are brands. A skill
 * is a brand when it is written with a capital letter and is not a generic technology
 * (`GENERIC_TECH_KEYS`): "Okta", "Plaid", "Square", "Tableau", "Docker", "Jira" are brands, "React",
 * "PostgreSQL", "JWT" are not. `BRAND_WORDS` stays an extra source.
 */
export function brandSkillWords(skills: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const s of skills) {
    if (!/\p{Lu}/u.test(s) || GENERIC_TECH_KEYS.has(canonicalSkillKey(s))) continue;
    const ws = nameTokens(s).filter((w) => w.length >= 2 && !/^\d+$/.test(w));
    const id = ws.filter((w) => !GENERIC_ORG_WORDS.has(w) && !GENERIC_SKILL_WORDS.has(w));
    for (const w of id.length > 0 ? id : ws) out.add(w);
  }
  return out;
}

/**
 * Name words of every organisation in the pool, of the pool's brand skills (round 5) and of the
 * posting's company, when given.
 */
export function poolNameWords(pool: readonly ContentItem[], companyName?: string): Set<string> {
  const orgs = pool.filter((i) => i.parentId === null && i.fields.org).map((i) => i.fields.org!);
  const out = orgNameWords(companyName ? [...orgs, companyName] : orgs);
  for (const w of brandSkillWords(poolSkills(pool))) out.add(w);
  return out;
}

/**
 * Round 4 (B2-X01, user decision 2026-11-17): the first organisation or brand name the rewrite
 * mentions more often than its source (bullet + heading), or null. So a rewrite never adds a name the
 * source bullet does not have, and never repeats one ("Integrated Stripe payments as a Stripe engineer").
 */
export function extraNameMention(rewrite: string, contextText: string, nameWords: ReadonlySet<string>): string | null {
  const isName = (w: string) => KNOWN_ORGANISATIONS.has(w) || BRAND_WORDS.has(w) || nameWords.has(w);
  const count = (s: string) => {
    const m = new Map<string, number>();
    for (const w of nameTokens(s)) if (isName(w)) m.set(w, (m.get(w) ?? 0) + 1);
    return m;
  };
  const src = count(contextText);
  for (const [w, n] of count(rewrite)) if (n > (src.get(w) ?? 0)) return w;
  return null;
}

const indexCache = new WeakMap<readonly Term[], TermIndex>();
function indexFor(terms: readonly Term[]): TermIndex {
  let ix = indexCache.get(terms);
  if (!ix) {
    ix = termIndex(terms);
    indexCache.set(terms, ix);
  }
  return ix;
}

/** Round 5: first-person words a cited prose sentence may use (cover-letter body, screening answers). */
export const PROSE_WORDS: ReadonlySet<string> = new Set(['i', "i'm", "i've", "i'd", "i'll", 'me', 'my', 'mine', 'myself']);
/** Round 5: words that may open a prose sentence (with `SAFE_LEADING_WORDS` and `-ed`/`-ing` verbs). */
const PROSE_LEADING = new Set(['most', 'recently', 'today', 'beyond', 'outside', 'alongside', 'together', 'there', 'since', 'because', 'although', 'before', 'besides', 'moreover', 'additionally', 'finally', 'overall', 'ultimately', 'again', 'one', 'two', 'three', 'first', 'second', 'then', 'later', 'earlier', 'previously']);

export interface CheckOptions {
  /**
   * Round 5: the rewrite is a first-person prose sentence that cites this source (letter body, open
   * answer). The same checks apply; "I"/"my" and a few sentence openers are not names, and the
   * overlap step also counts short words and needs at least two traceable words (one for a
   * one-word sentence), so "I'm gay." or "I am deaf." never pass on stop words alone.
   *
   * Round 6 (B2-G01/G04/G05): prose also has the content-word budget (prose-words.ts): every word
   * must be a function word, a number, a word of the cited source, a word of `poolSkillWords`, or a
   * generic word.
   */
  prose?: boolean;
  /** Round 6: forms (`lemmaSet`) of the words of the user's pool skills, for the prose budget. */
  poolSkillWords?: ReadonlySet<string>;
  /** Round 6: words of the cited entry's location; they never count as the two traceable words. */
  placeWords?: ReadonlySet<string>;
}

/**
 * Round 6 (B2-G01, G04, G05): the first word of a prose sentence that is outside the content-word
 * budget, or null. Allowed: function words, numbers, words of the cited source (`srcForms`), of the
 * pool's skills and of the generic list, each with simple inflections; a joined token ("co-op",
 * "end-to-end", "CI/CD") passes when the whole token or each of its parts does.
 */
export function outsideBudget(rw: readonly string[], srcForms: ReadonlySet<string>, skillForms: ReadonlySet<string>): string | null {
  const ok = (w: string) =>
    w === '' || FUNCTION_WORDS.has(w) || isNumberToken(w) || isNumberWord(w) || knownForm(w, srcForms) || knownForm(w, skillForms) || knownForm(w, GENERIC_FORMS);
  for (const w of rw) {
    if (ok(w)) continue;
    const parts = w.split(/[-/.']+/);
    if (parts.length > 1 && parts.every(ok)) continue;
    return w;
  }
  return null;
}

/**
 * Why `rewrite` is not supported by `contextText`, or null if it is. `terms` are skill claims beyond
 * the built-in lexicon (pool skills, job skills). With `entry`, a pool skill the same entry already
 * mentions may be added.
 */
export function checkRewrite(
  rewrite: string,
  sourceText: string,
  contextText: string,
  terms: readonly Term[] = [],
  entry?: EntryGrounding,
  opts: CheckOptions = {},
): Violation | null {
  const prose = opts.prose === true;
  const norm = (s: string) => canon(s).replace(/\s+/g, ' ').trim();
  if (norm(rewrite) === norm(sourceText) && suspiciousChars(rewrite).every((c) => sourceText.includes(c))) return null;
  const ctx = termContext(contextText);
  const stems = new Set([...ctx.wordSet].map(stem));

  // 1. Look-alike / invisible characters (and digits of another script) the source does not have.
  const srcSuspicious = new Set(suspiciousChars(contextText));
  const bad = suspiciousChars(rewrite).filter((c) => !srcSuspicious.has(c));
  if (bad.length > 0) {
    // The word that carries a look-alike letter (invisible characters sit between words).
    const raw = rewrite.normalize('NFKC');
    const word = [...raw.matchAll(/[\p{L}\p{N}+#.]+/gu)].map((m) => m[0]).find((w) => bad.some((c) => w.includes(c))) ?? '';
    const folded = words(word);
    const isSkill =
      folded.length > 0 &&
      ([...TECH_TERM_WORDS, ...terms].some((t) => containsPhrase(folded, t.words)) || ctx.keys.has(canonicalSkillKey(word)));
    return {
      kind: isSkill ? 'unsupported_skill' : 'unsupported_claim',
      detail: `look-alike or hidden characters${word ? ` in "${clip(clean(word), 80)}"` : ''}`,
    };
  }

  // 2. Numbers and dates (`12k` = `12,000`, `$2 million` = `$2M`; see numbers.ts).
  const srcNums = extractNumbers(contextText);
  for (const n of extractNumbers(rewrite)) {
    if (!supported(n, srcNums)) return { kind: n.year ? 'unsupported_date' : 'unsupported_number', detail: n.raw };
  }
  const rw = words(rewrite);
  for (const w of rw) {
    if (MONTH_WORDS.has(w) && !ctx.wordSet.has(w)) return { kind: 'unsupported_date', detail: w };
  }

  // 3. Skills and technologies (built-in lexicon + pool/job terms), in any letter case.
  const rwCtx = termContext(rewrite);
  /** Words of pool skills added under the same-entry rule (bold and overlap steps). */
  const added = new Set<string>();
  /**
   * Token positions of those skills (B2-R01): only the skill's own span is exempt from the
   * proper-noun step, so "Google Cloud" grounds the skill but never "at Google" elsewhere.
   */
  const addedSpans = new Set<number>();
  /** Token positions of the rewrite's skill terms ("Google Cloud", "Excel"): grounded in this step. */
  const skillSpans = new Set<number>();
  for (const d of detectTerms(rewrite, indexFor(terms), { strictRelevant: true })) {
    for (const t of d.tokens) skillSpans.add(t);
    const w = d.words[0]!;
    let ok = termGrounded(ctx, d.term);
    // An ordinary word the source uses too, and no more often ("go live" stays "go live").
    if (!ok && d.form === 'plain') ok = ctx.counts.has(w) && ctx.counts.get(w)! >= (rwCtx.counts.get(w) ?? 0);
    if (!ok && entry) {
      const isPoolSkill = entry.poolSkillKeys.has(canonicalSkillKey(d.term.term)) || entry.poolSkillKeys.has(canonicalSkillKey(d.words.join(' ')));
      if (isPoolSkill && termGrounded(entry.ctx, d.term)) {
        ok = true;
        for (const x of [...d.words, ...splitJoined(d.words)]) added.add(x);
        for (const t of d.tokens) addedSpans.add(t);
      }
    }
    if (!ok) return { kind: 'unsupported_skill', detail: d.term.term };
  }
  const known = (w: string) => ctx.wordSet.has(w) || added.has(w);
  /**
   * B2-R01: words the source has only inside a multi-word skill ("Google" of "Google Cloud"). They do
   * not ground the same word as a name on its own ("at Google").
   */
  const srcTokens = caseTokens(contextText);
  const srcSpans = new Set<number>();
  for (const d of detectTerms(contextText, indexFor(terms))) if (d.words.length > 1) for (const t of d.tokens) srcSpans.add(t);
  const outsideSkills = new Set(srcTokens.filter((_, i) => !srcSpans.has(i)).map((t) => t.word));
  const onlyInSkill = (w: string) => srcSpans.size > 0 && !outsideSkills.has(w) && !splitJoined([...outsideSkills]).includes(w);

  // 4. Titles, credentials, scope.
  const tokens = caseTokens(rewrite);
  for (const [i, w] of rw.entries()) {
    if (ctx.wordSet.has(w)) continue;
    if (TITLE_WORDS.has(w)) return { kind: 'unsupported_title', detail: w };
    if (ROLE_WORDS.has(w)) {
      const rawTok = tokens[i]?.text ?? w;
      if (/^\p{Lu}/u.test(rawTok) || rw[i - 1] === 'as' || rw[i - 2] === 'as') return { kind: 'unsupported_title', detail: w };
    }
    if (CREDENTIAL_WORDS.has(w)) return { kind: 'unsupported_claim', detail: w };
    if (SCOPE_WORDS.has(w)) return { kind: 'unsupported_claim', detail: w };
  }
  for (const phrase of CLAIM_PHRASES) {
    if (containsPhrase(rw, phrase) && !containsPhrase(ctx.words, phrase)) return { kind: 'unsupported_claim', detail: phrase.join(' ') };
  }

  // 4b. B2-F01: a name in an employer context ("at X", "joined X", "a X employee", "my employer X")
  //     must be the entry's own organisation, or be said that way by the source bullet itself. A pool
  //     skill ("Shopify", "Google Cloud") never grounds it.
  if (entry) {
    const knownWords = lemmaSet([...ctx.wordSet, ...added, ...terms.flatMap((t) => t.words)]);
    const v = employerContext(tokens, rewrite, skillSpans, entry, words(contextText), knownWords, prose);
    if (v) return v;
    // 4c. Round 4: no new organisation or brand names, and no more mentions than the source.
    const name = extraNameMention(rewrite, contextText, entry.nameWords);
    if (name) return { kind: 'unsupported_claim', detail: `organisation or brand name "${name}" is not in the source bullet (or is named more often)` };
  }

  // 5. Proper nouns and technical-looking tokens (employers, products, acronyms, `PhD`, `HTML5`);
  //    well-known employers, places and languages also in lower case ("at google", "and spanish").
  for (const [i, tok] of tokens.entries()) {
    const t = tok.text;
    if (isNumberToken(t) || addedSpans.has(i)) continue;
    const c = tok.word;
    if (prose && PROSE_WORDS.has(c)) continue;
    const nameLike = KNOWN_PROPER_NOUNS.has(c) || (/^\p{Lu}/u.test(t) && !tok.initial);
    if (nameLike && !skillSpans.has(i) && ctx.wordSet.has(c) && onlyInSkill(c)) return { kind: 'unsupported_claim', detail: t };
    if (ctx.wordSet.has(c) || ctx.keys.has(canonicalSkillKey(t))) continue;
    if (KNOWN_PROPER_NOUNS.has(c)) return { kind: 'unsupported_claim', detail: t };
    const capitalized = /^\p{Lu}/u.test(t);
    const techy = /\d/.test(t) || /[+#./]/.test(t) || /\p{Ll}\p{Lu}/u.test(t) || /^\p{Lu}{2,}/u.test(t);
    if (!capitalized && !techy) continue;
    if (tok.initial && !techy && (SAFE_LEADING_WORDS.has(c) || /(ed|ing)$/.test(c) || (prose && PROSE_LEADING.has(c)))) continue;
    const isTech = TECH_TERM_WORDS.some((x) => x.words.length === 1 && x.words[0] === c);
    return { kind: isTech || techy ? 'unsupported_skill' : 'unsupported_claim', detail: t };
  }

  // 6. Bold spans must be words of the source (or an added pool skill, or a number already checked).
  for (const m of rewrite.matchAll(/\*\*(.+?)\*\*/g)) {
    const missing = words(m[1]!).find((w) => !STOP.has(w) && !known(w) && !stems.has(stem(w)) && !isNumberToken(w));
    if (missing) return { kind: 'unsupported_claim', detail: `bold "${clip(m[1]!, 80)}"` };
  }

  // 7. Prose (round 6): the content-word budget, and at least two words of the cited source (one
  //    for a one-word sentence), so a sentence of generic words alone cites nothing.
  if (prose) {
    const srcForms = lemmaSet([...ctx.wordSet, ...added]);
    const outside = outsideBudget(rw, srcForms, opts.poolSkillWords ?? new Set());
    if (outside !== null) return { kind: 'unsupported_claim', detail: `"${clip(outside, 80)}" is not a word of the cited source, the pool's skills or the generic word list` };
    const content = rw.filter((w) => !FUNCTION_WORDS.has(w) && !isNumberToken(w) && !isNumberWord(w));
    // Place words (the cited entry's location, known places) do not count: "I am from Halifax, NS." cites nothing.
    const place = (w: string) => KNOWN_PROPER_NOUNS.has(w) || (opts.placeWords?.has(w) ?? false);
    const hits = content.filter((w) => !place(w) && (knownForm(w, srcForms) || w.split(/[-/.']+/).some((x) => x.length >= 3 && srcForms.has(x)))).length;
    if (hits < 2) {
      return { kind: 'unsupported_claim', detail: 'the sentence is not traceable to its cited source' };
    }
    return null;
  }
  const content = rw.filter((w) => w.length >= 4 && !STOP.has(w) && !isNumberToken(w) && !added.has(w));
  if (content.length > 0) {
    const hits = content.filter((w) => ctx.wordSet.has(w) || stems.has(stem(w))).length;
    if (hits / content.length < 0.4) return { kind: 'unsupported_claim', detail: 'the rewrite is not traceable to its source' };
  }
  return null;
}

/** Words before a name that make it the candidate's employer ("at Shopify", "joined Stripe", round 6: "within Okta"). */
const EMPLOYER_LEAD = new Set(['at', 'joined', 'joining', 'join', 'left', 'leaving', 'rejoined', 'rejoining', 'rejoin', 'employer', 'within', 'inside']);
/** Round 6 (B2-G03): multi-word leads ("employed by Okta", "on behalf of Okta", "working for Okta"). */
const EMPLOYER_LEADS: readonly (readonly string[])[] = [
  ['employed', 'by'], ['hired', 'by'], ['contracted', 'by'], ['recruited', 'by'], ['paid', 'by'], ['behalf', 'of'], ['part', 'of'],
  ['member', 'of'], ['employee', 'of'], ['working', 'for'], ['work', 'for'], ['worked', 'for'], ['works', 'for'],
  ['contractor', 'for'], ['consultant', 'for'], ['consulting', 'for'], ['employed', 'at'], ['employed', 'with'],
];
/** "for X" is an employer context only for a known employer/brand name ("for Shopify", not "for PostgreSQL"). */
const EMPLOYER_FOR = 'for';
/** Words after a name that make it the candidate's employer ("a Stripe employee", "Google alumnus"). */
const EMPLOYEE_NOUNS = new Set(['employee', 'employees', 'staffer', 'staff', 'alum', 'alumnus', 'alumna', 'alumni', 'intern', 'contractor', 'insider', 'veteran']);
/**
 * Round 6 (B2-G03): role nouns after a brand that place the user in it ("an Okta engineer", "the Okta
 * team", "Okta's office"). Brands only: "a React developer" stays a tool phrasing.
 */
const BRAND_ROLE_NOUNS = new Set([
  'engineer', 'engineers', 'developer', 'developers', 'team', 'teams', 'office', 'offices', 'crew', 'hq', 'headquarters',
  'colleague', 'colleagues', 'coworker', 'coworkers', 'co-worker', 'co-workers', 'engineering', 'member', 'members',
  'consultant', 'consultants', 'org', 'organization', 'organisation', 'division', 'department', 'workforce', 'payroll',
  'badge', 'manager', 'managers', 'designer', 'designers', 'analyst', 'analysts', 'scientist', 'scientists', 'employer',
  'internship', 'contract', 'job', 'role', 'position', 'squad', 'group', 'unit', 'campus', 'people', 'folks',
]);
/**
 * Round 6 (B2-G03): nouns after a brand that make it a tool phrasing ("inside Docker containers",
 * "within the Okta admin console"); the new leads do not apply.
 */
const TOOL_NOUNS = new Set([
  'api', 'apis', 'sdk', 'sdks', 'integration', 'integrations', 'payment', 'payments', 'dashboard', 'dashboards', 'container',
  'containers', 'image', 'images', 'cluster', 'clusters', 'plugin', 'plugins', 'app', 'apps', 'account', 'accounts', 'instance',
  'instances', 'workspace', 'workspaces', 'pipeline', 'pipelines', 'single', 'sign-on', 'sso', 'login', 'webhook', 'webhooks',
  'database', 'databases', 'deployment', 'deployments', 'board', 'boards', 'query', 'queries', 'table', 'tables', 'template',
  'templates', 'extension', 'extensions', 'cli', 'console', 'connector', 'connectors', 'checkout', 'storefront', 'theme', 'themes',
  'environment', 'environments', 'project', 'projects', 'data', 'service', 'services', 'based', 'hosted', 'tenant', 'tenants',
  'configuration', 'config', 'rule', 'rules', 'policy', 'policies', 'widget', 'widgets', 'component', 'components', 'library',
  'libraries', 'server', 'servers', 'flow', 'flows', 'automation', 'automations', 'script', 'scripts', 'admin', 'sandbox',
  'stack', 'network', 'volume', 'volumes', 'file', 'files', 'compose', 'registry', 'cloud', 'platform', 'model', 'models',
]);
/** Round 6 (B2-G03): generic-lexicon tools that are also companies ("Grafana" of Grafana Labs). */
const COMPANY_TOOL_WORDS = new Set(['grafana', 'redis', 'nginx', 'mariadb', 'prisma', 'deno', 'astro', 'gatling', 'docker', 'elastic', 'hashicorp', 'kong', 'confluent', 'databricks', 'mongodb', 'jenkins', 'ansible']);
/** Round 6 (B2-G04): legal-form and company words after an unknown lower-case word ("initech corp", "wayne enterprises"). */
const CORP_SUFFIXES = new Set(['corp', 'corporation', 'inc', 'incorporated', 'ltd', 'limited', 'llc', 'llp', 'plc', 'gmbh', 'co', 'company', 'enterprises', 'labs', 'industries', 'holdings', 'group', 'technologies', 'solutions', 'systems', 'ventures', 'partners', 'consulting', 'studios', 'agency']);

/**
 * B2-F01 (decision: employer context is grounded only by the entry's organisation). Finds each run of
 * name-like tokens (capitalized, a known employer/brand, or a skill span) in an employer position and
 * returns a violation unless the run is part of the entry's `org` or the source says the same
 * "<lead> <name>" / "<name> <noun>".
 *
 * Round 6 (B2-G03): a **brand** (a known organisation, a brand word, a pool organisation or brand
 * skill, a company-named tool, or a capitalised name that is not a generic technology) is also in an
 * employer role after "employed by", "hired by", "on behalf of", "working for", "part of", "within",
 * "inside" (unless a tool noun follows: "inside Docker containers"), and before a role noun ("an Okta
 * engineer", "the Okta team", "Okta's office"). Tool phrasings ("with Okta", "using Okta", "the Okta
 * API") stay allowed.
 *
 * Round 6 (B2-G04): a **lower-case** word in an employer position ("at hooli", "employed by initech",
 * "for initech corp") must be the entry's organisation, a word of the source or a generic word.
 */
function employerContext(
  tokens: readonly CaseToken[],
  rewrite: string,
  skillSpans: ReadonlySet<number>,
  entry: EntryGrounding,
  srcWords: readonly string[],
  knownWords: ReadonlySet<string>,
  prose = false,
): Violation | null {
  const org = entry.org;
  const raw = canonCase(rewrite);
  const isBrandWord = (w: string) => KNOWN_ORGANISATIONS.has(w) || BRAND_WORDS.has(w) || entry.nameWords.has(w) || COMPANY_TOOL_WORDS.has(w);
  const nameLike = (i: number) => {
    const t = tokens[i]!;
    if (prose && PROSE_WORDS.has(t.word)) return false;
    return skillSpans.has(i) || KNOWN_PROPER_NOUNS.has(t.word) || isBrandWord(t.word) || (/^\p{Lu}/u.test(t.text) && !isNumberToken(t.text));
  };
  /**
   * A run that names a brand: a known organisation, a brand word, a pool organisation or brand skill
   * (capitalised, not a generic technology), the posting company or a company-named tool. Product
   * names of the user's own source ("Beacon", "Chess Arena") are not brands.
   */
  const brandish = (a: number, b: number) => tokens.slice(a, b + 1).some((t) => isBrandWord(t.word));
  /** Only whitespace between tokens a and b (a possessive or punctuation ends the name). */
  const joined = (a: number, b: number) => /^\s*$/.test(raw.slice(tokens[a]!.index + tokens[a]!.text.length, tokens[b]!.index));
  /** The multi-word lead that ends just before token i ("employed by" + X), if any. */
  const multiLead = (i: number): string[] | null => {
    for (const l of EMPLOYER_LEADS) if (l.every((w, k) => tokens[i - l.length + k]?.word === w)) return [...l];
    return null;
  };
  const known = (w: string) => FUNCTION_WORDS.has(w) || isNumberToken(w) || isNumberWord(w) || knownForm(w, knownWords) || knownForm(w, GENERIC_FORMS) || org.includes(w);
  for (let i = 0; i < tokens.length; i++) {
    // B2-G04: a lower-case word right after an employer lead (names are handled by the run logic below).
    const lead1 = tokens[i - 1]?.word;
    if ((multiLead(i) !== null || (lead1 !== undefined && EMPLOYER_LEAD.has(lead1) && lead1 !== 'employer')) && !nameLike(i) && tokens[i]!.word !== 'a' && tokens[i]!.word !== 'an') {
      const k = tokens[i]!.word === 'the' ? i + 1 : i;
      const t = tokens[k];
      if (t && !nameLike(k) && !known(t.word)) return { kind: 'unsupported_claim', detail: `employer "${t.word}" is not the organisation of this entry` };
    }
    if (lead1 === EMPLOYER_FOR && !nameLike(i)) {
      const k = tokens[i]!.word === 'the' ? i + 1 : i;
      const suffixAt = [k + 1, k + 2].find((x) => tokens[x] !== undefined && CORP_SUFFIXES.has(tokens[x].word));
      if (tokens[k] && suffixAt !== undefined && !nameLike(k) && !org.includes(tokens[k].word)) {
        const phrase = tokens.slice(k, suffixAt + 1).map((t) => t.word);
        if (!containsPhrase(srcWords, phrase)) return { kind: 'unsupported_claim', detail: `employer "${phrase.join(' ')}" is not the organisation of this entry` };
      }
    }
    if (!nameLike(i) || (tokens[i]!.initial && !skillSpans.has(i) && !KNOWN_PROPER_NOUNS.has(tokens[i]!.word) && !isBrandWord(tokens[i]!.word))) continue;
    let j = i;
    while (j + 1 < tokens.length && nameLike(j + 1) && joined(j, j + 1)) j++;
    const name = tokens.slice(i, j + 1).map((t) => t.word);
    // "for the Okta team", "within the Okta org": a determiner between the lead and the name.
    const li = tokens[i - 1]?.word === 'the' ? i - 1 : i;
    const lead = tokens[i - 1]?.word;
    const lead2 = tokens[i - 2]?.word;
    const brandLead = tokens[li - 1]?.word;
    const ml = multiLead(li);
    const next = tokens[j + 1]?.word;
    const after = tokens.slice(j + 1, j + 4).map((t) => t.word).join(' ');
    const brand = brandish(i, j);
    const toolNext = next !== undefined && TOOL_NOUNS.has(next);
    let ctxWords: string[] | null = null;
    if (lead !== undefined && EMPLOYER_LEAD.has(lead) && lead !== 'within' && lead !== 'inside') ctxWords = [lead, ...name];
    else if (brand && !toolNext && brandLead !== undefined && (brandLead === 'within' || brandLead === 'inside')) ctxWords = [brandLead, ...name];
    else if (brand && !toolNext && ml !== null) ctxWords = [...ml, ...name];
    else if (lead === EMPLOYER_FOR && name.some((w) => KNOWN_PROPER_NOUNS.has(w))) ctxWords = [lead, ...name];
    // Round 6 (B2-G03): "an engineer for Okta", "worked for the Okta"; "for Okta single sign-on" is a tool phrasing.
    else if (brand && !toolNext && brandLead === EMPLOYER_FOR) ctxWords = [EMPLOYER_FOR, ...name];
    else if (next !== undefined && EMPLOYEE_NOUNS.has(next)) ctxWords = [...name, next];
    else if (brand && next !== undefined && BRAND_ROLE_NOUNS.has(next)) ctxWords = [...name, next];
    else if (/^(?:was|is|became) (?:my|our) employer/.test(after) || (lead === 'employer' && lead2 === 'my')) ctxWords = name;
    if (ctxWords === null) {
      i = j;
      continue;
    }
    if (org.length > 0 && containsPhrase(org, name)) {
      i = j;
      continue;
    }
    if (containsPhrase(srcWords, ctxWords)) {
      i = j;
      continue;
    }
    return { kind: 'unsupported_claim', detail: `employer "${name.join(' ')}" is not the organisation of this entry` };
  }
  return null;
}

function lengthViolation(rewrite: string, source: string): Violation | null {
  const n = plainLength(rewrite);
  const s = plainLength(source);
  if (n === 0) return { kind: 'unsupported_claim', detail: 'empty rewrite' };
  if (rewrite.length > MAX_BULLET_CHARS || n > Math.ceil(s * 1.6) + 60) return { kind: 'unsupported_claim', detail: 'rewrite too long' };
  if (n < Math.max(12, Math.floor(s * 0.3))) return { kind: 'unsupported_claim', detail: 'rewrite too short' };
  if (/[\r\n]/.test(rewrite)) return { kind: 'unsupported_claim', detail: 'line break in a bullet' };
  return null;
}

function byOrder(a: ContentItem, b: ContentItem): number {
  return a.order - b.order;
}

/** Master bullets of a heading (non-empty, master order; awards after other bullets). */
function masterBullets(pool: readonly ContentItem[], top: ContentItem): DraftBullet[] {
  if (top.section === 'summary') return top.text.trim() !== '' ? [{ sourceItemId: top.id, text: top.text }] : [];
  return pool
    .filter((c) => c.parentId === top.id && c.text.trim() !== '' && c.text.length <= MAX_BULLET_CHARS)
    .sort((a, b) => (a.section === b.section ? byOrder(a, b) : a.section === 'award' ? 1 : -1))
    .map((c) => ({ sourceItemId: c.id, text: c.text }));
}

/** Verifies a tailoring draft against the pool. Never throws on hostile input. */
export function verifyTailoring(draft: TailorDraft, pool: readonly ContentItem[], opts: GroundingOptions = {}): GroundingResult {
  const byId = new Map(pool.map((i) => [i.id, i]));
  const issues: GroundingIssue[] = [];
  const maxBullets = opts.maxBulletsPerItem ?? 8;
  const order = opts.sectionOrder ?? DEFAULT_ORDER;
  const required = opts.requiredSections ?? ['education', 'experience'];
  const allSkills = poolSkills(pool);
  const skillSet = new Set(allSkills);
  const terms = [...allSkills, ...(opts.extraTerms ?? [])]
    .map((term) => ({ term, words: words(term) }))
    .filter((t) => t.words.length > 0 && t.words.length <= 6);
  const poolSkillKeys = new Set(allSkills.map(canonicalSkillKey));
  const nameWords = poolNameWords(pool, opts.companyName);
  const entries = new Map<string, EntryGrounding>();
  const entryOf = (top: ContentItem): EntryGrounding => {
    let e = entries.get(top.id);
    if (!e) {
      e = entryGrounding(pool, top, poolSkillKeys, nameWords);
      entries.set(top.id, e);
    }
    return e;
  };

  const issue = (kind: GroundingIssueKind, sourceItemId: string | null, text: string, detail: string, resolution: GroundingIssue['resolution']) => {
    if (issues.length >= MAX_ISSUES) return;
    const sid = sourceItemId && byId.has(sourceItemId) ? sourceItemId : null;
    issues.push({ kind, sourceItemId: sid, text: clip(text), detail: clip(detail), resolution });
  };

  const usedItems = new Set<string>();
  const sections = new Map<ContentSection, TailoredSection>();

  for (const sec of list(draft.sections)) {
    if (!SELECTABLE.has(sec.section)) continue;
    const out: TailoredSection = sections.get(sec.section) ?? { section: sec.section, items: [] };
    for (const it of list(sec.items)) {
      const top = byId.get(it.itemId);
      if (!top || top.parentId !== null || top.section !== sec.section) {
        issue('unknown_source', it.itemId, it.itemId, `entry ${clip(it.itemId, 200)} is not a ${sec.section} entry of the content pool`, 'dropped');
        continue;
      }
      if (usedItems.has(top.id)) continue;
      usedItems.add(top.id);
      if (sec.section === 'skills') {
        out.items.push({ itemId: top.id, bullets: [] });
        continue;
      }
      const usedSources = new Set<string>();
      const bullets: { text: string; sourceItemId: string }[] = [];
      for (const b of list(it.bullets)) {
        const text = typeof b.text === 'string' ? b.text.trim() : '';
        const sid = typeof b.sourceItemId === 'string' ? b.sourceItemId.trim() : '';
        if (sid === '') {
          issue('missing_source', null, text, 'the bullet cites no source item', 'dropped');
          continue;
        }
        const src = byId.get(sid);
        if (!src) {
          issue('unknown_source', null, text, `source ${clip(sid, 200)} is not in the content pool`, 'dropped');
          continue;
        }
        const belongs = top.section === 'summary' ? src.id === top.id || src.parentId === top.id : src.parentId === top.id;
        if (!belongs) {
          issue('unsupported_claim', src.id, text, `source ${src.id} belongs to another entry than ${top.id}`, 'dropped');
          continue;
        }
        if (usedSources.has(src.id) || bullets.length >= maxBullets) continue;
        if (src.text.trim() === '' || src.text.length > MAX_BULLET_CHARS) continue;
        usedSources.add(src.id);
        if (src.locked) {
          bullets.push({ text: src.text, sourceItemId: src.id });
          continue;
        }
        const parent = src.parentId ? (byId.get(src.parentId) ?? null) : null;
        const v = lengthViolation(text, src.text) ?? checkRewrite(text, src.text, sourceContext(src, parent), terms, entryOf(top));
        if (v) {
          issue(v.kind, src.id, text, v.detail, 'reverted_to_original');
          bullets.push({ text: src.text, sourceItemId: src.id });
        } else {
          bullets.push({ text: clean(text).replace(/\s+/g, ' '), sourceItemId: src.id });
        }
      }
      if (bullets.length === 0) bullets.push(...masterBullets(pool, top).slice(0, maxBullets));
      out.items.push({ itemId: top.id, bullets });
    }
    sections.set(sec.section, out);
  }

  // Required sections the draft left out (or emptied) come back from the master.
  for (const s of required) {
    const cur = sections.get(s);
    if (cur && cur.items.length > 0) continue;
    const tops = pool.filter((i) => i.section === s && i.parentId === null).sort(byOrder);
    if (tops.length === 0) continue;
    sections.set(s, { section: s, items: tops.map((t) => ({ itemId: t.id, bullets: masterBullets(pool, t).slice(0, maxBullets) })) });
  }

  // Skills: verbatim pool skills only.
  const skills: string[] = [];
  for (const s of list(draft.skills)) {
    if (typeof s !== 'string') continue;
    if (!skillSet.has(s)) {
      issue('unsupported_skill', null, s, clip(s, 100), 'dropped');
      continue;
    }
    if (!skills.includes(s)) skills.push(s);
  }
  if (skills.length === 0) skills.push(...allSkills);
  if (!sections.has('skills') && pool.some((i) => i.section === 'skills' && i.parentId === null)) {
    sections.set('skills', { section: 'skills', items: [] });
  }

  const ordered = [...sections.values()]
    .filter((s) => s.items.length > 0 || s.section === 'skills')
    .sort((a, b) => rank(order, a.section) - rank(order, b.section));
  return { selection: { sections: ordered, skills }, issues };
}

function rank(order: readonly ContentSection[], s: ContentSection): number {
  const i = order.indexOf(s);
  return i < 0 ? order.length : i;
}

/** The array, or empty for anything else (hostile shapes); entries that are not objects/strings are skipped. */
function list<T>(v: readonly T[] | undefined): readonly T[] {
  if (!Array.isArray(v)) return [];
  return (v as readonly T[]).filter((x) => typeof x === 'string' || (typeof x === 'object' && x !== null));
}
