/**
 * Skill-term detection and grounding shared by the bullet verifier, the prose checker and match
 * scoring (pure, no AI). Fixes B2-B01 (lower-case spellings) and B2-B02 (ordinary words grounding a
 * technology).
 *
 * - **Detection** (`detectTerms`): every lexicon / pool / job term is found in a text
 *   case-insensitively on word boundaries, by its words and by its alias key (`postgres`, `NodeJS`).
 *   An occurrence of an ambiguous word (`go`, `rust`, `spring`) is `tech` when written as the
 *   technology (`Go`, `.NET`, `REST`) and `plain` otherwise.
 * - **Grounding** (`termGrounded`): a text backs a term when it names it. An ambiguous word backs
 *   its technology only in technical form: "the next release" does not back Next.js and "go live"
 *   does not back Go. A capitalized sentence start ("React dashboard for ...") backs it too, except
 *   for common English words ("Go-live checklist" does not back Go).
 */
import { ALIAS_ONLY_WORDS, AMBIGUOUS_WORDS, canonicalSkillKey, COMMON_ENGLISH_WORDS, TECH_TERM_WORDS } from './lexicon';
import { caseTokens, canonCase, containsPhrase, type CaseToken } from './text';

export interface Term {
  term: string;
  words: string[];
}

export interface TermContext {
  words: string[];
  /** `words` with `/`- and `-`-joined tokens split into their parts. */
  split: string[];
  wordSet: Set<string>;
  /** Alias-resolved keys of every 1–3 word n-gram; ambiguous single words only in technical form. */
  keys: Set<string>;
  /** Ambiguous words written as a technology (not at a sentence start, or all caps, or `.NET`). */
  tech: Set<string>;
  /** Ambiguous words written with a capital anywhere (sentence start included). */
  capitalized: Set<string>;
  /** How often each word occurs (split parts included). */
  counts: Map<string, number>;
}

type Form = 'tech' | 'plain';

/** Tokens with `/` and `-` joins also split into their parts (`jwt/oauth` → `jwt`, `oauth`). */
export function splitJoined(w: readonly string[]): string[] {
  return w.flatMap((t) => (/[/-]/.test(t) ? t.split(/[/-]/).filter((p) => p !== '') : [t]));
}

interface Part {
  word: string;
  text: string;
  /** Index of the token this part belongs to. */
  token: number;
  first: boolean;
}

function partsOf(tokens: readonly CaseToken[]): Part[] {
  const out: Part[] = [];
  tokens.forEach((t, token) => {
    if (!/[/-]/.test(t.text)) {
      out.push({ word: t.word, text: t.text, token, first: true });
      return;
    }
    const texts = t.text.split(/[/-]/).filter((p) => p !== '');
    texts.forEach((text, i) => out.push({ word: text.toLowerCase(), text, token, first: i === 0 }));
  });
  return out;
}

/** How an ambiguous word is written at this position. */
function formOf(part: Part, tok: CaseToken): Form {
  if (part.first && tok.dotBefore) return 'tech';
  if (!/^\p{Lu}/u.test(part.text)) return 'plain';
  if (/^\p{Lu}{2,}$/u.test(part.text)) return 'tech';
  return part.first && tok.initial ? 'plain' : 'tech';
}

function addKeys(keys: Set<string>, seq: readonly { word: string; ok: boolean }[]): void {
  for (let n = 1; n <= 3; n++) {
    for (let i = 0; i + n <= seq.length; i++) {
      if (n === 1 && !seq[i]!.ok) continue;
      keys.add(
        canonicalSkillKey(
          seq
            .slice(i, i + n)
            .map((x) => x.word)
            .join(' '),
        ),
      );
    }
  }
}

export function termContext(text: string): TermContext {
  const tokens = caseTokens(text);
  const parts = partsOf(tokens);
  const tech = new Set<string>();
  const capitalized = new Set<string>();
  const counts = new Map<string, number>();
  const isTech = (p: Part) => !AMBIGUOUS_WORDS.has(p.word) || formOf(p, tokens[p.token]!) === 'tech';
  for (const p of parts) {
    counts.set(p.word, (counts.get(p.word) ?? 0) + 1);
    if (!AMBIGUOUS_WORDS.has(p.word)) continue;
    if (isTech(p)) tech.add(p.word);
    if (/^\p{Lu}/u.test(p.text) || (p.first && tokens[p.token]!.dotBefore)) capitalized.add(p.word);
  }
  const keys = new Set<string>();
  addKeys(
    keys,
    tokens.map((t, i) => ({ word: t.word, ok: isTech({ word: t.word, text: t.text, token: i, first: true }) })),
  );
  addKeys(
    keys,
    parts.map((p) => ({ word: p.word, ok: isTech(p) })),
  );
  const words = tokens.map((t) => t.word);
  const split = parts.map((p) => p.word);
  return { words, split, wordSet: new Set([...words, ...split]), keys, tech, capitalized, counts };
}

const ambiguousSingle = (t: Term): string | null => (t.words.length === 1 && AMBIGUOUS_WORDS.has(t.words[0]!) ? t.words[0]! : null);

/** True if the text behind `ctx` names the term (an ambiguous word only in its technical form). */
export function termGrounded(ctx: TermContext, t: Term): boolean {
  const key = canonicalSkillKey(t.term);
  const single = ambiguousSingle(t);
  if (single !== null) return ctx.tech.has(single) || ctx.keys.has(key) || (!COMMON_ENGLISH_WORDS.has(single) && ctx.capitalized.has(single));
  return containsPhrase(ctx.words, t.words) || containsPhrase(ctx.split, t.words) || ctx.keys.has(key);
}

export interface TermIndex {
  /** First word → terms starting with it, longest first. */
  byWord: Map<string, Term[]>;
  /** Canonical key → term. */
  byKey: Map<string, Term>;
  /** Single words of terms that came from the pool or the job (not only the lexicon). */
  relevant: Set<string>;
}

function indexInto(ix: TermIndex, terms: readonly Term[], relevant: boolean): void {
  for (const t of terms) {
    const first = t.words[0];
    if (first === undefined) continue;
    const list = ix.byWord.get(first) ?? [];
    list.push(t);
    ix.byWord.set(first, list);
    const key = canonicalSkillKey(t.term);
    if (key !== '' && !ix.byKey.has(key)) ix.byKey.set(key, t);
    if (relevant) {
      if (t.words.length === 1) ix.relevant.add(first);
      // `Express.js` in the pool or the job makes a bare `express` relevant too.
      for (const w of COMMON_ENGLISH_WORDS) if (canonicalSkillKey(w) === key) ix.relevant.add(w);
    }
  }
}

let lexiconIndex: TermIndex | null = null;

/** An index over the lexicon plus `extra` terms (pool skills, job skills). */
export function termIndex(extra: readonly Term[] = []): TermIndex {
  if (!lexiconIndex) {
    lexiconIndex = { byWord: new Map(), byKey: new Map(), relevant: new Set() };
    indexInto(lexiconIndex, TECH_TERM_WORDS, false);
  }
  if (extra.length === 0) return lexiconIndex;
  const ix: TermIndex = {
    byWord: new Map([...lexiconIndex.byWord].map(([k, v]) => [k, [...v]])),
    byKey: new Map(lexiconIndex.byKey),
    relevant: new Set(),
  };
  // Extra terms first for a key, so the issue shows the pool's / job's spelling.
  for (const t of extra) {
    const key = canonicalSkillKey(t.term);
    if (key !== '') ix.byKey.set(key, t);
  }
  indexInto(ix, extra, true);
  for (const list of ix.byWord.values()) list.sort((a, b) => b.words.length - a.words.length);
  return ix;
}

export interface Detection {
  term: Term;
  /** `plain`: an ambiguous word in lower case (or capitalized at a sentence start). */
  form: Form;
  /** The canonical words the occurrence covers. */
  words: string[];
  /** Indices (into `caseTokens(text)`) of the tokens the occurrence covers. */
  tokens: number[];
}

const BEFORE_SKILL = /(?:\b(?:in|with|using|via|and|or|on|know|knows|use|uses|used|learn|learned|learning|write|wrote|written|code|coded|coding|program|programmed|programming)|[,/(&+])\s*$/i;
const AFTER_SKILL = /^\s*(?:$|[,.;:)!?/&+]|(?:and|or)\b)/i;
/** Nouns that make the word before them a technology ("go services", "excel macros", "shell scripts"). */
const TECH_NOUN_AFTER = /^\s+(?:services?|apis?|backend|microservices?|apps?|developers?|programming|language|frameworks?|sdk|scripts?|scripting|macros?|spreadsheets?|modules?|packages?|library|libraries|codebase)\b/i;
/** Last words of a spaced-out spelling (`Node JS`, `Postgre SQL`, `Git Hub`). */
const VARIANT_TAILS = new Set(['js', 'sql', 'db', 'net', 'css', 'script', 'hub', 'lab', 'ci', 'cd', 'bi', 'ui', 'api', 'apis']);

export interface DetectOptions {
  /**
   * When true, a common English word (`go`, `rest`, `express`) in plain form is a claim whenever
   * the pool or the job names that skill; otherwise only inside a skill list.
   */
  strictRelevant?: boolean;
}

const joinKey = (seq: readonly Part[], i: number, n: number) =>
  canonicalSkillKey(
    seq
      .slice(i, i + n)
      .map((x) => x.word)
      .join(' '),
  );

/**
 * Every skill-term occurrence in `text`. A multi-word term hides the single-word terms inside it
 * (`Spring Boot` is not also a `Spring` claim).
 */
export function detectTerms(text: string, ix: TermIndex, opts: DetectOptions = {}): Detection[] {
  const tokens = caseTokens(text);
  const raw = canonCase(text);
  const scan = (seq: readonly Part[]): Detection[] => {
    const out: Detection[] = [];
    let covered = -1;
    for (let i = 0; i < seq.length; i++) {
      const p = seq[i]!;
      // A multi-word term starting here (longest first), or its spaced-out spelling.
      let hit: Term | undefined;
      let n = 0;
      for (const t of ix.byWord.get(p.word) ?? []) {
        if (t.words.length === 1) break;
        if (t.words.every((w, j) => seq[i + j]?.word === w)) {
          hit = t;
          n = t.words.length;
          break;
        }
      }
      for (let m = 3; m >= 2 && !hit; m--) {
        if (i + m > seq.length || !VARIANT_TAILS.has(seq[i + m - 1]!.word)) continue;
        hit = ix.byKey.get(joinKey(seq, i, m));
        n = m;
      }
      if (hit) {
        out.push({ term: hit, form: 'tech', words: seq.slice(i, i + n).map((x) => x.word), tokens: [...new Set(seq.slice(i, i + n).map((x) => x.token))] });
        covered = Math.max(covered, i + n - 1);
        continue;
      }
      if (i <= covered) continue;
      const single = (ix.byWord.get(p.word) ?? []).find((t) => t.words.length === 1);
      const t = single ?? ix.byKey.get(canonicalSkillKey(p.word));
      if (!t) continue;
      if (!AMBIGUOUS_WORDS.has(p.word)) {
        out.push({ term: t, form: 'tech', words: [p.word], tokens: [p.token] });
        continue;
      }
      const tok = tokens[p.token]!;
      const form = formOf(p, tok);
      if (form === 'plain') {
        if (!single && ALIAS_ONLY_WORDS.has(p.word)) continue;
        if (COMMON_ENGLISH_WORDS.has(p.word)) {
          const after = raw.slice(tok.index + tok.text.length);
          const asSkill = p.text === tok.text && ((BEFORE_SKILL.test(raw.slice(0, tok.index)) && AFTER_SKILL.test(after)) || TECH_NOUN_AFTER.test(after));
          if (!asSkill && !(opts.strictRelevant && ix.relevant.has(p.word))) continue;
        }
      }
      out.push({ term: t, form, words: [p.word], tokens: [p.token] });
    }
    return out;
  };
  const out = scan(tokens.map((t, token) => ({ word: t.word, text: t.text, token, first: true })));
  if (tokens.some((t) => /[/-]/.test(t.text))) {
    // The split view (`React/Redux`, `go-based`) adds only what the whole-token view did not report.
    const seen = new Set(out.map((d) => `${d.form}\u0000${d.term.term}`));
    out.push(...scan(partsOf(tokens)).filter((d) => !seen.has(`${d.form}\u0000${d.term.term}`)));
  }
  return out;
}
