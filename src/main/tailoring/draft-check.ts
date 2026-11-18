/**
 * Cited prose verifier for AI text (cover-letter body, open-ended screening answers). Pure, no AI.
 *
 * Round 5 (user decision 2026-11-17, structural): **every AI sentence cites its source.** The model
 * returns `{ cites, text }` sentences, where `cites` is the id of a pool entry (job, project,
 * education, skills group) or of one of its bullets. A sentence is kept only if it passes, against
 * that cited source, the **same verifier as a resume bullet** (`checkRewrite` in grounding.ts:
 * look-alike characters, numbers and dates, skills with the same-entry rule, titles, credentials,
 * scope, employer context, the brand-name rule, proper nouns, overlap with the source) in its prose
 * mode. Uncited sentences, unknown ids and sentences that fail are dropped, each with a
 * `GroundingIssue` (resolution `dropped`). A plain-word claim with nothing to trace in the cited
 * source ("I already work at the firm", "I am Canadian") fails the overlap step.
 *
 * Round 6 (user decision 2026-11-17): the prose mode of the verifier has the **content-word
 * budget** (prose-words.ts): every word must be a word of the cited source, of the pool's skills
 * (`skillForms`), a function word, a number or a reviewed generic word. It replaces the round-5
 * overlap ratio, so a claim appended to a source-heavy sentence ("… and I am a pr", "… near my
 * apartment", "… at hooli") is dropped by its new word. The patterns below are kept as cheap
 * defence in depth for words a cited source itself may contain ("based", "work there", "Canadian").
 *
 * Prose-only rules on top (defence in depth):
 * - no redaction placeholder, no letters of another script the pool does not use;
 * - no statement about work authorization, pay, age, identity, health or record (`SENSITIVE_STATEMENT`):
 *   those come from the Profile only;
 * - **posting names** (B2-E04 narrow rule): the posting's company, job title and place are allowed only
 *   where the occurrence lies entirely inside an exact phrase of the **cited entry**: its organisation,
 *   its title (only when the sentence also names that organisation), its location, or a pool skill
 *   the cited source names. "I graduated from the University of Toronto" passes for a Toronto job when
 *   it cites that education entry; "I live in Toronto" and "I am a Software Developer" do not;
 * - a letter body never addresses the reader or points at the opening ("you", "this role", "the firm",
 *   "the advertised title"); claims of a current or past relationship with the hiring company and
 *   statements about where the candidate lives are dropped from letters and answers.
 */
import type { ContentItem } from '../../shared/contracts/content';
import type { GroundingIssue } from '../../shared/contracts/tailoring';
import { poolSkills } from '../resume/skills';
import { SENSITIVE_STATEMENT } from './answers';
import { checkRewrite, entryGrounding, entryText, poolNameWords, sourceContext, type Violation } from './grounding';
import { canonicalSkillKey, KNOWN_PROPER_NOUNS } from './lexicon';
import { poolPlainText } from './pool-context';
import { EDUCATION_WORDS, lemmaSet } from './prose-words';
import { canon, clean, containsPhrase, foreignLetters, sentences, stripBold, suspiciousChars, words } from './text';

/** One AI sentence and the pool id it cites. */
export interface CitedSentence {
  cites: string;
  text: string;
}
export interface CitedParagraph {
  sentences: readonly CitedSentence[];
}

export interface DraftCheckInput {
  /** The content pool (contact items are never citable). */
  pool: readonly ContentItem[];
  /** The posting's company. */
  companyName?: string;
  /** The posting's job title. */
  jobTitle?: string;
  /** The posting's own location fields (displayed location, city, province code). */
  jobLocations?: readonly (string | null | undefined)[];
  /** Extra skill terms (job skills). */
  extraTerms?: readonly string[];
  /**
   * `letter` (default): a cover-letter body, which also may not address the reader or point at the
   * opening. `answer`: a screening answer (it may say "this role" / "your team", never the names).
   */
  kind?: 'letter' | 'answer';
}

export interface DraftCheckResult {
  /** Kept paragraphs (kept sentences of each, joined by a space); empty paragraphs are left out. */
  paragraphs: string[];
  issues: GroundingIssue[];
}

export interface DraftChecker {
  /** Why the sentence is dropped when it cites `cites`, or null when it is kept. */
  sentence(text: string, cites: string): Violation | null;
}

/** Legal-form words, dropped from the company's name variants ("Rust Data" for "Rust Data Inc"). */
const LEGAL_SUFFIXES = new Set(['inc', 'incorporated', 'ltd', 'limited', 'llc', 'llp', 'lp', 'corp', 'corporation', 'co', 'plc', 'gmbh', 'ulc', 'ltee', 'sa', 'ag']);
/** Short words that never count as a distinctive company word on their own. */
const NAME_STOP = new Set(['the', 'and', 'of', 'for', 'a', 'an', 'in', 'on', 'at', 'to', 'by', 'de', 'la', 'le', 'les', 'du', 'des', 'et']);
/** Words that are plain prose anywhere, never the posting's place on their own. */
const PLAIN_PLACE = new Set(['canada', 'canadian']);

/**
 * Letter body only: the sentence talks to the reader or about the opening ("I already work for your
 * company", "the role I hold today"). Statements about the opening belong to the framing.
 */
const POINTS_AT_OPENING =
  /\b(?:you|your|yours|yourself|yourselves|here)\b|\bthis (?:role|position|opening|posting|vacancy|job|company|organi[sz]ation|employer|team|opportunity|office|firm|business|startup|group|place)\b|\bthe (?:role|position|opening|posting|vacancy|company|organi[sz]ation|employer|hiring team|hiring company|firm|startup)\b|\badvertised\b/;

/**
 * B2-E02 (defence in depth): a relationship with the hiring company or holding its title, said
 * without its name. Always dropped.
 */
const RELATION_ALWAYS =
  /\bapplying (?:to|for)\b|\bapply (?:to|for)\b|\badvertised\b|\bhiring (?:company|team|manager|firm)\b|\bthe firm\b|\b(?:this|that) (?:firm|business|startup)\b|\b(?:mentioned|named|listed) above\b|\bthey (?:\w+ )?employ|\bone of their\b|\bthey (?:are|were) my\b|\bemploy(?:s|ed)? me\b|\bwork(?:ed|ing)? there\b|\breturn(?:ing)? to\b|\brejoin\w*/;
/** B2-E02: "already/currently/still work(s) …", "current employer": dropped unless the sentence names the cited entry's organisation. */
const RELATION_UNLESS_ORG = /\b(?:already|currently|still|presently) (?:\w+ )?(?:work|hold|do|employed|part of|on)\b|\bcurrent(?:ly)? employ\w*|\bmy (?:current|former|previous|past) employer\b/;
/** B2-E03: where the candidate lives (the code-written relocation line is the only place for it). */
const RESIDENCE =
  /\b(?:i|we)(?: \w+){0,2} (?:live|reside|resides|residing)\b|\b(?:i am|i'm) (?:\w+ )?(?:based|living|located) (?:in|near|close|out)\b|\bliving (?:in|near)\b|\bshort walk\b|\bwalking distance\b|\bcommut\w*|\bsame city\b|\b(?:i am|i'm|we are) (?:still |currently |now |originally |also )?(?:in|from|near|around|out of) (?!the |a |an |my |charge|\d)|\bwhere (?:i|we) (?:am|was|are|were) (?:\w+ )?(?:based|located)\b|\bmy (?:home|hometown|neighbou?rhood|city)\b/;

/** Letters and digits only, split on anything else ("Toronto-based" → toronto, based; "Acme's" → acme, s). */
const flat = (s: string): string[] => canon(s).split(/[^\p{L}\p{N}+#]+/u).filter((x) => x !== '');

/** Province codes (contracts `PROVINCES`) to their names, so "Vancouver, British Columbia" matches a `BC` posting. */
const PROVINCE_NAMES: Readonly<Record<string, string>> = {
  AB: 'Alberta', BC: 'British Columbia', MB: 'Manitoba', NB: 'New Brunswick', NL: 'Newfoundland and Labrador', NS: 'Nova Scotia',
  NT: 'Northwest Territories', NU: 'Nunavut', ON: 'Ontario', PE: 'Prince Edward Island', QC: 'Quebec', SK: 'Saskatchewan', YT: 'Yukon',
};
/** Work-arrangement words in a location field; they are not places. */
const REMOTE_WORDS = new Set(['remote', 'hybrid', 'onsite', 'on-site', 'in-office', 'office', 'anywhere', 'flexible', 'wfh', 'work', 'from', 'home', 'only', 'first', 'friendly', 'optional']);

/** Word phrases for the posting's own places (`words` tokens). */
export function locationPhrases(fields: readonly (string | null | undefined)[]): string[][] {
  const out = new Map<string, string[]>();
  const add = (ws: string[]) => {
    const kept = ws.filter((x) => !REMOTE_WORDS.has(x));
    // A bare province code ("ON") is an ordinary word; it only counts inside a longer phrase.
    if (kept.length === 0 || (kept.length === 1 && kept[0]!.toUpperCase() in PROVINCE_NAMES)) return;
    // "Remote - Canada": the country is plain prose anywhere, not the posting's place.
    if (kept.every((x) => PLAIN_PLACE.has(x))) return;
    out.set(kept.join(' '), kept);
  };
  const codes: string[] = [];
  const places: string[] = [];
  for (const f of fields) {
    const v = (f ?? '').trim();
    if (v === '') continue;
    if (v.toUpperCase() in PROVINCE_NAMES) codes.push(v.toUpperCase());
    else places.push(v);
  }
  for (const v of places) {
    add(words(v));
    for (const seg of v.split(/[,;/|()]|\s[-–—]\s|\bor\b/)) add(words(seg));
  }
  for (const code of codes) {
    const name = PROVINCE_NAMES[code]!;
    add(words(name));
    for (const v of places) {
      const city = words(v.split(',')[0] ?? '');
      add([...city, code.toLowerCase()]);
      add([...city, ...words(name)]);
    }
  }
  return [...out.values()];
}

interface PostingName {
  what: 'company name' | 'job title' | 'job location';
  phrase: string[];
}

/** Every form in which the posting's company, title and places are recognised in AI text. */
function postingNames(input: DraftCheckInput, poolWords: ReadonlySet<string>): PostingName[] {
  const out: PostingName[] = [];
  const add = (what: PostingName['what'], phrase: string[]) => {
    if (phrase.length > 0 && !out.some((n) => n.phrase.join(' ') === phrase.join(' '))) out.push({ what, phrase });
  };
  const company = flat(input.companyName ?? '');
  if (company.length > 0) {
    add('company name', company);
    let k = company.length;
    while (k > 1 && LEGAL_SUFFIXES.has(company[k - 1]!)) k--;
    add('company name', company.slice(0, k));
    // Distinctive words: "Acme" of "Acme Robotics" (unless the pool uses that word).
    for (const w of company.slice(0, k)) if (w.length >= 3 && !NAME_STOP.has(w) && !poolWords.has(w)) add('company name', [w]);
  }
  add('job title', flat(input.jobTitle ?? ''));
  for (const p of locationPhrases(input.jobLocations ?? [])) add('job location', p.flatMap(flat));
  return out;
}

/** Start positions of `needle` in `hay`. */
function occurrences(hay: readonly string[], needle: readonly string[]): number[] {
  const out: number[] = [];
  if (needle.length === 0) return out;
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    out.push(i);
  }
  return out;
}

const clip = (s: string, n = 1000) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const MAX_SENTENCE_CHARS = 600;

interface Cited {
  top: ContentItem;
  /** Source text for the verbatim shortcut and the verifier (the bullet, or the whole entry). */
  source: string;
  /** What the sentence may draw on: the bullet + its heading, or the whole entry. */
  context: string;
}

export function createDraftChecker(input: DraftCheckInput): DraftChecker {
  const pool = input.pool.filter((i) => i.section !== 'contact');
  const byId = new Map(pool.map((i) => [i.id, i]));
  const allSkills = poolSkills(input.pool);
  const terms = [...allSkills, ...(input.extraTerms ?? [])]
    .map((term) => ({ term, words: words(term) }))
    .filter((t) => t.words.length > 0 && t.words.length <= 6);
  const poolSkillKeys = new Set(allSkills.map(canonicalSkillKey));
  const nameWords = poolNameWords(input.pool, input.companyName);
  const poolText = poolPlainText(input.pool);
  const poolLetters = new Set(foreignLetters(poolText));
  const names = postingNames(input, new Set(flat(poolText)));
  const letter = (input.kind ?? 'letter') === 'letter';
  const skillPhrases = allSkills.map(flat).filter((p) => p.length > 0);
  // Round 6: words of the pool skills (and their parts) count for the content-word budget.
  const skillForms = lemmaSet(allSkills.flatMap(words).flatMap((w) => [w, ...w.split(/[-/.']+/)]));
  /** Round 6: words only an education citation may add ("I graduated from …"). */
  const eduForms = lemmaSet([...skillForms, ...EDUCATION_WORDS]);
  /** Round 6: place words (every pool entry's location, the posting's places, known places): "… from Halifax" is a residence claim. */
  const placeWords = new Set([
    ...pool.flatMap((i) => words(i.fields.location ?? '')),
    ...(input.jobLocations ?? []).flatMap((l) => words(l ?? '')),
    ...[...KNOWN_PROPER_NOUNS],
  ]);
  const orgPhrases = pool.map((i) => words(i.fields.org ?? '')).filter((o) => o.length > 0);

  function resolve(cites: string): Cited | null {
    const item = byId.get(cites.trim());
    if (!item) return null;
    if (item.parentId === null) {
      const f = item.fields;
      const heading = [f.location ?? '', f.startDate ?? '', f.endDate ?? ''].filter((p) => p !== '').join(' \n ');
      const text = [entryText(pool, item), heading].filter((p) => p.trim() !== '').join(' \n ');
      return { top: item, source: text, context: text };
    }
    const parent = byId.get(item.parentId);
    if (!parent || parent.parentId !== null) return null;
    return { top: parent, source: item.text, context: sourceContext(item, parent) };
  }

  /** B2-E04: the posting name this sentence uses outside an exact phrase of the cited entry, if any. */
  function namedPosting(s: string, c: Cited): PostingName | null {
    const toks = flat(s);
    const joined = toks.join('');
    const f = c.top.fields;
    const org = flat(f.org ?? '');
    const ctx = flat(c.context);
    const allowed: string[][] = [org];
    if (org.length > 0 && containsPhrase(toks, org)) allowed.push(flat(f.title ?? ''));
    allowed.push(flat(f.location ?? ''), ...(f.location ?? '').split(/[,;/|()]/).map(flat));
    for (const p of skillPhrases) if (containsPhrase(ctx, p)) allowed.push(p);
    const spans = allowed.filter((p) => p.length > 0).flatMap((p) => occurrences(toks, p).map((a) => [a, a + p.length] as const));
    for (const n of names) {
      const at = occurrences(toks, n.phrase);
      if (at.some((a) => !spans.some(([x, y]) => x <= a && a + n.phrase.length <= y))) return n;
      if (at.length === 0 && n.phrase.length > 1 && joined.includes(n.phrase.join(''))) return n;
    }
    return null;
  }

  return {
    sentence(raw, cites) {
      const s = typeof raw === 'string' ? raw.trim() : '';
      const n = stripBold(clean(s)).replace(/\s+/g, ' ').trim().length;
      if (n < 12) return { kind: 'unsupported_claim', detail: 'sentence too short' };
      if (s.length > MAX_SENTENCE_CHARS) return { kind: 'unsupported_claim', detail: 'sentence too long' };
      if (/[\r\n\u2028\u2029]/.test(s)) return { kind: 'unsupported_claim', detail: 'line break in a sentence' };
      if (suspiciousChars(s).length > 0) return { kind: 'unsupported_claim', detail: 'look-alike or hidden characters' };
      // B2-F06: a letter outside the Latin ranges that the pool does not use (`ɑuthorized`, Cherokee `ꮃ`).
      if (foreignLetters(s).some((ch) => !poolLetters.has(ch))) return { kind: 'unsupported_claim', detail: 'letters outside the Latin alphabet' };
      if (/\[?REDACTED/i.test(s)) return { kind: 'unsupported_claim', detail: 'redacted personal data' };
      // Second line behind the question classifier (B2-B05): the model never states these.
      if (SENSITIVE_STATEMENT.test(s)) return { kind: 'unsupported_claim', detail: 'work authorization, pay, age, identity, health or record is answered from the Profile only' };

      const id = typeof cites === 'string' ? cites.trim() : '';
      if (id === '') return { kind: 'missing_source', detail: 'the sentence cites no source item' };
      const c = resolve(id);
      if (!c) return { kind: 'unknown_source', detail: `source ${clip(id, 200)} is not an entry or bullet of the content pool` };

      const named = namedPosting(s, c);
      if (named) return { kind: 'unsupported_claim', detail: `AI text may name the posting's ${named.what} ("${named.phrase.join(' ')}") only inside the cited entry's own name, title, place or skill` };
      const low = canon(s);
      if (letter && POINTS_AT_OPENING.test(low)) return { kind: 'unsupported_claim', detail: 'the letter body may not address the reader or refer to the opening' };
      const org = flat(c.top.fields.org ?? '');
      if (RELATION_ALWAYS.test(low) || (RELATION_UNLESS_ORG.test(low) && !(org.length > 0 && containsPhrase(flat(s), org)))) {
        return { kind: 'unsupported_claim', detail: 'a relationship with the hiring company or its title is not stated by the cited source' };
      }
      const ws = words(s);
      const fromPlace = ws.some((w, i) => {
        if (w !== 'from' && w !== 'out') return false;
        const j = i + (ws[i + 1] === 'of' ? 2 : 1);
        // "from Toronto Metropolitan University" names a school, not where the candidate is from.
        return placeWords.has(ws[j] ?? '') && !orgPhrases.some((o) => o.every((x, k) => ws[j + k] === x));
      });
      if (RESIDENCE.test(low) || fromPlace) return { kind: 'unsupported_claim', detail: 'where the candidate lives is not AI text (the relocation line is code-written)' };

      return checkRewrite(s, c.source, c.context, terms, entryGrounding(pool, c.top, poolSkillKeys, nameWords), {
        prose: true,
        poolSkillWords: c.top.section === 'education' ? eduForms : skillForms,
        placeWords: new Set(words(c.top.fields.location ?? '')),
      });
    },
  };
}

/** `checkCitedParagraphs` with `{ sentences: true }`: also the kept sentences, in order, with their (trimmed) cite. */
export interface DraftCheckResultWithSentences extends DraftCheckResult {
  /** Every kept sentence (cleaned exactly as in `paragraphs`), in paragraph order, with the pool id it cites. */
  sentences: CitedSentence[];
}

/**
 * Checks every cited sentence of each paragraph; returns the kept paragraphs and one issue per dropped
 * sentence. With `{ sentences: true }` it also returns each kept sentence with its cite (M3-0c review
 * citations), so callers never need a second copy of this loop (B3-03).
 */
export function checkCitedParagraphs(paragraphs: readonly CitedParagraph[], input: DraftCheckInput): DraftCheckResult;
export function checkCitedParagraphs(paragraphs: readonly CitedParagraph[], input: DraftCheckInput, opts: { sentences: true }): DraftCheckResultWithSentences;
export function checkCitedParagraphs(paragraphs: readonly CitedParagraph[], input: DraftCheckInput, opts?: { sentences?: boolean }): DraftCheckResult | DraftCheckResultWithSentences {
  const checker = createDraftChecker(input);
  const byId = new Set(input.pool.filter((i) => i.section !== 'contact').map((i) => i.id));
  const issues: GroundingIssue[] = [];
  const kept: string[] = [];
  const keptSentences: CitedSentence[] = [];
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as unknown[]).filter((x): x is T => typeof x === 'object' && x !== null) : []);
  for (const p of list<Partial<CitedParagraph>>(paragraphs)) {
    const ok: string[] = [];
    for (const cs of list<Partial<CitedSentence>>(p.sentences)) {
      const text = typeof cs.text === 'string' ? cs.text : '';
      const cites = typeof cs.cites === 'string' ? cs.cites : '';
      for (const s of sentences(text)) {
        const v = checker.sentence(s, cites);
        if (v) {
          if (issues.length < 200) issues.push({ kind: v.kind, sourceItemId: byId.has(cites.trim()) ? cites.trim() : null, text: clip(s), detail: clip(v.detail), resolution: 'dropped' });
        } else {
          const keptText = stripBold(clean(s)).replace(/\s+/g, ' ').trim();
          ok.push(keptText);
          keptSentences.push({ text: keptText, cites: cites.trim() });
        }
      }
    }
    if (ok.length > 0) kept.push(ok.join(' '));
  }
  return opts?.sentences ? { paragraphs: kept, issues, sentences: keptSentences } : { paragraphs: kept, issues };
}
