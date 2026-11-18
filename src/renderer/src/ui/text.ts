/**
 * Text helpers. Untrusted text (job descriptions, company names) is only ever rendered as React text
 * nodes; HTML from a source is reduced to plain paragraphs here and never inserted as markup
 * (SECURITY §4.4).
 */

const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BR', 'DD', 'DIV', 'DL', 'DT', 'FIGCAPTION', 'FIGURE', 'FOOTER',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TR', 'UL',
]);
/** Subtrees whose text is never content. */
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'MATH', 'HEAD', 'TITLE']);

const looksLikeHtml = (s: string) => /<\/?[a-z][\w-]*(\s[^<>]*)?\/?>/i.test(s);
const looksEscapedHtml = (s: string) => /&lt;\/?[a-z][\w-]*(\s|&gt;|\/)/i.test(s);

/** Decodes entities by parsing into an inert document and reading text (no markup survives). */
function decodeEntities(s: string): string {
  const doc = new DOMParser().parseFromString(`<!doctype html><body><textarea>${s.replace(/<\/textarea/gi, '')}</textarea>`, 'text/html');
  return doc.querySelector('textarea')?.value ?? s;
}

/**
 * A job description as plain paragraphs. HTML (also entity-escaped HTML, as Greenhouse sends it) is
 * parsed with `DOMParser` into an inert document (no scripts run, nothing loads) and walked for text
 * only; list items become "• " lines. Returns at most `maxParagraphs` non-empty paragraphs.
 */
export function descriptionParagraphs(raw: string, maxParagraphs = 400): string[] {
  let input = raw;
  if (!looksLikeHtml(input) && looksEscapedHtml(input)) input = decodeEntities(input);
  if (!looksLikeHtml(input)) {
    return finish(input.replace(/\r\n?/g, '\n').split(/\n\s*\n/), maxParagraphs);
  }
  const doc = new DOMParser().parseFromString(input, 'text/html');
  const blocks: string[] = [];
  let current = '';
  const flush = () => {
    if (current.trim() !== '') blocks.push(current);
    current = '';
  };
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      current += node.textContent ?? '';
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = (node as Element).tagName.toUpperCase();
    if (SKIP_TAGS.has(tag)) return;
    const block = BLOCK_TAGS.has(tag);
    if (block) flush();
    if (tag === 'LI') current += '• ';
    for (const child of Array.from(node.childNodes)) walk(child);
    if (block) flush();
  };
  if (doc.body) walk(doc.body);
  flush();
  return finish(blocks, maxParagraphs);
}

function finish(parts: string[], max: number): string[] {
  return parts
    .map((p) => p.replace(/[ \t\f\v\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim())
    .filter((p) => p !== '')
    .slice(0, max);
}

const DATE = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: 'short', day: 'numeric' });
const DATE_TIME = new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** "Nov 17, 2026" (or an em dash for null / unparsable). */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : DATE.format(d);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : DATE_TIME.format(d);
}

/** "3 hours ago", "in 5 minutes", "yesterday". */
export function relativeTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return 'never';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return 'unknown';
  const diff = t - now.getTime();
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  if (abs < MIN) return 'just now';
  if (abs < HOUR) return rtf.format(Math.round(diff / MIN), 'minute');
  if (abs < DAY) return rtf.format(Math.round(diff / HOUR), 'hour');
  return rtf.format(Math.round(diff / DAY), 'day');
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
