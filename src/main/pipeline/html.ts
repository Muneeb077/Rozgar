/**
 * HTML -> plain text for untrusted job descriptions (SECURITY §4.4). The output is plain text: no tags
 * survive, and script/style/iframe/... elements are removed together with their contents. Every step
 * is linear in the input size (no backtracking regexes over unbounded input), and input and output are
 * size-capped, so a hostile multi-megabyte description cannot stall the main process.
 */

/** Input beyond this many characters is ignored before parsing. */
export const MAX_HTML_INPUT_CHARS = 1_000_000;
/** Plain-text output cap (the `Job.description` contract allows 200k). */
export const MAX_TEXT_OUTPUT_CHARS = 100_000;

/** Elements whose *contents* are never text. */
const DROP_WITH_CONTENT = [
  'script',
  'style',
  'iframe',
  'noscript',
  'template',
  'object',
  'embed',
  'svg',
  'math',
  'head',
  'title',
  'textarea',
  'select',
  'frameset',
  'frame',
  'noembed',
  'noframes',
  'xmp',
  'applet',
  'canvas',
  'video',
  'audio',
];

const BLOCK_TAGS =
  'p|div|br|hr|h[1-6]|ul|ol|dl|dt|dd|tr|table|thead|tbody|section|article|header|footer|aside|nav|blockquote|pre|figure|figcaption|main|address|details|summary';

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  shy: '',
  zwj: '',
  zwnj: '',
  lrm: '',
  rlm: '',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  sbquo: '‚',
  bdquo: '„',
  laquo: '«',
  raquo: '»',
  lsaquo: '‹',
  rsaquo: '›',
  mdash: '—',
  ndash: '–',
  minus: '−',
  hellip: '…',
  bull: '•',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
  deg: '°',
  euro: '€',
  pound: '£',
  cent: '¢',
  yen: '¥',
  times: '×',
  divide: '÷',
  plusmn: '±',
  sect: '§',
  para: '¶',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  iexcl: '¡',
  iquest: '¿',
  agrave: 'à',
  aacute: 'á',
  acirc: 'â',
  auml: 'ä',
  atilde: 'ã',
  aring: 'å',
  aelig: 'æ',
  ccedil: 'ç',
  egrave: 'è',
  eacute: 'é',
  ecirc: 'ê',
  euml: 'ë',
  igrave: 'ì',
  iacute: 'í',
  icirc: 'î',
  iuml: 'ï',
  ntilde: 'ñ',
  ograve: 'ò',
  oacute: 'ó',
  ocirc: 'ô',
  ouml: 'ö',
  otilde: 'õ',
  oslash: 'ø',
  oelig: 'œ',
  ugrave: 'ù',
  uacute: 'ú',
  ucirc: 'û',
  uuml: 'ü',
  yacute: 'ý',
  yuml: 'ÿ',
  szlig: 'ß',
  Agrave: 'À',
  Aacute: 'Á',
  Acirc: 'Â',
  Auml: 'Ä',
  Ccedil: 'Ç',
  Egrave: 'È',
  Eacute: 'É',
  Ecirc: 'Ê',
  Euml: 'Ë',
  Icirc: 'Î',
  Iuml: 'Ï',
  Ocirc: 'Ô',
  Ouml: 'Ö',
  OElig: 'Œ',
  Ugrave: 'Ù',
  Ucirc: 'Û',
  Uuml: 'Ü',
};

/** Decodes HTML character references. Invalid code points become U+FFFD; unknown names are kept. */
export function decodeEntities(input: string): string {
  return input.replace(/&(#[xX][0-9a-fA-F]{1,8}|#[0-9]{1,8}|[a-zA-Z][a-zA-Z0-9]{1,31});?/g, (match, ref: string) => {
    if (ref.startsWith('#')) {
      const hex = ref[1] === 'x' || ref[1] === 'X';
      const cp = parseInt(ref.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '�';
      return String.fromCodePoint(cp);
    }
    const named = NAMED_ENTITIES[ref] ?? NAMED_ENTITIES[ref.toLowerCase()];
    return named ?? match;
  });
}

/**
 * Removes `<name ...> ... </name>` blocks (case-insensitive) with a linear indexOf scan. An element
 * that is never closed swallows the rest of the input, as a browser would treat it.
 */
function dropElements(html: string, names: readonly string[]): string {
  let out = html;
  // ASCII-only lower-casing keeps indices aligned with `out` (full Unicode lower-casing can change length).
  let lower = asciiLower(out);
  // One scan for the names present, instead of one substring search per name.
  const present = new Set<string>();
  for (const m of lower.matchAll(DROP_OPEN_RE)) present.add(m[1]!);
  for (const name of names) {
    if (!present.has(name)) continue;
    let result = '';
    let pos = 0;
    for (;;) {
      const open = findTagStart(lower, `<${name}`, pos);
      if (open === -1) {
        result += out.slice(pos);
        break;
      }
      result += out.slice(pos, open);
      const close = findTagStart(lower, `</${name}`, open + name.length + 1);
      if (close === -1) break;
      const end = lower.indexOf('>', close);
      pos = end === -1 ? out.length : end + 1;
    }
    out = result;
    lower = asciiLower(out);
  }
  return out;
}

const DROP_OPEN_RE = new RegExp(`<(${DROP_WITH_CONTENT.join('|')})(?=[\\s/>]|$)`, 'g');

function asciiLower(s: string): string {
  return s.replace(/[A-Z]+/g, (c) => c.toLowerCase());
}

/** indexOf for `<tag` that is followed by a tag-name terminator (so `<scripted>` != `<script`). */
function findTagStart(lower: string, needle: string, from: number): number {
  let i = lower.indexOf(needle, from);
  while (i !== -1) {
    const next = lower.charAt(i + needle.length);
    if (next === '' || /[\s/>]/.test(next)) return i;
    i = lower.indexOf(needle, i + 1);
  }
  return -1;
}

/** Removes `<!-- ... -->` comments (unterminated comments swallow the rest). */
function dropComments(html: string): string {
  let result = '';
  let pos = 0;
  for (;;) {
    const open = html.indexOf('<!--', pos);
    if (open === -1) return result + html.slice(pos);
    result += html.slice(pos, open);
    const close = html.indexOf('-->', open + 4);
    if (close === -1) return result;
    pos = close + 3;
  }
}

const BLOCK_RE = new RegExp(`<\\/?(?:${BLOCK_TAGS})\\b[^<>]*>`, 'gi');
const LI_RE = /<li\b[^<>]*>/gi;
const TD_RE = /<\/?(?:td|th)\b[^<>]*>/gi;
const TAG_LIKE_RE = /<(?=[a-zA-Z/!?])/g;

function stripOnce(html: string): string {
  // Removing one element can reassemble another (`<scr<script></script>ipt>`): repeat until stable.
  let s = html;
  for (let i = 0; i < 8; i++) {
    const before = s;
    s = dropElements(dropComments(s), DROP_WITH_CONTENT);
    if (s === before) break;
  }
  s = s.replace(LI_RE, '\n- ').replace(BLOCK_RE, '\n').replace(TD_RE, ' ');
  return stripTags(s);
}

const LT = 0x3c;
const GT = 0x3e;

function isTagNameStart(c: number): boolean {
  return (c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a) || c === 0x2f || c === 0x21 || c === 0x3f;
}

/**
 * Removes every tag (`<` + letter, `/`, `!` or `?`, then no `<`/`>` up to `>`) until none is left, in
 * one linear pass. Equivalent to repeating `s.replace(/<[a-zA-Z/!?][^<>]*>/g, '')` until stable (so
 * split tags such as `<scr<b>ipt>` cannot reassemble), without the quadratic cost of re-scanning
 * (B1-B01): a stack holds the output positions of the `<` still open; a `>` closes the newest one when
 * what follows it (after inner tags were removed) starts a tag name.
 */
export function stripTags(input: string): string {
  if (!input.includes('<') || !input.includes('>')) return input;
  const out = new Uint16Array(input.length);
  let len = 0;
  const opens = new Int32Array(input.length);
  let depth = 0;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    if (c === LT) {
      opens[depth++] = len;
    } else if (c === GT && depth > 0) {
      const at = opens[depth - 1]!;
      if (at + 1 < len && isTagNameStart(out[at + 1]!)) {
        depth -= 1;
        len = at;
        continue;
      }
      // `<>` or `< x>`: this `>` stays text for good, so no earlier `<` can ever close across it.
      depth = 0;
    }
    out[len++] = c;
  }
  let result = '';
  for (let k = 0; k < len; k += 8192) result += String.fromCharCode(...out.subarray(k, Math.min(len, k + 8192)));
  return result;
}

function looksLikeMarkup(s: string): boolean {
  return /<[a-zA-Z/!?]/.test(s);
}

/** Converts untrusted HTML (or entity-escaped HTML, as Greenhouse sends) to readable plain text. */
export function htmlToText(input: string | null | undefined, maxChars = MAX_TEXT_OUTPUT_CHARS): string {
  if (input == null || input === '') return '';
  let s = input.length > MAX_HTML_INPUT_CHARS ? input.slice(0, MAX_HTML_INPUT_CHARS) : input;
  // Greenhouse double-encodes: `&lt;p&gt;`. Decode first when the text is escaped markup.
  for (let i = 0; i < 3 && !looksLikeMarkup(s) && /&lt;[a-zA-Z/!]/.test(s); i++) s = decodeEntities(s);
  s = stripOnce(s);
  s = decodeEntities(s);
  // Decoding can produce new markup (`&lt;script&gt;`); strip again until no markup remains.
  for (let i = 0; i < 4 && (looksLikeMarkup(s) || /&lt;[a-zA-Z/!]/.test(s)); i++) {
    const next = decodeEntities(stripOnce(s));
    if (next === s) break; // Nothing left to strip: the rest is neutralized below.
    s = next;
  }
  // Anything still tag-like is neutralized so no consumer can mistake it for markup.
  s = s.replace(TAG_LIKE_RE, '‹');
  s = normalizeWhitespace(s);
  if (s.length > maxChars) s = s.slice(0, maxChars - 1).trimEnd() + '…';
  return s;
}

/** Collapses runs of spaces, trims lines, keeps at most one blank line, removes control characters. */
export function normalizeWhitespace(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b\ufeff]/g, '')
    // Every \p{White_Space} char except the newline (incl. U+1680, U+2028/2029, U+0085), so later
    // per-line `\s` regexes never see long whitespace runs (B1-RA01).
    .replace(/[ \t\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** One-line plain text (titles, company names, locations). */
export function inlineText(input: string | null | undefined, maxChars = 300): string {
  return htmlToText(input, maxChars * 2)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars)
    .trim();
}
