/**
 * M5-3: careers-page HTML -> the lines the watcher compares. No DOM, no JavaScript, no parser
 * dependency: one linear scan over the tags (SECURITY §4.4), so hostile pages (100k nested tags,
 * unclosed elements, megabytes of attributes) cost time proportional to their size only.
 *
 * 1. Board hint: every `href` / `src` (iframes and scripts included, before they are removed) goes
 *    through `detectBoard`; the first API board found is the page's suggestion.
 * 2. Dropped with their contents: `script`, `style`, `noscript`, `svg`, `template`, `iframe`, `nav`,
 *    `header`, `footer` (and a few other non-text elements), plus any element whose class or id
 *    contains `cookie`, `consent` or `banner` (never `html`, `body` or `main`).
 * 3. Visible text, plus every link text as a line of its own, split into lines at block elements.
 *    Whitespace collapsed, entities decoded, NFKC. Relative-date fragments ("3 days ago", "Posted
 *    today") are removed first, so a re-dated posting is not a new line.
 * 4. Lines of 3..200 chars, not only dates or numbers, deduplicated, at most 3,000.
 */
import { isPolledAtsType, type PolledAtsType } from '../../shared/contracts';
import { BoardRefSchema, BoardSlugSchema } from '../../shared/contracts/company';
import { decodeEntities } from '../pipeline/html';
import { detectBoard } from '../sources/board-slug';

/** Input beyond this many characters is ignored (the fetch cap is 2 MB). */
export const MAX_EXTRACT_INPUT_CHARS = 2 * 1024 * 1024;
export const MAX_PAGE_LINES = 3000;
export const MIN_LINE_CHARS = 3;
export const MAX_LINE_CHARS = 200;
/** `href` / `src` values inspected for a board hint at most. */
const MAX_HINT_ATTRIBUTES = 5000;
const MAX_ATTRIBUTE_CHARS = 4096;

/** An API board a page embeds or redirects to. */
export interface BoardSuggestion {
  atsType: PolledAtsType;
  slug: string;
  ref: string | null;
}

export interface ExtractedPage {
  lines: string[];
  suggestion: BoardSuggestion | null;
}

/** Elements dropped up to their closing tag without looking inside (raw text or never visible). */
const DROP_RAW = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'iframe',
  'svg',
  'math',
  'textarea',
  'title',
  'head',
  'object',
  'canvas',
  'video',
  'audio',
  'xmp',
  'noembed',
  'noframes',
  'select',
]);
/** Elements dropped with their contents, nesting counted. */
const DROP_NESTED = new Set(['nav', 'header', 'footer']);
/** Never dropped for their class or id (a `cookie-banner-shown` body class must not drop the page). */
const NEVER_CLASS_DROPPED = new Set(['html', 'body', 'main']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const BLOCK = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'br',
  'button',
  'dd',
  'details',
  'dialog',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'legend',
  'li',
  'main',
  'ol',
  'option',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'tbody',
  'tfoot',
  'thead',
  'tr',
  'ul',
  'body',
]);
const CELL = new Set(['td', 'th']);

/** `<name` or `</name` at the scan position; the attributes are read by {@link tagEnd}. */
const TAG_NAME_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)/y;
/**
 * B5-B04: HTML elements whose content is raw text whatever their start tag looks like. A trailing `/`
 * (`<script/>`) does not close them (only foreign elements such as `svg` / `math` self-close).
 */
const NEVER_SELF_CLOSING_RAW = new Set(['script', 'style', 'iframe', 'noscript', 'template', 'textarea', 'title', 'xmp', 'noembed', 'noframes']);

/**
 * B5-B04: the index of the `>` that ends a tag whose attributes start at `from`, or -1 at the end of
 * input. Quoted attribute values (`data-x="<"`, `srcdoc="<p>…</p>"`, `onclick="a>b"`) may hold `<` and
 * `>`, as in a browser. Linear: every character is looked at once, and the caller resumes after it.
 */
function tagEnd(html: string, from: number): number {
  const n = html.length;
  let k = from;
  while (k < n) {
    const c = html.charCodeAt(k);
    if (c === 0x3e /* > */) return k;
    if (c === 0x3d /* = */) {
      k++;
      while (k < n && /\s/.test(html.charAt(k))) k++;
      const q = html.charCodeAt(k);
      if (q === 0x22 /* " */ || q === 0x27 /* ' */) {
        const close = html.indexOf(q === 0x22 ? '"' : "'", k + 1);
        if (close === -1) return -1;
        k = close + 1;
      }
      continue;
    }
    k++;
  }
  return -1;
}
const CLASS_ID_RE = /(?:^|[\s"'/])(?:class|id)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
const CLASS_ID_DROP_RE = /cookie|consent|banner/i;
const HINT_ATTR_RE = /(?:^|[\s"'/])(?:href|src)\s*=\s*(?:"([^"]{0,4096})"|'([^']{0,4096})'|([^\s"'<>`]{1,4096}))/gi;

function asciiLower(s: string): string {
  return s.replace(/[A-Z]+/g, (c) => c.toLowerCase());
}

/** `detectBoard` output as a suggestion, when it names an API board with a valid identity. */
export function toSuggestion(detected: unknown): BoardSuggestion | null {
  if (typeof detected !== 'object' || detected === null) return null;
  const d = detected as Record<string, unknown>;
  const atsType = d['atsType'];
  const rawSlug = d['slug'] ?? d['boardSlug'];
  if (typeof atsType !== 'string' || !isPolledAtsType(atsType) || typeof rawSlug !== 'string') return null;
  const slug = BoardSlugSchema.safeParse(rawSlug);
  if (!slug.success) return null;
  // M5-1 widens `detectBoard` to the new ATS types; the original-case id rides along when present.
  const rawRef = d['boardRef'] ?? d['ref'] ?? null;
  const ref = rawRef === null || rawRef === undefined ? null : BoardRefSchema.safeParse(rawRef).success ? (rawRef as string) : undefined;
  if (ref === undefined) return null;
  return { atsType, slug: slug.data, ref };
}

/** The first API board found in a URL (absolute, or relative to `base`). */
export function boardFromUrl(raw: string, base?: string): BoardSuggestion | null {
  let url: URL;
  try {
    url = base ? new URL(raw, base) : new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  try {
    return toSuggestion(detectBoard(url.href));
  } catch {
    return null;
  }
}

/** The first API board linked or embedded anywhere in the page (`href` / `src` of any element). */
export function findBoardHint(html: string, baseUrl: string): BoardSuggestion | null {
  let checked = 0;
  for (const m of html.matchAll(HINT_ATTR_RE)) {
    if (++checked > MAX_HINT_ATTRIBUTES) break;
    const raw = decodeEntities(m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (raw === '' || raw.length > MAX_ATTRIBUTE_CHARS) continue;
    // Only absolute links (and protocol-relative ones) can name a board host.
    if (!/^(?:https?:)?\/\//i.test(raw)) continue;
    const s = boardFromUrl(raw, baseUrl);
    if (s) return s;
  }
  return null;
}

function classOrIdMatches(attrs: string): boolean {
  if (attrs.length === 0) return false;
  for (const m of attrs.matchAll(CLASS_ID_RE)) {
    if (CLASS_ID_DROP_RE.test(m[1] ?? m[2] ?? m[3] ?? '')) return true;
  }
  return false;
}

/** Visible text with `\n` at block boundaries, and every link text separately. One linear pass. */
export function visibleText(html: string): { text: string; links: string[] } {
  const n = html.length;
  const lower = asciiLower(html);
  const out: string[] = [];
  const links: string[] = [];
  let anchor: string[] | null = null;
  let skipName: string | null = null;
  let skipDepth = 0;
  let i = 0;

  const emit = (s: string) => {
    if (skipName !== null || s === '') return;
    out.push(s);
    if (anchor) anchor.push(s);
  };
  const closeAnchor = () => {
    if (anchor) links.push(anchor.join(''));
    anchor = null;
  };

  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      emit(html.slice(i));
      break;
    }
    if (lt > i) emit(html.slice(i, lt));
    if (lower.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    TAG_NAME_RE.lastIndex = lt;
    const m = TAG_NAME_RE.exec(html);
    if (!m) {
      if (html.charCodeAt(lt + 1) === 0x21 /* ! */ || html.charCodeAt(lt + 1) === 0x3f /* ? */) {
        const end = html.indexOf('>', lt);
        i = end === -1 ? n : end + 1;
      } else {
        emit('<');
        i = lt + 1;
      }
      continue;
    }
    const gt = tagEnd(html, lt + m[0].length);
    if (gt === -1) break; // a tag cut off by the end of input (a browser drops it too)
    i = gt + 1;
    const closing = m[1] === '/';
    const name = asciiLower(m[2]!);
    const attrs = html.slice(lt + m[0].length, gt);
    const selfClosing = (attrs.endsWith('/') && !NEVER_SELF_CLOSING_RAW.has(name)) || VOID.has(name);

    if (skipName !== null) {
      if (name === skipName) {
        if (closing) {
          if (--skipDepth === 0) skipName = null;
        } else if (!selfClosing) {
          skipDepth++;
        }
      }
      continue;
    }
    if (!closing) {
      if (DROP_RAW.has(name)) {
        if (selfClosing) continue;
        // Raw text: the element ends at the first `</name`, whatever is inside.
        let close = lower.indexOf(`</${name}`, i);
        while (close !== -1 && /[a-z0-9:-]/.test(lower.charAt(close + name.length + 2))) close = lower.indexOf(`</${name}`, close + 1);
        if (close === -1) {
          i = n;
        } else {
          const end = html.indexOf('>', close);
          i = end === -1 ? n : end + 1;
        }
        continue;
      }
      if (DROP_NESTED.has(name) || (!NEVER_CLASS_DROPPED.has(name) && classOrIdMatches(attrs))) {
        if (!selfClosing) {
          skipName = name;
          skipDepth = 1;
        }
        continue;
      }
      if (name === 'a') {
        closeAnchor();
        anchor = [];
      }
      if (BLOCK.has(name)) emit('\n');
      else if (CELL.has(name)) emit(' ');
    } else {
      if (name === 'a') closeAnchor();
      if (BLOCK.has(name)) emit('\n');
      else if (CELL.has(name)) emit(' ');
    }
  }
  closeAnchor();
  return { text: out.join(''), links };
}

// -- line cleaning ----------------------------------------------------------------------------

const RELATIVE_DATE_RES: readonly RegExp[] = [
  /(?:\b(?:posted|updated|published|added|listed)\s*:?\s*)?\b(?:\d{1,4}\+?|an?|one|a few|few|several)\s+(?:second|sec|minute|min|hour|hr|day|week|wk|month|mo|year|yr)s?\s+ago\b/giu,
  /\b(?:posted|updated|published|added|listed)\s*:?\s*(?:today|yesterday|just now|this week|recently)\b/giu,
  /\bjust now\b/giu,
  /\bil y a\s+(?:\d{1,4}|un|une)\s+(?:secondes?|minutes?|heures?|jours?|semaines?|mois|ans?)\b/giu,
  // "Posted on Dec 3, 2026", "Updated: 2026-12-03": the date after the verb goes too.
  /\b(?:posted|updated|published|added|listed)\s*(?:on)?\s*:?\s*(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}|[a-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}|\d{1,2}\s+[a-z]{3,9}\.?,?\s+\d{4})\b/giu,
];

const DATE_ONLY_WORDS =
  /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|today|yesterday|posted|updated|on|at|am|pm|st|nd|rd|th|ago|days?|weeks?|months?|years?|hours?)\b/giu;

/** True for lines that are only dates, times, numbers or punctuation ("Dec 3, 2026", "12", "3 days"). */
export function isDateOrNumberOnly(line: string): boolean {
  return line.replace(DATE_ONLY_WORDS, '').replace(/[\p{N}\p{P}\p{S}\s]/gu, '') === '';
}

/** Removes relative-date fragments ("3 days ago", "Posted today"). */
export function stripRelativeDates(line: string): string {
  let s = line;
  for (const re of RELATIVE_DATE_RES) s = s.replace(re, ' ');
  return s;
}

/** Bidi embedding / override / isolate / mark characters (B5-B05). */
const BIDI_CONTROLS_RE = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

function stripInvisible(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200d\u2060\ufeff]/g, ' ').replace(BIDI_CONTROLS_RE, '');
}

/** One cleaned line, or null when it is not kept. */
export function cleanLine(raw: string): string | null {
  // Controls and zero-width characters become spaces; bidi controls (B5-B05: embeddings / overrides
  // U+202A–U+202E, isolates U+2066–U+2069, LRM / RLM, ALM) are removed, so a line shows as it reads.
  // Done again after entity decoding: `&#x202E;` / `&rlm;` must not bring them back.
  let s = stripInvisible(raw);
  // Long runs are paragraphs, not job lines; cut early so the regexes below see bounded input.
  if (s.length > MAX_LINE_CHARS * 8) return null;
  s = stripInvisible(decodeEntities(s)).normalize('NFKC').replace(/\s+/gu, ' ').trim();
  if (s.length > MAX_LINE_CHARS * 4) return null;
  s = stripRelativeDates(s)
    .replace(/\s+/gu, ' ')
    .replace(/^[\s|·•*–—:-]+|[\s|·•*–—:-]+$/gu, '')
    .trim();
  if (s.length < MIN_LINE_CHARS || s.length > MAX_LINE_CHARS) return null;
  if (isDateOrNumberOnly(s)) return null;
  return s;
}

/** The page's lines: cleaned, deduplicated (first occurrence wins), at most {@link MAX_PAGE_LINES}. */
export function toLines(text: string, links: readonly string[]): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  const add = (raw: string) => {
    if (lines.length >= MAX_PAGE_LINES) return;
    const line = cleanLine(raw);
    if (line === null || seen.has(line)) return;
    seen.add(line);
    lines.push(line);
  };
  for (const raw of text.split('\n')) add(raw);
  for (const raw of links) add(raw);
  return lines;
}

/** Lines and board hint of a careers page. `pageUrl` resolves relative links. */
export function extractPage(html: string, pageUrl: string): ExtractedPage {
  const input = html.length > MAX_EXTRACT_INPUT_CHARS ? html.slice(0, MAX_EXTRACT_INPUT_CHARS) : html;
  const suggestion = findBoardHint(input, pageUrl);
  const { text, links } = visibleText(input);
  return { lines: toLines(text, links), suggestion };
}

/** Words that show a page is about jobs (the JavaScript-shell test). */
const JOB_WORDS_RE = /\b(?:jobs?|careers?|positions?|openings?|opportunit(?:y|ies)|vacanc(?:y|ies)|hiring|emplois?|carrières?|postes?)\b/iu;
export const MIN_SHELL_LINES = 15;

/** A page that renders its jobs with JavaScript: too few lines, or none about jobs. */
export function looksLikeJavaScriptShell(lines: readonly string[]): boolean {
  return lines.length < MIN_SHELL_LINES || !lines.some((l) => JOB_WORDS_RE.test(l));
}
