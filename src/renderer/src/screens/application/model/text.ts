/**
 * Small text helpers for the application review models. Pure functions, no DOM, no IPC.
 * Everything here works on untrusted text (posting labels, AI output): it only compares and splits,
 * it never builds markup.
 */

/** Content items mark bold with `**` (the `.tex` importer); the review shows plain text. */
export function plain(text: string): string {
  return text.replaceAll('**', '');
}

/** Plain text with whitespace collapsed, for comparing two versions of the same sentence. */
export function norm(text: string): string {
  return plain(text).normalize('NFKC').replace(/\s+/g, ' ').trim();
}

/** Case-insensitive comparison key. */
export function key(text: string): string {
  return norm(text).toLowerCase();
}

/** Splits prose into sentences at `. ! ?` followed by whitespace and a capital, digit or quote. */
export function splitSentences(paragraph: string): string[] {
  const t = paragraph.replace(/\s+/g, ' ').trim();
  if (t === '') return [];
  return t
    .split(/(?<=[.!?])\s+(?=["'(\p{Lu}\p{N}])/u)
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

/** Splits text into paragraphs at blank lines. */
export function splitParagraphs(text: string): string[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n+/)
    .map((p) => p.trim())
    .filter((p) => p !== '');
}

/**
 * Splits a skills line (`React, Node.js (Express, Koa), SQL`) on top-level commas and semicolons,
 * like main's `resume/skills.ts`.
 */
export function splitSkills(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of plain(text)) {
    if (ch === '(' || ch === '[') depth++;
    else if ((ch === ')' || ch === ']') && depth > 0) depth--;
    if ((ch === ',' || ch === ';') && depth === 0) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s !== '');
}

const STOP = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'which', 'while', 'have', 'has', 'had',
  'was', 'were', 'are', 'been', 'being', 'our', 'their', 'them', 'they', 'its', 'about', 'also', 'than',
  'then', 'when', 'where', 'what', 'who', 'how', 'all', 'any', 'each', 'more', 'most', 'such', 'can',
  'will', 'would', 'could', 'should', 'may', 'not', 'but', 'you', 'your', 'i', 'my', 'me', 'am',
]);

/** Content words (3+ letters, lower case, stop words removed) for overlap matching. */
export function contentWords(text: string): string[] {
  const words = norm(text).toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#.-]*[\p{L}\p{N}+#]|[\p{L}\p{N}]/gu) ?? [];
  return words.filter((w) => w.length >= 3 && !STOP.has(w));
}

/**
 * Indices (into `values`) that form one longest strictly increasing subsequence. Elements outside it
 * are the ones that "moved" when comparing an order against the original order.
 */
export function longestIncreasing(values: readonly number[]): Set<number> {
  const n = values.length;
  const tails: number[] = [];
  const prev: number[] = new Array<number>(n).fill(-1);
  for (let i = 0; i < n; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (values[tails[mid]!]! < values[i]!) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1]!;
    tails[lo] = i;
  }
  const keep = new Set<number>();
  let k = tails.length > 0 ? tails[tails.length - 1]! : -1;
  while (k !== -1) {
    keep.add(k);
    k = prev[k]!;
  }
  return keep;
}
