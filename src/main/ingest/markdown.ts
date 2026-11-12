/**
 * Markdown (GitHub READMEs, `.md` files) -> plain text. Not a renderer: it only removes syntax so the
 * prose remains. Embedded HTML goes through the pipeline's hardened `htmlToText` (scripts, styles and
 * every tag removed). Code blocks are dropped: they are not resume prose. Input is capped first, and
 * every regex is applied per line or is linear, so hostile input cannot stall the main process.
 */
import { htmlToText } from '../pipeline/html';
import { cleanText, MAX_ITEM_TEXT } from './sanitize';

/** Markdown beyond this many characters is ignored. */
export const MAX_MARKDOWN_INPUT = 200_000;
/** A single line longer than this is cut (minified blobs, base64 images). */
const MAX_LINE = 2_000;

function dropCodeFences(lines: string[]): string[] {
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence === null) {
      if (m) fence = m[1]!.charAt(0).repeat(m[1]!.length);
      else out.push(line);
    } else if (m && m[1]!.charAt(0) === fence.charAt(0) && m[1]!.length >= fence.length) {
      fence = null;
    }
  }
  return out;
}

/**
 * `indexOf(ch, from)` for calls with non-decreasing `from`: each search resumes where the last one
 * stopped, so all calls on one line together scan it once (B1-RA01).
 */
function forwardFinder(s: string, ch: string): (from: number) => number {
  let at = -1;
  let done = false;
  return (from) => {
    if (done) return -1;
    if (at >= from) return at;
    at = s.indexOf(ch, from);
    if (at === -1) done = true;
    return at;
  };
}

/**
 * `[text](url)` / `[text][ref]` (with `bang`: `![alt](url)` / `![alt][ref]`) as the former regexes
 * `!?\[([^\]]{min,500})\]\([^)]{0,2000}\)` / `…\]\[[^\]]{0,200}\]` matched them, in one forward pass:
 * text and tail can't contain their closing character, so the first `]` / `)` after the opener is the
 * only candidate, and forward finders locate those without rescanning.
 */
function replaceBrackets(line: string, bang: boolean, tail: '(' | '[', min: number, keepText: boolean): string {
  const opener = bang ? '![' : '[';
  const close = forwardFinder(line, ']');
  const tailClose = forwardFinder(line, tail === '(' ? ')' : ']');
  const maxTail = tail === '(' ? 2000 : 200;
  let out = '';
  let last = 0;
  let i = 0;
  for (;;) {
    const p = line.indexOf(opener, i);
    if (p === -1) break;
    const textStart = p + opener.length;
    const q = close(textStart);
    if (q === -1) break; // no `]` after here: no later opener can match either
    const textLen = q - textStart;
    if (textLen >= min && textLen <= 500 && line[q + 1] === tail) {
      const r = tailClose(q + 2);
      if (r !== -1 && r - (q + 2) <= maxTail) {
        out += line.slice(last, p) + (keepText ? line.slice(textStart, q) : '');
        last = i = r + 1;
        continue;
      }
    }
    i = p + 1;
  }
  return last === 0 ? line : out + line.slice(last);
}

/** `` `code` `` → `code` (1–500 chars, no backtick inside), one pass. */
function replaceCode(line: string): string {
  let out = '';
  let last = 0;
  let p = line.indexOf('`');
  while (p !== -1) {
    const q = line.indexOf('`', p + 1);
    if (q === -1) break;
    const len = q - p - 1;
    if (len >= 1 && len <= 500) {
      out += line.slice(last, p) + line.slice(p + 1, q);
      last = q + 1;
      p = line.indexOf('`', q + 1);
    } else p = q;
  }
  return last === 0 ? line : out + line.slice(last);
}

/**
 * `**text**` / `__text__` → `text` (1–500 chars, not starting or ending with a space). The closer is
 * the first `**` / `__` whose preceding char is not a space; one forward scan per delimiter finds them.
 */
function replaceStrong(line: string): string {
  const closers = (d: number) => {
    let at = -1;
    let pos = 0;
    return (from: number): number => {
      if (at >= from) return at;
      for (let e = Math.max(from, pos); e + 1 < line.length; e++) {
        if (line.charCodeAt(e) === d && line.charCodeAt(e + 1) === d && !isWs(line.charCodeAt(e - 1))) {
          pos = e + 1;
          return (at = e);
        }
      }
      pos = line.length;
      return (at = -1);
    };
  };
  const star = closers(0x2a);
  const under = closers(0x5f);
  let out = '';
  let last = 0;
  for (let p = 0; p + 2 < line.length; p++) {
    const d = line.charCodeAt(p);
    if ((d !== 0x2a && d !== 0x5f) || line.charCodeAt(p + 1) !== d || isWs(line.charCodeAt(p + 2))) continue;
    const e = (d === 0x2a ? star : under)(p + 3);
    if (e === -1 || e - (p + 2) > 500) continue;
    out += line.slice(last, p) + line.slice(p + 2, e);
    last = e + 2;
    p = e + 1;
  }
  return last === 0 ? line : out + line.slice(last);
}

const EM_AFTER = new Set([...').,;:!?'].map((c) => c.charCodeAt(0)));

/** `*text*` → `text` after a start / space / `(` and before an end / space / `).,;:!?`; the closer is the next `*`. */
function replaceEm(line: string): string {
  let out = '';
  let last = 0;
  let p = line.indexOf('*');
  while (p !== -1) {
    const q = line.indexOf('*', p + 1);
    if (q === -1) break;
    const before = p === 0 ? -1 : line.charCodeAt(p - 1);
    const after = q + 1 < line.length ? line.charCodeAt(q + 1) : -1;
    const len = q - p - 1;
    const ok =
      (before === -1 || isWs(before) || before === 0x28) &&
      len >= 1 &&
      len <= 500 &&
      !isWs(line.charCodeAt(p + 1)) &&
      !isWs(line.charCodeAt(q - 1)) &&
      (after === -1 || isWs(after) || EM_AFTER.has(after));
    if (ok) {
      out += line.slice(last, p) + line.slice(p + 1, q);
      last = q + 1;
      p = line.indexOf('*', q + 1);
    } else p = q;
  }
  return last === 0 ? line : out + line.slice(last);
}

/** `~~text~~` → `text` (1–500 chars, no `~`, not starting or ending with a space), one pass. */
function replaceStrike(line: string): string {
  let out = '';
  let last = 0;
  let p = line.indexOf('~~');
  while (p !== -1) {
    const q = line.indexOf('~', p + 2);
    if (q === -1) break;
    const len = q - p - 2;
    if (line[q + 1] === '~' && len >= 1 && len <= 500 && !isWs(line.charCodeAt(p + 2)) && !isWs(line.charCodeAt(q - 1))) {
      out += line.slice(last, p) + line.slice(p + 2, q);
      last = q + 2;
      p = line.indexOf('~~', q + 2);
    } else p = line.indexOf('~~', p + 1);
  }
  return last === 0 ? line : out + line.slice(last);
}

/**
 * Inline syntax → text, in the same order as before. Each step is one linear pass: the former
 * regexes rescanned up to 500–2,000 chars from every `[` (B1-RA01).
 */
export function inline(line: string): string {
  let s = line;
  // Images (badges, screenshots) carry no prose.
  s = replaceBrackets(s, true, '(', 0, false);
  s = replaceBrackets(s, true, '[', 0, false);
  // Links keep their text.
  s = replaceBrackets(s, false, '(', 0, true);
  s = replaceBrackets(s, false, '[', 1, true);
  s = replaceCode(s);
  s = replaceStrong(s);
  s = replaceEm(s);
  return replaceStrike(s);
}

/** `\s` as JS regexes see it (all of `\p{White_Space}` that JS treats as space, plus U+0085). */
function isWs(c: number): boolean {
  return (
    c === 0x20 ||
    (c >= 0x09 && c <= 0x0d) ||
    c === 0x85 ||
    c === 0xa0 ||
    c === 0x1680 ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000 ||
    c === 0xfeff
  );
}

/** Removes an ATX closing sequence (`\s+#+\s*$`) with one backwards scan (B1-RA01). */
function stripClosingHashes(s: string): string {
  let end = s.length;
  while (end > 0 && isWs(s.charCodeAt(end - 1))) end--;
  let h = end;
  while (h > 0 && s.charCodeAt(h - 1) === 0x23) h--;
  if (h === end || h === 0 || !isWs(s.charCodeAt(h - 1))) return s;
  let start = h;
  while (start > 0 && isWs(s.charCodeAt(start - 1))) start--;
  return s.slice(0, start);
}

/** A table separator row (`| :--- | ---: |`), checked cell by cell instead of one backtracking regex. */
function isTableSeparator(s: string): boolean {
  let t = s.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|')) t = t.slice(0, -1);
  if (t.trim() === '') return false;
  return t.split('|').every((cell) => /^:?-{2,}:?$/.test(cell.trim()));
}

function block(line: string): string | null {
  let s = line.length > MAX_LINE ? line.slice(0, MAX_LINE) : line;
  // Link reference definitions and horizontal rules / setext underlines / table separators.
  if (/^\s{0,3}\[[^\]]{1,200}\]:\s*\S/.test(s)) return null;
  if (/^\s{0,3}([-*_=])(\s*\1){2,}\s*$/.test(s)) return null;
  if (isTableSeparator(s)) return null;
  s = s
    .replace(/^\s{0,3}#{1,6}\s+/, '');
  s = stripClosingHashes(s)
    .replace(/^\s{0,3}(>\s?)+/, '')
    .replace(/^\s*(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/, '- ');
  if (s.includes('|')) {
    s = s
      .replace(/^\s*\|/, '')
      .replace(/\|\s*$/, '')
      .split('|')
      .map((c) => c.trim())
      .filter((c) => c !== '')
      .join(' | ');
  }
  return inline(s);
}

/** Plain text from Markdown, at most `maxChars` characters. */
export function markdownToText(input: string, maxChars = MAX_ITEM_TEXT): string {
  if (input === '') return '';
  const bounded = input.length > MAX_MARKDOWN_INPUT ? input.slice(0, MAX_MARKDOWN_INPUT) : input;
  const lines = dropCodeFences(bounded.replace(/\r\n?/g, '\n').split('\n'));
  // Embedded HTML first (README banners, <details>, <img>); htmlToText keeps line structure.
  const noHtml = htmlToText(lines.join('\n'), MAX_MARKDOWN_INPUT);
  const out: string[] = [];
  for (const line of noHtml.split('\n')) {
    const b = block(line);
    if (b === null) continue;
    const t = b.trim();
    // Lines that were only markup (a row of badges) disappear.
    if (t === '' || t === '-') {
      if (out.length > 0 && out[out.length - 1] !== '') out.push('');
      continue;
    }
    out.push(t);
  }
  return cleanText(out.join('\n'), maxChars);
}
