/**
 * Text normalization for the grounding verifier and match scoring (pure, no AI).
 *
 * - `clean`: NFKC, invisible / bidi-control characters removed, look-alike letters (Cyrillic, Greek)
 *   mapped to their ASCII twins, so `Kubernеtes` (Cyrillic е) compares equal to `Kubernetes`.
 * - `suspiciousChars`: the characters that `clean` had to remove or map. A rewrite that contains any
 *   the source does not is rejected (an ATS would read a different word than the user reviewed).
 *   Decimal digits of other scripts (`٥٠`, `५०`) are mapped to ASCII digits the same way (B2-B03), so
 *   a number cannot hide from the number checks.
 * - `canon`: `clean` + lower case + diacritics folded + `**bold**` markers removed.
 * - `words`: canonical word tokens (letters, digits and the joiners `+ # . / -` inside a token).
 */

/** Zero-width, soft hyphen, bidi controls, word joiners, BOM, variation selectors, tags. */
// eslint-disable-next-line no-misleading-character-class -- these are listed one by one on purpose
const INVISIBLE = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\u{E0000}-\u{E007F}]/gu;

/** Common confusables → ASCII (Cyrillic, Greek, a few Latin extensions). */
const CONFUSABLES: Record<string, string> = {
  // Cyrillic lower
  а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x',
  ѕ: 's', і: 'i', ї: 'i', ј: 'j', ԁ: 'd', ԛ: 'q', ԝ: 'w', һ: 'h', ӏ: 'l', ɡ: 'g', ո: 'n', ս: 'u',
  // Cyrillic upper
  А: 'A', В: 'B', Е: 'E', Ё: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', У: 'Y', Х: 'X',
  Ѕ: 'S', І: 'I', Ї: 'I', Ј: 'J', Ԁ: 'D', Ԛ: 'Q', Ԝ: 'W', Һ: 'H', Ӏ: 'I',
  // Greek
  α: 'a', β: 'b', ε: 'e', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', ω: 'w',
  Α: 'A', Β: 'B', Ε: 'E', Ζ: 'Z', Η: 'H', Ι: 'I', Κ: 'K', Μ: 'M', Ν: 'N', Ο: 'O', Ρ: 'P', Τ: 'T', Υ: 'Y', Χ: 'X',
  // Latin look-alikes
  ı: 'i', ȷ: 'j', ℓ: 'l', ꓲ: 'I', ǀ: 'l',
};
const CONFUSABLE_RE = new RegExp(`[${Object.keys(CONFUSABLES).join('')}]`, 'gu');

/** A decimal digit outside ASCII (after NFKC, which already folds full-width and mathematical digits). */
const FOREIGN_DIGIT = /(?![0-9])\p{Nd}/gu;
const IS_DIGIT = /^\p{Nd}$/u;

/** ASCII digit for any `\p{Nd}` character: Unicode digit runs are 10 consecutive code points, zero first. */
function asciiDigit(ch: string): string {
  const cp = ch.codePointAt(0)!;
  let start = cp;
  while (cp - start < 60 && IS_DIGIT.test(String.fromCodePoint(start - 1))) start--;
  return String((cp - start) % 10);
}

export function clean(s: string): string {
  return s
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .replace(CONFUSABLE_RE, (c) => CONFUSABLES[c] ?? c)
    .replace(FOREIGN_DIGIT, asciiDigit);
}

/** Characters that `clean` removes or maps (each reported once). */
export function suspiciousChars(s: string): string[] {
  const n = s.normalize('NFKC');
  const out = new Set<string>();
  for (const m of n.matchAll(INVISIBLE)) out.add(m[0]);
  for (const m of n.matchAll(CONFUSABLE_RE)) out.add(m[0]);
  for (const m of n.matchAll(FOREIGN_DIGIT)) out.add(m[0]);
  return [...out];
}

/**
 * B2-F06: letters (and combining marks) outside Basic Latin, Latin-1 and Latin Extended-A after NFKC
 * (`ɑ` U+0251, `ꜱ` U+A731, Cherokee `ꮃ`, Cyrillic, Greek …), each reported once. A look-alike table
 * can never be complete, so screening questions and AI statements that contain one fail closed.
 */
export function foreignLetters(s: string): string[] {
  const out = new Set<string>();
  for (const m of s.normalize('NFKC').matchAll(/[\p{L}\p{M}]/gu)) if (m[0].codePointAt(0)! > 0x17f) out.add(m[0]);
  return [...out];
}

export const stripBold =(s: string): string => s.replace(/\*\*/g, '');

/** `canon` without the lower-casing (for checks that look at how a word is written). */
export function canonCase(s: string): string {
  return stripBold(clean(s))
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .normalize('NFC')
    .replace(/[‐-―−]/g, '-')
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”″]/g, '"');
}

/** Canonical comparison form. */
export function canon(s: string): string {
  return canonCase(s).toLowerCase();
}

const WORD = /[\p{L}\p{N}]+(?:[./'-][\p{L}\p{N}]+)*[+#]*/gu;

/** Canonical word tokens of `s`. `.NET` → `net`; `C++` → `c++`; `Node.js` → `node.js`; `CI/CD` → `ci/cd`. */
export function words(s: string): string[] {
  return [...canon(s).matchAll(WORD)].map((m) => m[0].replace(/'s$/, ''));
}

export interface CaseToken {
  /** As written (canonical punctuation, original case). */
  text: string;
  /** The canonical word (what `words` returns for it). */
  word: string;
  index: number;
  /** First token of the text or of a sentence / clause (after `. ! ? : ;` or a dash). */
  initial: boolean;
  /** Directly preceded by a dot (`.NET`). */
  dotBefore: boolean;
}

/** The tokens of `words(s)`, one for one, with their written form and position in `canonCase(s)`. */
export function caseTokens(s: string): CaseToken[] {
  const c = canonCase(s);
  return [...c.matchAll(WORD)].map((m) => {
    const before = c.slice(0, m.index).trimEnd();
    return {
      text: m[0].replace(/'s$/i, ''),
      word: m[0].toLowerCase().replace(/'s$/, ''),
      index: m.index,
      initial: before === '' || /[.!?:;-]$/.test(before),
      dotBefore: c[m.index - 1] === '.',
    };
  });
}

/** Like `words`, but on the cleaned (not lower-cased) text, with each token's offset. */
export function rawTokens(s: string): { text: string; index: number }[] {
  const c = stripBold(clean(s));
  return [...c.matchAll(WORD)].map((m) => ({ text: m[0].replace(/'s$/i, ''), index: m.index }));
}

/**
 * Key for skill comparison: canonical, separators removed, `js` suffix kept. `Node.js` = `NodeJS` =
 * `node js` → `nodejs`. Aliases (`k8s`, `postgres`, `js`) are resolved by the lexicon.
 */
export function skillKey(s: string): string {
  return canon(s)
    .replace(/[\s._/-]+/g, '')
    .replace(/^\.+/, '');
}

/** True if the word sequence `needle` occurs in `hay` on token boundaries. */
export function containsPhrase(hay: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0) return true;
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/** Splits prose into sentences on `.`/`!`/`?` followed by whitespace, and on newlines. */
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((t) => t.trim())
    .filter((t) => t !== '');
}
