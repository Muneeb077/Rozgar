/**
 * Small TeX reading helpers for the importer: comment stripping, balanced-group reading and a
 * decoder from TeX inline text to the content pool's plain text with `**bold**` markup.
 *
 * The decoder only *reads* the user's own file. Nothing it returns is ever put back into TeX
 * unescaped: the renderer escapes every value again (latex-escape.ts).
 */

export type DecodeWarn = (message: string) => void;

/** Index of the `%` that starts a comment on this line, or -1. */
export function commentStart(line: string): number {
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '%') return i;
  }
  return -1;
}

/** The line without its comment text (the `%` itself is kept, so the line end stays eaten). */
export function stripComment(line: string): string {
  const at = commentStart(line);
  return at < 0 ? line : line.slice(0, at + 1);
}

export interface Group {
  /** Text between the delimiters. */
  content: string;
  /** Index just after the closing delimiter. */
  end: number;
}

/** Reads a balanced `{...}` (or `[...]`) group starting at `start`, or null if unbalanced. */
export function readGroup(s: string, start: number, open = '{', close = '}'): Group | null {
  if (s[start] !== open) return null;
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return { content: s.slice(start + 1, i), end: i + 1 };
    }
  }
  return null;
}

export function skipSpaces(s: string, i: number): number {
  while (i < s.length && /\s/.test(s[i]!)) i++;
  return i;
}

/** Net nesting change of a (comment-stripped) line: braces, `\begin`/`\end`, `\begingroup`/`\endgroup`. */
export function depthDelta(line: string): number {
  let d = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\') {
      const m = /^\\([A-Za-z]+)/.exec(line.slice(i));
      if (m) {
        const name = m[1];
        if (name === 'begingroup' || name === 'begin') d++;
        else if (name === 'endgroup' || name === 'end') d--;
        i += m[0].length - 1;
      } else {
        i++;
      }
      continue;
    }
    if (ch === '{') d++;
    else if (ch === '}') d--;
  }
  return d;
}

const ESCAPED_CHARS: Readonly<Record<string, string>> = {
  '&': '&',
  '%': '%',
  $: '$',
  '#': '#',
  _: '_',
  '{': '{',
  '}': '}',
  ' ': ' ',
  ',': ' ',
  ';': ' ',
  ':': ' ',
  '!': '',
  '@': '',
  '/': '',
  '-': '',
  '\\': ' ',
};

const ACCENT_MARKS: Readonly<Record<string, string>> = {
  '`': '̀',
  "'": '́',
  '^': '̂',
  '~': '̃',
  '=': '̄',
  '.': '̇',
  '"': '̈',
  u: '̆',
  r: '̊',
  H: '̋',
  v: '̌',
  c: '̧',
  k: '̨',
};

/** Commands that print a fixed string. */
const SYMBOLS: Readonly<Record<string, string>> = {
  ldots: '…',
  dots: '…',
  textellipsis: '…',
  textbar: '|',
  textbackslash: '\\',
  textasciitilde: '~',
  textasciicircum: '^',
  textless: '<',
  textgreater: '>',
  textbullet: '•',
  textperiodcentered: '·',
  textendash: '–',
  textemdash: '—',
  textquoteright: '’',
  textquoteleft: '‘',
  textquotedblleft: '“',
  textquotedblright: '”',
  textdegree: '°',
  textcopyright: '©',
  textregistered: '®',
  texttrademark: '™',
  pounds: '£',
  euro: '€',
  texteuro: '€',
  S: '§',
  P: '¶',
  LaTeX: 'LaTeX',
  TeX: 'TeX',
  ss: 'ß',
  ae: 'æ',
  AE: 'Æ',
  oe: 'œ',
  OE: 'Œ',
  o: 'ø',
  O: 'Ø',
  l: 'ł',
  L: 'Ł',
  i: 'ı',
  j: 'ȷ',
  slash: '/',
  newline: ' ',
  linebreak: ' ',
  par: ' ',
  quad: ' ',
  qquad: ' ',
  enspace: ' ',
  thinspace: ' ',
  hfill: ' ',
  hfil: ' ',
  break: ' ',
  space: ' ',
  nobreakspace: ' ',
  textvisiblespace: ' ',
};

/** Commands that wrap text without changing it (formatting the pool doesn't keep is reported). */
const PASSTHROUGH = new Set([
  'mbox',
  'hbox',
  'text',
  'textrm',
  'textsf',
  'textmd',
  'textup',
  'textnormal',
  'textsc',
  'textls',
  'nohyphens',
  'NoHyphen',
  'hyphenation',
  'small',
  'centering',
]);
const DROPPED_FORMATTING = new Set(['textit', 'emph', 'textsl', 'underline', 'uline', 'texttt']);
/** Declarations that change font/size/spacing and print nothing. */
const DECLARATIONS = new Set([
  'bf',
  'bfseries',
  'it',
  'itshape',
  'em',
  'sl',
  'slshape',
  'sc',
  'scshape',
  'rm',
  'rmfamily',
  'sf',
  'sffamily',
  'tt',
  'ttfamily',
  'normalfont',
  'mdseries',
  'upshape',
  'tiny',
  'scriptsize',
  'footnotesize',
  'small',
  'normalsize',
  'large',
  'Large',
  'LARGE',
  'huge',
  'Huge',
  'noindent',
  'centering',
  'raggedright',
  'raggedleft',
  'strut',
  'relax',
  'protect',
  'smallskip',
  'medskip',
  'bigskip',
  'hline',
  'unskip',
  'ignorespaces',
  'leavevmode',
]);
/** Commands whose arguments are layout, not text: dropped with their arguments. */
const LAYOUT_WITH_ARGS: Readonly<Record<string, number>> = {
  vspace: 1,
  hspace: 1,
  setstretch: 1,
  setlength: 2,
  addtolength: 2,
  rule: 2,
  raisebox: 1,
  color: 1,
  includegraphics: 1,
  label: 1,
  phantom: 1,
  hphantom: 1,
  vphantom: 1,
};

const MATH: Readonly<Record<string, string>> = {
  sim: '~',
  times: '×',
  cdot: '·',
  bullet: '•',
  pm: '±',
  approx: '≈',
  le: '≤',
  leq: '≤',
  ge: '≥',
  geq: '≥',
  rightarrow: '→',
  to: '→',
  leftarrow: '←',
  mid: '|',
  vert: '|',
  ast: '*',
  star: '*',
  degree: '°',
  circ: '°',
  '%': '%',
  '$': '$',
  '#': '#',
  '&': '&',
  _: '_',
  ',': ' ',
  ';': ' ',
  ' ': ' ',
};

function decodeMath(inner: string, warn: DecodeWarn): string {
  let out = '';
  let unknown = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (ch === '\\') {
      const m = /^\\([A-Za-z]+|.)/.exec(inner.slice(i));
      if (!m) continue;
      const mapped = MATH[m[1]!];
      if (mapped !== undefined) out += mapped;
      else if (m[1] !== 'mathrm' && m[1] !== 'text' && m[1] !== 'mathbf') unknown = true;
      i += m[0].length - 1;
      continue;
    }
    if (ch === '{' || ch === '}') continue;
    if (ch === '^' || ch === '_') {
      unknown = true;
      continue;
    }
    out += ch;
  }
  if (unknown) warn(`math "$${inner}$" was simplified to "${out.trim()}"`);
  return out.replace(/\s+/g, ' ').trim();
}

/** Result of decoding: markup text plus any link target found (first `\href`/`\url`). */
export interface Decoded {
  text: string;
  url: string | null;
}

interface DecodeState {
  warn: DecodeWarn;
  url: string | null;
}

function skipArgs(s: string, i: number, count: number): number {
  let j = i;
  for (let n = 0; n < count; n++) {
    j = skipSpaces(s, j);
    if (s[j] === '*') j++;
    if (s[j] === '[') {
      const opt = readGroup(s, j, '[', ']');
      if (opt) j = skipSpaces(s, opt.end);
    }
    const g = readGroup(s, j);
    if (!g) break;
    j = g.end;
  }
  return j;
}

function decodeInner(s: string, st: DecodeState): string {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === '\\') {
      const word = /^\\([A-Za-z@]+)\*?/.exec(s.slice(i));
      if (!word) {
        const sym = s[i + 1] ?? '';
        if (sym in ACCENT_MARKS) {
          const r = readAccentTarget(s, i + 2, st);
          out += (r.base + ACCENT_MARKS[sym]!).normalize('NFC');
          i = r.end;
          continue;
        }
        if (sym === '\\') {
          // Line break `\\` or `\\[len]`.
          let j = i + 2;
          if (s[j] === '*') j++;
          const k = skipSpaces(s, j);
          const opt = s[k] === '[' ? readGroup(s, k, '[', ']') : null;
          out += ' ';
          i = opt ? opt.end : j;
          continue;
        }
        out += ESCAPED_CHARS[sym] ?? sym;
        i += 2;
        continue;
      }
      const name = word[1]!;
      let j = i + word[0].length;
      if (name.length === 1 && name in ACCENT_MARKS) {
        const r = readAccentTarget(s, j, st);
        out += (r.base + ACCENT_MARKS[name]!).normalize('NFC');
        i = r.end;
        continue;
      }
      if (name === 'textbf') {
        const g = readGroup(s, skipSpaces(s, j));
        if (g) {
          out += bold(decodeInner(g.content, st));
          i = g.end;
          continue;
        }
      }
      if (name === 'href') {
        const k = skipSpaces(s, j);
        const target = readGroup(s, k);
        const label = target ? readGroup(s, skipSpaces(s, target.end)) : null;
        if (target && label) {
          st.url ??= target.content.replace(/\\([%#&_~])/g, '$1').trim();
          out += decodeInner(label.content, st);
          i = label.end;
          continue;
        }
      }
      if (name === 'url') {
        const g = readGroup(s, skipSpaces(s, j));
        if (g) {
          st.url ??= g.content.trim();
          out += g.content.trim();
          i = g.end;
          continue;
        }
      }
      if (name in SYMBOLS) {
        out += SYMBOLS[name];
        // A control word eats the spaces after it; `{}` terminator is skipped too.
        if (s.startsWith('{}', j)) j += 2;
        i = j;
        continue;
      }
      if (name in LAYOUT_WITH_ARGS) {
        i = skipArgs(s, j, LAYOUT_WITH_ARGS[name]!);
        continue;
      }
      if (DECLARATIONS.has(name)) {
        i = j;
        continue;
      }
      if (PASSTHROUGH.has(name) || DROPPED_FORMATTING.has(name)) {
        if (DROPPED_FORMATTING.has(name)) st.warn(`formatting \\${name} is not kept (text imported)`);
        const g = readGroup(s, skipSpaces(s, j));
        if (g) {
          out += decodeInner(g.content, st);
          i = g.end;
        } else {
          i = j;
        }
        continue;
      }
      // Unknown command: keep the text of its argument(s), drop the command.
      const g = readGroup(s, j);
      st.warn(
        g
          ? `unknown command \\${name} was removed (its text was kept)`
          : `unknown command \\${name} was removed`,
      );
      if (g) {
        out += decodeInner(g.content, st);
        i = g.end;
      } else {
        i = j;
      }
      continue;
    }
    if (ch === '{') {
      const g = readGroup(s, i);
      if (!g) {
        i++;
        continue;
      }
      // `{\bf ...}` / `{\bfseries ...}` is bold.
      const inner = g.content;
      const decoded = decodeInner(inner, st);
      out += /^\s*\\(bf|bfseries)\b/.test(inner) ? bold(decoded) : decoded;
      i = g.end;
      continue;
    }
    if (ch === '}') {
      i++;
      continue;
    }
    if (ch === '$') {
      const end = s.indexOf('$', i + 1);
      if (end < 0) {
        i++;
        continue;
      }
      out += decodeMath(s.slice(i + 1, end), st.warn);
      i = end + 1;
      continue;
    }
    if (ch === '~') {
      out += ' ';
      i++;
      continue;
    }
    if (ch === '&') {
      out += ' ';
      i++;
      continue;
    }
    if (ch === '-') {
      if (s.startsWith('---', i)) {
        out += '—';
        i += 3;
      } else if (s.startsWith('--', i)) {
        out += '–';
        i += 2;
      } else {
        out += '-';
        i++;
      }
      continue;
    }
    if (s.startsWith('``', i)) {
      out += '“';
      i += 2;
      continue;
    }
    if (s.startsWith("''", i)) {
      out += '”';
      i += 2;
      continue;
    }
    if (ch === '`') {
      out += '‘';
      i++;
      continue;
    }
    if (ch === '%') {
      // Comment remnants (stripComment keeps the `%`).
      const nl = s.indexOf('\n', i);
      i = nl < 0 ? s.length : nl + 1;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function readAccentTarget(s: string, j: number, st: DecodeState): { base: string; end: number } {
  const k = skipSpaces(s, j);
  if (s[k] === '{') {
    const g = readGroup(s, k);
    if (g) return { base: decodeInner(g.content, st).replace('ı', 'i').replace('ȷ', 'j'), end: g.end };
  }
  if (s[k] === '\\') {
    const m = /^\\([ij])\b/.exec(s.slice(k));
    if (m) return { base: m[1]!, end: k + m[0].length };
  }
  return { base: s[k] ?? '', end: k + 1 };
}

function bold(inner: string): string {
  const t = inner.replaceAll('**', '');
  if (t.trim() === '') return t;
  // Keep surrounding spaces outside the markers so `** x**` never appears.
  const lead = /^\s*/.exec(t)![0];
  const trail = /\s*$/.exec(t)![0];
  return `${lead}**${t.trim()}**${trail}`;
}

/** Decodes TeX inline text to the pool's markup (plain text + `**bold**`), collapsing whitespace. */
export function decodeTex(s: string, warn: DecodeWarn = () => {}): Decoded {
  const st: DecodeState = { warn, url: null };
  const text = decodeInner(s, st)
    .replace(/\s+/g, ' ')
    .replace(/\*\*\s*\*\*/g, ' ')
    .trim();
  return { text, url: st.url };
}

/** Decodes to plain text without markup (for headings, titles, dates and labels). */
export function decodePlain(s: string, warn: DecodeWarn = () => {}): string {
  return decodeTex(s, warn).text.replaceAll('**', '').replace(/\s+/g, ' ').trim();
}
