/**
 * Portfolio ingestor (SYSTEM_DESIGN §2 "Ingestion"). Fetches the user's portfolio URL through the M1-1
 * `HttpClient` and turns project-like sections (a heading followed by prose, plus its links) into
 * `project` candidates with source `portfolio`.
 *
 * - The caller adds the portfolio host to the client (`http.withAllowedHosts([host])`); a redirect to
 *   any host that is not allowed fails inside the client (`BLOCKED_HOST`) and is reported.
 * - Same-origin pages only, under the start URL's path; at most `maxPages` pages / `maxBytes` bytes.
 * - `robots.txt` is fetched first and its rules for `rozgar` (else `*`) are honoured.
 * - HTML is reduced to text by the pipeline's hardened `htmlToText` (scripts, styles, iframes, ...
 *   removed with their contents; no tag survives). Page scripts are never run.
 * - A page without meaningful text (a JavaScript single-page-app shell) yields a clear warning, not
 *   garbage items.
 */
import { HttpsUrlSchema } from '../../shared/contracts/common';
import { ContentItemIdSchema, type ContentItem } from '../../shared/contracts/content';
import type { HttpClient, HttpResponse } from '../../shared/contracts/job';
import type { Logger } from '../log/logger';
import { isHttpClientError } from '../net/errors';
import { decodeEntities, htmlToText } from '../pipeline/html';
import { IngestError, fromHttpError } from './errors';
import type { IngestCandidates } from './merge';
import { ALLOW_ALL, DISALLOW_ALL, MAX_ROBOTS_CHARS, parseRobots, type RobotsRules } from './robots';
import { cleanLine, cleanText, firstParagraph, MAX_REF, safeHttpsUrl, slug, summaryBullet, Warnings } from './sanitize';

export interface PortfolioIngestOptions {
  url: string;
  /** Pages fetched at most (start page included). Default 8. */
  maxPages?: number;
  /** Total HTML bytes read at most. Default 3 MiB. */
  maxBytes?: number;
  /** Candidates returned at most. Default 40. */
  maxItems?: number;
  /** Below this many characters of text across all pages, the site counts as empty. Default 200. */
  minTextChars?: number;
  signal?: AbortSignal;
  log?: Logger;
}

/** Private-use markers that carry structure through `htmlToText` (stripped from the input first). */
const H_START = '\ue000';
const H_END = '\ue001';
const L_START = '\ue002';
const L_END = '\ue003';
/** Starts a completed heading line (after unclosed heading markers are removed). */
const HEADING = String.fromCharCode(0xe004);
const MARKERS = new RegExp(`[${H_START}-${HEADING}]`, 'g');

/** Headings that are navigation or personal contact, not projects. */
const SKIP_TITLES =
  /^(contact( me| us)?|get in touch|let'?s (talk|connect|work together)|say hello|hire me|reach (me|out)|email( me)?|navigation|nav|menu|footer|social( links)?|follow me|connect( with me)?|links|skip to (main )?content|table of contents|toc|copyright)$/i;
/** Links to these are files, not pages. */
const NON_PAGE_EXT = /\.(pdf|png|jpe?g|gif|webp|svg|ico|zip|gz|tar|mp4|webm|mp3|wav|css|js|mjs|json|xml|txt|woff2?|ttf|eot|docx?|pptx?|xlsx?)$/i;
/** `id` of common JS-app mount points; tested only against one tag's attributes (bounded, linear). */
const SPA_MOUNT_ID = /(?:^|[\s"'/])id\s*=\s*["']?(?:root|app|__next|___gatsby|svelte|main)(?![\w-])/i;

/**
 * True when the page has an empty JS-app mount point (`<div id="root"></div>`). A linear scan: each
 * `<div` tag is cut at its next `<` or `>` (an unclosed tag is skipped), so no character is examined
 * more than a constant number of times, whatever the page holds (B1-A01).
 */
export function looksLikeSpaShell(html: string): boolean {
  const lower = html.toLowerCase();
  let pos = 0;
  for (;;) {
    const open = lower.indexOf('<div', pos);
    if (open === -1) return false;
    const afterName = open + 4;
    const next = lower.charAt(afterName);
    if (next !== '' && !/[\s/>]/.test(next)) {
      pos = afterName;
      continue;
    }
    // End of this tag: the first `>`, unless a `<` comes first (then the tag is not closed).
    let end = afterName;
    while (end < lower.length && lower.charAt(end) !== '>' && lower.charAt(end) !== '<') end++;
    if (end >= lower.length) return false;
    if (lower.charAt(end) === '<') {
      pos = end;
      continue;
    }
    if (SPA_MOUNT_ID.test(lower.slice(afterName, end))) {
      let k = end + 1;
      while (k < lower.length && /\s/.test(lower.charAt(k))) k++;
      if (lower.startsWith('</div', k)) return true;
      pos = k;
      continue;
    }
    pos = end + 1;
  }
}

interface Section {
  title: string;
  level: number;
  body: string[];
  links: string[];
}

interface ParsedPage {
  title: string;
  sections: Section[];
  links: string[];
  textChars: number;
}

/** `<a href>` value -> absolute URL (http/https only), or null. */
function resolveHref(attrs: string, base: URL): string | null {
  const m = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`=]+))/i.exec(attrs);
  if (!m) return null;
  const raw = decodeEntities(m[1] ?? m[2] ?? m[3] ?? '').trim();
  if (raw === '' || raw.length > 2048) return null;
  try {
    const u = new URL(raw, base);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    u.hash = '';
    // URL serialization percent-encodes anything that could look like markup.
    return u.href;
  } catch {
    return null;
  }
}

/** HTML -> sections (heading + prose + links), with every tag and script removed. */
export function parsePortfolioHtml(html: string, pageUrl: URL): ParsedPage {
  const titleMatch = /<title\b[^<>]*>([^<]{0,500})/i.exec(html);
  const title = cleanLine(decodeEntities(titleMatch?.[1] ?? ''), 300);
  const marked = html
    .replace(MARKERS, '')
    // Source line breaks are not structure in HTML; block tags are (htmlToText turns them into lines).
    .replace(/\s+/g, ' ')
    .replace(/<h([1-6])\b[^<>]*>/gi, (_m, level: string) => `\n${H_START}${level}`)
    .replace(/<\/h[1-6]\s*>/gi, `${H_END}\n`)
    .replace(/<a\b([^<>]*)>/gi, (_m, attrs: string) => {
      const href = resolveHref(attrs, pageUrl);
      return href ? ` ${L_START}${href}${L_END} ` : ' ';
    });
  // Scripts/styles/... are dropped *with* any markers inside them; then all tags go.
  let text = htmlToText(marked, 900_000);
  // Join a heading's text onto one line; an unclosed heading marker is dropped.
  text = text
    .replace(new RegExp(`${H_START}([1-6])([^${H_START}${H_END}]{0,1000})${H_END}`, 'g'), (_m, level: string, inner: string) => {
      return `\n${HEADING}${level}${inner.replace(/\s+/g, ' ')}\n`;
    })
    .replace(new RegExp(`${H_START}[1-6]?|${H_END}`, 'g'), '');

  const sections: Section[] = [];
  const allLinks: string[] = [];
  let current: Section = { title: '', level: 7, body: [], links: [] };
  let textChars = 0;
  const linkRe = new RegExp(`${L_START}([^${L_START}${L_END}]*)${L_END}`, 'g');
  for (const rawLine of text.split('\n')) {
    const links: string[] = [];
    const line = rawLine
      .replace(linkRe, (_m, url: string) => {
        links.push(url);
        return ' ';
      })
      .replace(new RegExp(`[${L_START}${L_END}]`, 'g'), '')
      .replace(/\s+/g, ' ')
      .trim();
    allLinks.push(...links);
    if (rawLine.startsWith(HEADING)) {
      if (current.title !== '' || current.body.length > 0) sections.push(current);
      const level = Number(rawLine.charAt(1)) || 6;
      current = { title: cleanLine(line.slice(2), 300), level, body: [], links };
      continue;
    }
    current.links.push(...links);
    // A short line that is only a link ("Source", "Live demo") is navigation, not prose.
    if (line !== '' && line !== '-' && !(links.length > 0 && line.length < 25)) {
      current.body.push(line);
      textChars += line.length;
    }
  }
  if (current.title !== '' || current.body.length > 0) sections.push(current);
  for (const s of sections) textChars += s.title.length;
  return { title, sections, links: allLinks, textChars };
}

function basePathOf(url: URL): string {
  const p = url.pathname;
  if (p.endsWith('/')) return p;
  const last = p.slice(p.lastIndexOf('/') + 1);
  // `/my-portfolio` is a directory-like start; `/index.html` is a file in its directory.
  return last.includes('.') ? p.slice(0, p.lastIndexOf('/') + 1) : `${p}/`;
}

function inScope(u: URL, origin: string, base: string): boolean {
  if (u.origin !== origin) return false;
  if (NON_PAGE_EXT.test(u.pathname)) return false;
  return u.pathname.startsWith(base) || `${u.pathname}/` === base;
}

function pageKey(u: URL): string {
  return `${u.origin}${u.pathname.replace(/\/index\.html?$/i, '/')}`;
}

async function loadRobots(http: HttpClient, origin: string, signal: AbortSignal | undefined, warnings: Warnings): Promise<RobotsRules> {
  let res: HttpResponse<string>;
  try {
    res = await http.getText(`${origin}/robots.txt`, { headers: { accept: 'text/plain' }, ...(signal ? { signal } : {}) });
  } catch (err) {
    // A robots.txt that redirects off-site counts as unavailable (allow), like a 404.
    if (isHttpClientError(err, 'BLOCKED_HOST') || isHttpClientError(err, 'TOO_MANY_REDIRECTS')) return ALLOW_ALL;
    throw fromHttpError(err, 'Portfolio');
  }
  if (res.status >= 500) {
    warnings.add('Portfolio: robots.txt is unavailable (server error), so no pages were read; try again later');
    return DISALLOW_ALL;
  }
  if (res.status !== 200) return ALLOW_ALL;
  return parseRobots(res.body.slice(0, MAX_ROBOTS_CHARS));
}

/** Fetches the portfolio and returns its project-like sections as `project` candidates. */
export async function fetchPortfolioCandidates(http: HttpClient, options: PortfolioIngestOptions): Promise<IngestCandidates> {
  const parsedUrl = HttpsUrlSchema.safeParse(options.url);
  if (!parsedUrl.success) throw new IngestError('invalid_input', 'The portfolio URL must be a public https:// address');
  const start = new URL(parsedUrl.data);
  start.hash = '';
  const origin = start.origin;
  const host = start.hostname;
  const base = basePathOf(start);
  const maxPages = Math.max(1, Math.min(options.maxPages ?? 8, 50));
  const maxBytes = Math.max(64 * 1024, options.maxBytes ?? 3 * 1024 * 1024);
  const maxItems = Math.max(1, Math.min(options.maxItems ?? 40, 200));
  const minText = Math.max(0, options.minTextChars ?? 200);
  const signal = options.signal;
  const warnings = new Warnings();

  const robots = await loadRobots(http, origin, signal, warnings);
  const tooComplex = () =>
    warnings.add(`Portfolio: robots.txt on ${host} is too complex to check every link, so Rozgar stopped reading more pages`);
  const startAllowed = robots.isAllowed(`${start.pathname}${start.search}`);
  if (robots.exhausted()) {
    tooComplex();
    return { source: 'portfolio', items: [], warnings: warnings.list() };
  }
  if (!startAllowed) {
    warnings.add(`Portfolio: robots.txt on ${host} does not allow reading this page; nothing was imported`);
    return { source: 'portfolio', items: [], warnings: warnings.list() };
  }

  const queue: URL[] = [start];
  const seen = new Set<string>([pageKey(start)]);
  const items: ContentItem[] = [];
  /** Project items (parents) so far; `items` also holds their summary bullets. */
  let projects = 0;
  const usedIds = new Set<string>();
  let bytes = 0;
  let pages = 0;
  let textChars = 0;
  let spaHint = false;
  let robotsSkipped = 0;
  let robotsExhausted = false;

  while (queue.length > 0 && pages < maxPages && !robotsExhausted) {
    if (signal?.aborted) throw new IngestError('aborted', 'Portfolio: cancelled');
    const page = queue.shift()!;
    const isStart = pages === 0;
    let res: HttpResponse<string>;
    try {
      res = await http.getText(page.href, {
        headers: { accept: 'text/html,application/xhtml+xml' },
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      const e = fromHttpError(err, 'Portfolio');
      if (isStart || e.code === 'aborted') throw e;
      warnings.add(`${e.message} (one page skipped)`);
      pages += 1;
      continue;
    }
    pages += 1;
    if (res.status !== 200) {
      if (isStart) {
        throw res.status === 404 || res.status === 410
          ? new IngestError('not_found', `Portfolio page not found on ${host} (status ${res.status})`)
          : new IngestError('network', `Portfolio: ${host} returned status ${res.status}`);
      }
      warnings.add(`Portfolio: a page on ${host} returned status ${res.status}; skipped it`);
      continue;
    }
    const type = (res.headers['content-type'] ?? '').toLowerCase();
    if (type !== '' && !type.includes('html')) {
      if (isStart) throw new IngestError('unsupported', `Portfolio: ${host} did not return an HTML page`);
      continue;
    }
    bytes += Buffer.byteLength(res.body, 'utf8');
    if (bytes > maxBytes) {
      warnings.add(`Portfolio: stopped after ${pages - 1} page(s); the site is larger than the import limit`);
      if (isStart) throw new IngestError('too_large', 'Portfolio: the page is too large to import');
      break;
    }
    if (isStart && looksLikeSpaShell(res.body)) spaHint = true;

    const parsed = parsePortfolioHtml(res.body, page);
    textChars += parsed.textChars;
    const ref = page.href.length <= MAX_REF ? page.href : null;
    // An <h1> is the page or person name when the page also has sub-headings, not a project.
    const hasSubHeadings = parsed.sections.some((s) => s.level >= 2 && s.level <= 6);
    for (const section of parsed.sections) {
      if (projects >= maxItems) break;
      const title = section.title;
      const body = cleanText(section.body.join('\n'));
      if (title === '' || (section.level === 1 && hasSubHeadings) || SKIP_TITLES.test(title) || body.length < 40 || ref === null) continue;
      const link =
        section.links.map(safeHttpsUrl).find((u): u is string => u !== null && new URL(u).origin !== origin) ??
        section.links.map(safeHttpsUrl).find((u): u is string => u !== null && pageKey(new URL(u)) !== pageKey(page)) ??
        page.href;
      const stem = `pf-${slug(host, 40)}-${slug(title, 50) || 'section'}`;
      let id = stem;
      for (let n = 2; usedIds.has(id); n++) id = `${stem}-${n}`;
      if (!ContentItemIdSchema.safeParse(id).success) continue;
      usedIds.add(id);
      const parent: ContentItem = {
        id,
        parentId: null,
        section: 'project',
        text: body,
        fields: { title, ...(safeHttpsUrl(link) ? { url: safeHttpsUrl(link)! } : {}) },
        source: { kind: 'portfolio', ref },
        locked: false,
        pinned: false,
        order: projects,
      };
      items.push(parent);
      projects += 1;
      const bullet = summaryBullet(parent, firstParagraph(body));
      if (bullet !== null) items.push(bullet);
    }

    for (const href of parsed.links) {
      let u: URL;
      try {
        u = new URL(href);
      } catch {
        continue;
      }
      if (u.protocol !== 'https:') continue;
      u.search = '';
      u.hash = '';
      if (!inScope(u, origin, base)) continue;
      const key = pageKey(u);
      if (seen.has(key)) continue;
      // Queue cap first, so robots.txt matching runs for a bounded number of links (B1-A08).
      if (seen.size >= maxPages * 20) break;
      seen.add(key);
      const allowed = robots.isAllowed(u.pathname);
      // Out of robots.txt budget: the answer is not real. Stop the crawl instead of mislabelling the
      // rest of the site as disallowed (B1-RA05).
      if (robots.exhausted()) {
        robotsExhausted = true;
        queue.length = 0;
        tooComplex();
        break;
      }
      if (!allowed) {
        robotsSkipped += 1;
        continue;
      }
      queue.push(u);
    }
  }

  if (robotsSkipped > 0) warnings.add(`Portfolio: skipped ${robotsSkipped} page(s) that robots.txt disallows`);
  if (queue.length > 0 && pages >= maxPages) warnings.add(`Portfolio: read the first ${maxPages} pages only`);
  if (textChars < minText) {
    warnings.add(
      spaHint
        ? `Portfolio: ${host} looks like a JavaScript single-page app with no readable text in its HTML. Rozgar does not run page scripts, so nothing was imported; add your projects with a text file instead`
        : `Portfolio: ${host} has no readable text to import`,
    );
    return { source: 'portfolio', items: [], warnings: warnings.list() };
  }
  if (projects === 0) warnings.add(`Portfolio: no project-like sections (a heading followed by a description) found on ${host}`);
  return { source: 'portfolio', items, warnings: warnings.list() };
}
