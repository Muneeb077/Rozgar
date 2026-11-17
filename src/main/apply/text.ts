/**
 * Label normalization and similarity for matching form questions (pure, linear time). Labels come
 * from untrusted pages, so every function clips its input first.
 */
import { canonicalSkillKey, TECH_TERM_WORDS } from '../tailoring/lexicon';
import { words } from '../tailoring/text';

/** Longest label/option text considered; anything after this is ignored. */
export const MAX_LABEL_CHARS = 600;

const STOPWORDS = new Set([
  'a', 'an', 'the', 'of', 'to', 'in', 'for', 'on', 'at', 'by', 'with', 'and', 'or', 'is', 'are', 'be', 'you',
  'your', 'do', 'does', 'did', 'we', 'our', 'us', 'this', 'that', 'it', 'as', 'if', 'any', 'please', 'which',
  'what', 'how', 'have', 'has', 'can', 'will', 'would', 'i', 'my', 'me', 'am', 'from', 'about',
]);

/** `Yes/No`, `Yes or No`, `Y/N`, optionally `/N/A` (lower-cased input). */
const YES_NO = String.raw`(?:yes\s*(?:\/|\bor\b)\s*no|no\s*(?:\/|\bor\b)\s*yes|y\s*\/\s*n|n\s*\/\s*y)(?:\s*(?:\/|\bor\b)\s*n\s*\/?\s*a)?`;

/**
 * A bracketed answer-format hint: `(Yes/No)`, `[Y/N]`, `(No / Yes)`, `(Yes or No)`, `(Yes/No/N/A)`.
 * Not part of the question (B2-FA03, B2-X08).
 */
const ANSWER_HINT = new RegExp(String.raw`[([]\s*${YES_NO}\s*[)\]]`, 'g');

/** The same hint unbracketed at the end of the label (`… Canada? Yes or No`, `… – Yes/No/N/A`; B2-X08). */
const TRAILING_HINT = new RegExp(String.raw`(?:^|[?:.,;\-–—]|\s)\s*${YES_NO}\s*[.?!]?\s*$`);

/**
 * Rarer spellings of C-family names, rewritten to the canonical one before anything else reads the
 * label (B2-X07): `C ++` / `C + +` / `C plus plus` → `C++`; `C♯` / `C Sharp` → `C#`; `F♯` / `F Sharp` → `F#`.
 */
function canonSpellings(s: string): string {
  return s
    .replace(/(?<![\p{L}\p{N}+#])c\s*(?:\+\s*\+|\+\s*plus|plus\s*plus|plus\s*\+)(?![\p{L}\p{N}+#])/giu, (m) => `${m[0]}++`)
    .replace(/(?<![\p{L}\p{N}+#])([cf])\s*(?:♯|-?\s*sharp\b)(?![+#])/giu, '$1#');
}

/** Clipped, NFKC and C-family spellings canonical: the form every reader of a raw label starts from. */
function prepLabel(raw: string): string {
  return canonSpellings(raw.slice(0, MAX_LABEL_CHARS).normalize('NFKC'));
}

/**
 * Lower-cased, NFKC, required markers, "(optional)" and answer-format hints (`(Yes/No)`) dropped,
 * punctuation collapsed to single spaces. `First Name*` → `first name`; `E-mail address ✱` →
 * `e mail address`. Technology punctuation stays part of its token (B2-FA01): `C++` → `c++`,
 * `C#` → `c#`, `F#` → `f#`, `.NET` → `.net`, `Node.js` → `node.js`, so they never collapse into
 * `c` / `net` / `node js`; rarer spellings (`C ++`, `C♯`, `C Sharp`, `F Sharp`) are canonicalised
 * first (B2-X07). `No.`, `No`, `Nº`, `№` and `#` used as "number" (`No. of years`, `No of years`,
 * `# of years`) read `number` (B2-FA03, B2-X08); a trailing or bracketed `Yes or No` / `Yes/No/N/A`
 * hint is dropped.
 */
export function normalizeLabel(raw: string): string {
  // `Nº` / `№` before NFKC, which turns them into a plain `No`.
  return prepLabel(raw.slice(0, MAX_LABEL_CHARS).replace(/(?<![\p{L}\p{N}])(?:n[º°]|№)\.?/giu, ' number '))
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/\((optional|required)\)/g, ' ')
    .replace(ANSWER_HINT, ' ')
    .replace(TRAILING_HINT, ' ')
    .replace(/[*✱]/g, ' ')
    .replace(/'/g, '')
    .replace(/\bno\.(?=\s*(?:of\b|\d|#))|\bno(?=\s+of\b)/g, ' number ')
    .replace(/(?<![\p{L}\p{N}])#(?=\s*(?:of\b|\d))/gu, ' number ')
    .replace(/[^\p{L}\p{N}+#.]+/gu, ' ')
    .split(' ')
    .map(techToken)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * One space-free chunk of a label: `+` / `#` survive only as the suffix of a word (`c++`, `c#`),
 * `.` only inside or before a lexicon technology (`node.js`, `.net`, `asp.net`); anything else is
 * a separator, so `U.S.` stays `u s` and `e.g.` stays `e g`.
 */
function techToken(chunk: string): string {
  if (!/[+#.]/.test(chunk)) return chunk;
  const dotted = chunk.replace(/[+#]+(?=[\p{L}\p{N}.])|(?<![\p{L}+#])[+#]+/gu, ' ').replace(/\.+$/, '');
  return dotted
    .split(' ')
    .map((part) => {
      if (!part.includes('.')) return part;
      const t = part.replace(/^\.+(?=\.)/, '');
      return TERM_KEYS.has(canonicalSkillKey(t)) && /^\.?[\p{L}\p{N}]+(?:\.[\p{L}\p{N}]+)*[+#]*$/u.test(t) ? t : t.replace(/\./g, ' ');
    })
    .join(' ');
}

function stem(word: string): string {
  if (/[+#.]/.test(word)) return word;
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** Content tokens of a normalized label: stopwords dropped, technology aliases resolved (`node.js` = `node`), light plural stemming. */
export function contentTokens(normalized: string): string[] {
  return normalized
    .split(' ')
    .filter((w) => w !== '' && !STOPWORDS.has(w))
    .map((w) => {
      const k = canonicalSkillKey(w);
      return TERM_KEYS.has(k) ? `tech:${k}` : stem(w);
    });
}

/** Highest score a non-identical pair can get. */
export const FUZZY_MAX = 0.99;

/**
 * Dice coefficient of the two labels' content-token sets, in [0, 1]. Identical normalized labels
 * score 1 (even when they are only stopwords); any other pair at most {@link FUZZY_MAX}.
 */
export function labelSimilarity(a: string, b: string): number {
  const na = normalizeLabel(a);
  const nb = normalizeLabel(b);
  if (na === '' || nb === '') return 0;
  if (na === nb) return 1;
  const ta = new Set(contentTokens(na));
  const tb = new Set(contentTokens(nb));
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared += 1;
  // Only identical normalized labels score 1; a fuzzy match tops out just below.
  return Math.min(FUZZY_MAX, (2 * shared) / (ta.size + tb.size));
}

/** Negation words (apostrophes are already dropped by `normalizeLabel`: `don't` → `dont`). */
const NEGATIONS = new Set([
  'not', 'no', 'never', 'none', 'nor', 'neither', 'non', 'without', 'cannot', 'cant', 'dont', 'doesnt', 'didnt',
  'isnt', 'arent', 'wasnt', 'werent', 'wont', 'wouldnt', 'shouldnt', 'couldnt', 'havent', 'hasnt', 'hadnt',
]);

/** Negating prefixes: `unemployed` / `employed`, `non-technical` (→ `non technical`) is covered by `non`. */
const NEGATING_PREFIXES = ['non', 'un', 'in', 'dis'];

const TERM_KEYS: ReadonlySet<string> = new Set(TECH_TERM_WORDS.map((t) => canonicalSkillKey(t.term)));

/** Canonical keys of the lexicon technologies a label names (multi-word terms first; aliases resolved). */
export function techTermsIn(label: string): Set<string> {
  const w = words(prepLabel(label));
  const used = new Array<boolean>(w.length).fill(false);
  const out = new Set<string>();
  for (const t of TECH_TERM_WORDS) {
    const n = t.words.length;
    outer: for (let i = 0; i + n <= w.length; i++) {
      for (let j = 0; j < n; j++) if (used[i + j] || w[i + j] !== t.words[j]) continue outer;
      for (let j = 0; j < n; j++) used[i + j] = true;
      out.add(canonicalSkillKey(t.term));
    }
  }
  w.forEach((tok, i) => {
    if (used[i]) return;
    const k = canonicalSkillKey(tok);
    if (TERM_KEYS.has(k)) out.add(k);
  });
  return out;
}

/**
 * Negation words of a normalized label, counted. Not negations (B2-FA03): an unbracketed `yes no` /
 * `y n` answer-format hint, and the conditional `if not` / `if no` ("If not, please explain").
 * (`(Yes/No)` and `No.` as "number" are already gone in `normalizeLabel`.)
 */
function negationCounts(tokens: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  tokens.forEach((t, i) => {
    if (!NEGATIONS.has(t)) return;
    const prev = tokens[i - 1];
    if (t === 'no' && (prev === 'yes' || tokens[i + 1] === 'yes')) return;
    // `yes or no` / `no or yes` left mid-label (B2-X08).
    if (t === 'no' && ((prev === 'or' && tokens[i - 2] === 'yes') || (tokens[i + 1] === 'or' && tokens[i + 2] === 'yes'))) return;
    if ((t === 'not' || t === 'no') && prev === 'if') return;
    m.set(t, (m.get(t) ?? 0) + 1);
  });
  return m;
}

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  hundred: 100, thousand: 1000, million: 1000000, single: 1, once: 1, twice: 2, dozen: 12,
};

/**
 * Unit suffixes a number may be glued to and still be a number (B2-X06): `40hrs`, `50km`, `5yrs`,
 * `3yr`, `10k`, `2x`, `1st`, `9am`. `k` multiplies by 1000 (`$50k` = `$50,000`). Anything else glued
 * to the digits (`k8s`, `EC2`, `S3`, `IPv6`, `2FA`) is an identifier, not a number.
 */
const UNIT_SUFFIX =
  'h|hr|hrs|hour|hours|km|kms|mi|mile|miles|m|k|yr|yrs|y|yo|year|years|mo|mos|month|months|wk|wks|week|weeks|' +
  'd|day|days|lb|lbs|kg|kgs|x|mph|kph|kmh|min|mins|sec|secs|st|nd|rd|th|bit|gb|mb|tb|am|pm|ft|cm|mm|ppl|people';
const NUMBER_RE = new RegExp(String.raw`(?<![\p{L}\p{N}.])(\d+(?:\.\d+)?)(?:(${UNIT_SUFFIX})(?![\p{L}\p{N}]))?(?![\p{L}\p{N}])`, 'giu');

/** Roman numerals II–XXXIX written in capitals (`Level II`, `Class IV`); a lone `I` only after a level word. */
const ROMAN_RE = /(?<![\p{L}\p{N}])(X{0,3})(IX|IV|V?I{0,3})(?![\p{L}\p{N}])/gu;
const ROMAN_LEVEL_WORD = /(?:level|class|tier|grade|phase|part|type|stage|step|category|band|series|gen|generation|world war)\s*$/i;
const ROMAN_VALUE: Readonly<Record<string, number>> = { I: 1, V: 5, X: 10 };

function romanValue(s: string): number {
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const v = ROMAN_VALUE[s[i]!]!;
    const next = ROMAN_VALUE[s[i + 1] ?? ''] ?? 0;
    total += v < next ? -v : v;
  }
  return total;
}

/**
 * The numbers a label names, normalized (`1,000` = `1000`, `05` = `5`, `five` = `5`, `3.0` = `3`,
 * `50k` = `50000`, `III` = `3`), as a sorted, de-duplicated list (B2-FA02, B2-X06, B2-X07). A number
 * glued to a unit (`40hrs`, `50km`) counts; digits inside a word (`k8s`, `EC2`, `S3`) do not.
 */
export function numbersIn(label: string): string[] {
  const out = new Set<string>();
  const raw = prepLabel(label).replace(/(?<=\d)[,_ ](?=\d{3}(?!\d))/g, '');
  for (const m of raw.matchAll(NUMBER_RE)) {
    const n = Number(m[1]) * (m[2]?.toLowerCase() === 'k' ? 1000 : 1);
    out.add(String(n));
  }
  for (const m of raw.matchAll(ROMAN_RE)) {
    const r = m[0];
    if (r === '' || (r === 'I' && !ROMAN_LEVEL_WORD.test(raw.slice(0, m.index)))) continue;
    out.add(String(romanValue(r)));
  }
  for (const w of normalizeLabel(label).split(' ')) {
    const n = NUMBER_WORDS[w];
    if (n !== undefined) out.add(String(n));
  }
  return [...out].sort();
}

/** A prefixed word on one side whose stem is a word of the other side only (`unemployed` vs `employed`). */
function prefixNegated(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const t of a) {
    for (const p of NEGATING_PREFIXES) {
      if (t.length <= p.length + 2 || !t.startsWith(p)) continue;
      const rest = t.slice(p.length);
      if (b.has(rest) && !a.has(rest)) return true;
    }
  }
  return false;
}

/**
 * True when two different questions must not share an answer: they name different technologies
 * (lexicon terms, aliases resolved; B2-A04, B2-FA01), different numbers (`at least 5 years` vs
 * `at least 3 years`; B2-FA02), or one is negated where the other is not (`not` / `no` / `never` /
 * `don't` ..., or an `un-` / `non-` form of the other's word). Applies to exact (normalized) matches
 * as well as fuzzy ones.
 */
export function distinctTerms(a: string, b: string): boolean {
  const ta = techTermsIn(a);
  const tb = techTermsIn(b);
  if (ta.size !== tb.size || [...ta].some((k) => !tb.has(k))) return true;
  if (numbersIn(a).join(' ') !== numbersIn(b).join(' ')) return true;
  const wa = normalizeLabel(a).split(' ').filter(Boolean);
  const wb = normalizeLabel(b).split(' ').filter(Boolean);
  const na = negationCounts(wa);
  const nb = negationCounts(wb);
  if (na.size !== nb.size || [...na].some(([k, n]) => nb.get(k) !== n)) return true;
  const sa = new Set(wa.map(stem));
  const sb = new Set(wb.map(stem));
  return prefixNegated(sa, sb) || prefixNegated(sb, sa);
}
