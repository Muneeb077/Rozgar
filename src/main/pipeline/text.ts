/** Small text helpers shared by the pipeline. */

/** Lower-case, strip diacritics (é -> e), NFKC-normalize. Used for keyword and filter matching. */
export function fold(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .normalize('NFKC')
    .toLowerCase();
}

/** `fold` plus every run of non letters/digits collapsed to one space. */
export function foldWords(s: string): string {
  return fold(s)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** True if `phrase` (already folded, space-separated words) occurs in `words` on word boundaries. */
export function hasPhrase(words: string, phrase: string): boolean {
  return ` ${words} `.includes(` ${phrase} `);
}

export function hasAnyPhrase(words: string, phrases: readonly string[]): boolean {
  const padded = ` ${words} `;
  return phrases.some((p) => padded.includes(` ${p} `));
}
