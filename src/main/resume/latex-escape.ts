/**
 * LaTeX escaping (SECURITY §4.8). Every value that comes from the content pool, the profile or the
 * model reaches the `.tex` file only through the functions in this file. Their output is plain text
 * for TeX: it can't contain a control sequence that the escaper didn't write itself, so content can't
 * run `\write18`, read files with `\input`, change catcodes or form `^^` sequences.
 *
 * The output is encoding-independent: it uses only printable ASCII and the LaTeX kernel's text
 * commands, so it compiles under the default OT1 encoding of the user's layout.
 */

/** Collects characters the escaper had to drop or replace. */
export type EscapeWarn = (message: string) => void;

/** Characters with a special meaning to TeX, or glyph surprises in OT1, and their safe spelling. */
const ASCII_SPECIALS: Readonly<Record<string, string>> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  $: '\\$',
  '&': '\\&',
  '#': '\\#',
  '%': '\\%',
  // OT1 draws \_ as a rule and ^ ~ as accents, which text extraction reads as a space or a
  // combining mark; the typewriter font has real ASCII glyphs for them.
  _: '{\\ttfamily\\char95}',
  '^': '{\\ttfamily\\char94}',
  '~': '{\\ttfamily\\char126}',
  // OT1 prints these as ¡ ¿ and an em dash.
  '<': '\\textless{}',
  '>': '\\textgreater{}',
  '|': '\\textbar{}',
  // OT1 has no straight double quote.
  '"': "''",
  // `[` after `\item` or `\\` would be read as an optional argument.
  '[': '{[}',
  ']': '{]}',
  // Stops the ?` and !` ligatures (¿ ¡).
  '`': '{`}',
};

/** Typographic and special Unicode characters with an ASCII/kernel spelling. */
const UNICODE_MAP: Readonly<Record<string, string>> = {
  '–': '--',
  '—': '---',
  '‐': '-',
  '‑': '-',
  '‒': '-',
  '−': '-',
  '‘': '`',
  '’': "'",
  '‚': ',',
  '“': '``',
  '”': "''",
  '„': ',,',
  '…': '\\ldots{}',
  '•': '\\textbullet{}',
  '·': '\\textperiodcentered{}',
  '©': '\\textcopyright{}',
  '®': '\\textregistered{}',
  '™': '\\texttrademark{}',
  '§': '\\S{}',
  '¶': '\\P{}',
  '£': '\\pounds{}',
  '€': 'EUR',
  '×': 'x',
  '°': '\\textdegree{}',
  '¿': '?`',
  '¡': '!`',
  'ß': '\\ss{}',
  'æ': '\\ae{}',
  'Æ': '\\AE{}',
  'œ': '\\oe{}',
  'Œ': '\\OE{}',
  'ø': '\\o{}',
  'Ø': '\\O{}',
  'ł': '\\l{}',
  'Ł': '\\L{}',
  'ı': '\\i{}',
  '«': '<<',
  '»': '>>',
};

/** Combining marks → LaTeX accent command (applied to the preceding base letter). */
const ACCENTS: Readonly<Record<string, string>> = {
  '̀': '`',
  '́': "'",
  '̂': '^',
  '̃': '~',
  '̄': '=',
  '̆': 'u',
  '̇': '.',
  '̈': '"',
  '̊': 'r',
  '̋': 'H',
  '̌': 'v',
  '̧': 'c',
  '̨': 'k',
};

/** Characters removed outright: controls, bidi overrides, zero-width and private-use characters. */
function isInvisible(cp: number): boolean {
  return (
    cp < 0x20 ||
    (cp >= 0x7f && cp <= 0x9f) ||
    cp === 0xad ||
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2060 && cp <= 0x206f) ||
    cp === 0xfeff ||
    (cp >= 0xd800 && cp <= 0xdfff) ||
    (cp >= 0xe000 && cp <= 0xf8ff) ||
    (cp >= 0xf0000 && cp <= 0x10ffff) ||
    (cp >= 0xfff0 && cp <= 0xffff)
  );
}

function isSpace(cp: number): boolean {
  return (
    cp === 0x20 ||
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0d ||
    cp === 0xa0 ||
    (cp >= 0x2000 && cp <= 0x200a) ||
    cp === 0x2028 ||
    cp === 0x2029 ||
    cp === 0x202f ||
    cp === 0x205f ||
    cp === 0x3000
  );
}

/** One base letter plus its combining marks, as nested accent commands (`é` → `\'{e}`). */
function accented(base: string, marks: string[], warn: EscapeWarn | undefined): string {
  let out = base === 'i' ? '\\i{}' : base === 'j' ? '\\j{}' : base;
  for (const mark of marks) {
    const cmd = ACCENTS[mark];
    if (cmd === undefined) {
      warn?.(`dropped an unsupported accent (U+${mark.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')})`);
      continue;
    }
    out = `\\${cmd}{${out}}`;
  }
  return out;
}

/**
 * Escapes plain text for LaTeX. Whitespace (including newlines) becomes single spaces; controls,
 * bidi overrides and private-use characters are removed; characters LaTeX can't typeset portably are
 * replaced with `?` and reported through `warn`.
 */
export function escapeLatex(text: string, warn?: EscapeWarn): string {
  const chars = Array.from(text.normalize('NFC'));
  let out = '';
  let lastWasSpace = false;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    const cp = ch.codePointAt(0)!;
    if (isSpace(cp)) {
      if (!lastWasSpace) out += ' ';
      lastWasSpace = true;
      continue;
    }
    if (isInvisible(cp)) {
      if (cp >= 0xe000) warn?.(`removed a private-use or invalid character (U+${cp.toString(16).toUpperCase()})`);
      continue;
    }
    lastWasSpace = false;
    if (cp < 0x80) {
      if (ch === '-') {
        // `--` and `---` are ligatures; keep literal hyphens literal.
        out += chars[i + 1] === '-' ? '-{}' : '-';
      } else if (ch === "'" && chars[i + 1] === "'") {
        out += "'{}";
      } else if (ch === ',' && chars[i + 1] === ',') {
        out += ',{}';
      } else {
        out += ASCII_SPECIALS[ch] ?? ch;
      }
      continue;
    }
    const mapped = UNICODE_MAP[ch];
    if (mapped !== undefined) {
      out += mapped;
      continue;
    }
    // Accented Latin letters: decompose to a base ASCII letter + marks.
    const decomposed = Array.from(ch.normalize('NFD'));
    const base = decomposed[0]!;
    if (decomposed.length > 1 && /^[A-Za-z]$/.test(base)) {
      out += accented(base, decomposed.slice(1), warn);
      continue;
    }
    warn?.(`replaced an unsupported character "${ch}" (U+${cp.toString(16).toUpperCase().padStart(4, '0')}) with "?"`);
    out += '?';
  }
  return out;
}

/**
 * Renders the content pool's inline markup: `**bold**` becomes `\textbf{...}`; everything else is
 * escaped text. An unpaired `**` is kept as literal asterisks. This is the only markup content may use.
 */
export function renderInline(text: string, warn?: EscapeWarn): string {
  const parts = text.split('**');
  // An even number of parts means one `**` is unpaired: glue the last two back together.
  if (parts.length % 2 === 0) {
    const tail = parts.pop()!;
    parts[parts.length - 1] += `**${tail}`;
  }
  return parts
    .map((part, i) => {
      const escaped = escapeLatex(part, warn);
      if (i % 2 === 0 || escaped.trim() === '') return escaped;
      return `\\textbf{${escaped}}`;
    })
    .join('');
}

/** Removes the `**` bold markers, giving the plain text an ATS reader would see. */
export function stripMarkup(text: string): string {
  return text.replaceAll('**', '');
}

const URL_SAFE = /^[A-Za-z0-9\-._/:@?=+,;!*'()]$/;

/**
 * A URL for `\href{...}`, or null if it is not an `https:`, `http:` or `mailto:` URL. Characters
 * outside a conservative set are percent-encoded, then `%` and `#` are escaped for TeX. The result
 * contains no backslash other than `\%` and `\#`, and no braces.
 */
export function latexUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (!['https:', 'http:', 'mailto:'].includes(url.protocol)) return null;
  if (url.username !== '' || url.password !== '') return null;
  const href = url.href;
  let out = '';
  const bytes = new TextEncoder();
  for (let i = 0; i < href.length; i++) {
    const ch = href[i]!;
    if (ch === '%' && /^[0-9A-Fa-f]{2}$/.test(href.slice(i + 1, i + 3))) {
      out += `\\%${href.slice(i + 1, i + 3).toUpperCase()}`;
      i += 2;
    } else if (ch === '#') {
      out += '\\#';
    } else if (URL_SAFE.test(ch)) {
      out += ch;
    } else {
      for (const b of bytes.encode(ch)) out += `\\%${b.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}
