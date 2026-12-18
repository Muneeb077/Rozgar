import {
  BoardSlugSchema,
  boardApiHost,
  isPublicHostname,
  smartRecruitersBoard,
  WatchUrlSchema,
  workdayBoard,
  type AtsType,
  type PolledAtsType,
  type WatchStatusReason,
} from '../../shared/contracts';
import {
  bareHost,
  isAggregatorHost,
  NOT_CAREERS_EXACT_HOSTS,
  NOT_CAREERS_EXTENSIONS,
  NOT_CAREERS_FIRST_LABELS,
  NOT_CAREERS_HOST_PATHS,
  NOT_CAREERS_HOST_SUFFIXES,
  NOT_CAREERS_SEGMENTS,
} from './junk-rules';

/**
 * A public board found in a URL. `ref` is the original-case API identifier, set only for
 * SmartRecruiters (company identifier) and Workday (site); see the board identity table in `company.ts`.
 */
export interface DetectedBoard {
  atsType: PolledAtsType;
  slug: string;
  ref?: string;
}

const hostIs = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** First path segments that are routes, not board slugs. */
const RESERVED = new Set(['embed', 'v0', 'v1', 'api', 'jobs', 'job', 'boards', 'posting-api', 'job-board', 'apply', 'search']);

/** SmartRecruiters first path segments that are routes, not company identifiers. */
const SMARTRECRUITERS_RESERVED = new Set(['oneclick-ui', 'sr-jobs', 'api', 'search', 'jobs', 'job', 'company', 'companies', 'v1', 'embed', 'widget']);
/** `{x}.workable.com` / `{x}.recruitee.com` subdomains that are the vendor's own, not a company account. */
const VENDOR_SUBDOMAINS = new Set(['www', 'apply', 'api', 'app', 'jobs', 'help', 'support', 'blog', 'resources', 'status', 'docs', 'careers', 'partners', 'developers', 'workable', 'recruitee', 'mail', 'info']);
/** `apply.workable.com` first segments that are routes (`/j/{shortcode}` is a single job without the account). */
const WORKABLE_RESERVED = new Set(['j', 'api', 'jobs', 'search', 'embed', 'widget']);

const WORKDAY_HOST_RE = /^([a-z0-9][a-z0-9-]{0,62})\.wd([1-9][0-9]{0,2})\.myworkdayjobs\.com$/;
const WORKDAY_SITE_HOST_RE = /^wd([1-9][0-9]{0,2})\.myworkdaysite\.com$/;
const LOCALE_RE = /^[a-z]{2}[-_][a-z]{2}$/i;

function decodeSegment(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function validSlug(raw: string | null | undefined): string | null {
  const decoded = decodeSegment(raw);
  if (decoded === null) return null;
  if (RESERVED.has(decoded.toLowerCase())) return null;
  const parsed = BoardSlugSchema.safeParse(decoded);
  return parsed.success ? parsed.data : null;
}

/** A subdomain account (Workable, Recruitee): one valid DNS label that the board's API host accepts. */
function subdomainBoard(atsType: 'workable' | 'recruitee', label: string): DetectedBoard | null {
  // Punycode labels (IDN look-alikes) are never a company account.
  if (VENDOR_SUBDOMAINS.has(label) || label.startsWith('xn--')) return null;
  return boardApiHost(atsType, label) === null ? null : { atsType, slug: label };
}

function parseUrl(value: string): URL | null {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const u = new URL(value.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    // A link with credentials is never a board (and never fetched).
    if (u.username !== '' || u.password !== '') return null;
    return u;
  } catch {
    return null;
  }
}

function detectSmartRecruiters(host: string, seg: string[]): DetectedBoard | null {
  let id: string | null = null;
  // api.smartrecruiters.com/v1/companies/{Company}/postings
  if (host === 'api.smartrecruiters.com') {
    const i = seg.indexOf('companies');
    id = i >= 0 ? decodeSegment(seg[i + 1]) : null;
  } else if (host === 'jobs.smartrecruiters.com' || host === 'careers.smartrecruiters.com') {
    // jobs.smartrecruiters.com/oneclick-ui/company/{Company}/job/..., jobs.smartrecruiters.com/{Company}[/...]
    if (seg[0] === 'oneclick-ui') id = seg[1] === 'company' ? decodeSegment(seg[2]) : null;
    else {
      const first = decodeSegment(seg[0]);
      id = first !== null && !SMARTRECRUITERS_RESERVED.has(first.toLowerCase()) ? first : null;
    }
  }
  if (id === null) return null;
  const board = smartRecruitersBoard(id);
  return board ? { atsType: 'smartrecruiters', slug: board.boardSlug, ref: board.boardRef } : null;
}

function detectWorkable(host: string, seg: string[]): DetectedBoard | null {
  // apply.workable.com/{account}/[j/{shortcode}], apply.workable.com/api/v1/widget/accounts/{account}
  if (host === 'apply.workable.com') {
    if (seg[0] === 'api') {
      const i = seg.indexOf('accounts');
      const account = i >= 0 ? decodeSegment(seg[i + 1]) : null;
      return account === null ? null : subdomainBoard('workable', account.toLowerCase());
    }
    const account = decodeSegment(seg[0]);
    if (account === null || WORKABLE_RESERVED.has(account.toLowerCase())) return null;
    return subdomainBoard('workable', account.toLowerCase());
  }
  // {account}.workable.com/[j/...]: exactly one label below workable.com.
  const m = /^([a-z0-9][a-z0-9-]{0,62})\.workable\.com$/.exec(host);
  return m ? subdomainBoard('workable', m[1]!) : null;
}

function detectRecruitee(host: string): DetectedBoard | null {
  const m = /^([a-z0-9][a-z0-9-]{0,62})\.recruitee\.com$/.exec(host);
  return m ? subdomainBoard('recruitee', m[1]!) : null;
}

/** The Workday site after an optional locale segment (`/en-US/Careers/...` or `/Careers/...`). */
function workdaySite(seg: string[]): string | null {
  const parts = seg.map((s) => decodeSegment(s));
  let i = 0;
  if (parts[i] != null && LOCALE_RE.test(parts[i]!)) i++;
  return parts[i] ?? null;
}

function detectWorkday(host: string, seg: string[]): DetectedBoard | null {
  const m = WORKDAY_HOST_RE.exec(host);
  if (m && !m[1]!.startsWith('xn--')) {
    const tenant = m[1]!;
    const n = Number(m[2]);
    // {tenant}.wd{N}.myworkdayjobs.com/wday/cxs/{tenant}/{Site}/jobs (the CXS API the site itself uses)
    const site = seg[0] === 'wday' && seg[1] === 'cxs' ? decodeSegment(seg[3]) : workdaySite(seg);
    if (site === null) return null;
    const board = workdayBoard(tenant, n, site);
    return board ? { atsType: 'workday', slug: board.boardSlug, ref: board.boardRef } : null;
  }
  // wd{N}.myworkdaysite.com/[{locale}/]recruiting/{tenant}/{Site}: the same board on the shared host.
  const s = WORKDAY_SITE_HOST_RE.exec(host);
  if (s) {
    let i = 0;
    if (seg[i] !== undefined && LOCALE_RE.test(seg[i]!)) i++;
    if (seg[i] !== 'recruiting') return null;
    const tenant = decodeSegment(seg[i + 1])?.toLowerCase() ?? null;
    const site = decodeSegment(seg[i + 2]);
    if (tenant === null || site === null || tenant.startsWith('xn--')) return null;
    const board = workdayBoard(tenant, Number(s[1]), site);
    return board ? { atsType: 'workday', slug: board.boardSlug, ref: board.boardRef } : null;
  }
  return null;
}

/**
 * Detects a public job board in any apply, posting or careers URL (company-registry growth from
 * aggregator results, SYSTEM_DESIGN §2, and the M5 import): Greenhouse, Lever, Ashby, SmartRecruiters,
 * Workable, Recruitee and Workday. Host checks are exact-suffix or anchored, so `greenhouse.io.evil.com`,
 * `evilgreenhouse.io`, `myworkdayjobs.com.evil.com` and `evil-recruitee.com` are rejected, and only
 * `*.wd{N}.myworkdayjobs.com` is Workday (never `doc.workday.com` or `www.workday.com`). Returns null
 * for anything else, including custom career domains and URLs with credentials.
 */
export function detectBoard(url: string): DetectedBoard | null {
  const u = parseUrl(url);
  if (!u) return null;
  const host = u.hostname.toLowerCase();
  const seg = u.pathname.split('/').filter((s) => s !== '');

  if (hostIs(host, 'greenhouse.io')) {
    // boards-api.greenhouse.io/v1/boards/{slug}/jobs
    if (host === 'boards-api.greenhouse.io' || host === 'api.greenhouse.io') {
      const i = seg.indexOf('boards');
      const slug = validSlug(i >= 0 ? seg[i + 1] : null);
      return slug ? { atsType: 'greenhouse', slug } : null;
    }
    // boards.greenhouse.io/embed/job_app?for={slug}&token=..., job-boards.greenhouse.io/embed/job_board?for=
    if (seg[0] === 'embed') {
      const slug = validSlug(u.searchParams.get('for'));
      return slug ? { atsType: 'greenhouse', slug } : null;
    }
    // boards.greenhouse.io/{slug}/jobs/{id}, job-boards(.eu).greenhouse.io/{slug}
    if (/^(boards|job-boards)(\.[a-z]{2})?\.greenhouse\.io$/.test(host)) {
      const slug = validSlug(seg[0]);
      return slug ? { atsType: 'greenhouse', slug } : null;
    }
    return null;
  }
  if (hostIs(host, 'lever.co')) {
    // api.lever.co/v0/postings/{slug}
    if (host === 'api.lever.co' || host === 'api.eu.lever.co') {
      const i = seg.indexOf('postings');
      const slug = validSlug(i >= 0 ? seg[i + 1] : null);
      return slug ? { atsType: 'lever', slug } : null;
    }
    // jobs.lever.co/{slug}/{id}[/apply], jobs.eu.lever.co/{slug}
    if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') {
      const slug = validSlug(seg[0]);
      return slug ? { atsType: 'lever', slug } : null;
    }
    return null;
  }
  if (hostIs(host, 'ashbyhq.com')) {
    // api.ashbyhq.com/posting-api/job-board/{slug}
    if (host === 'api.ashbyhq.com') {
      const i = seg.indexOf('job-board');
      const slug = validSlug(i >= 0 ? seg[i + 1] : null);
      return slug ? { atsType: 'ashby', slug } : null;
    }
    // jobs.ashbyhq.com/{slug}/{id}[/application]
    if (host === 'jobs.ashbyhq.com') {
      const slug = validSlug(seg[0]);
      return slug ? { atsType: 'ashby', slug } : null;
    }
    return null;
  }
  if (hostIs(host, 'smartrecruiters.com')) return detectSmartRecruiters(host, seg);
  if (hostIs(host, 'workable.com')) return detectWorkable(host, seg);
  if (hostIs(host, 'recruitee.com')) return detectRecruitee(host);
  if (hostIs(host, 'myworkdayjobs.com') || hostIs(host, 'myworkdaysite.com')) return detectWorkday(host, seg);
  return null;
}

/** ATS type of a posting URL: a detected board's type, Workday (any Workday jobs host), or `other`. */
export function detectAtsType(url: string): AtsType {
  const board = detectBoard(url);
  if (board) return board.atsType;
  const u = parseUrl(url);
  if (u && (hostIs(u.hostname.toLowerCase(), 'myworkdayjobs.com') || hostIs(u.hostname.toLowerCase(), 'myworkdaysite.com'))) {
    return 'workday';
  }
  return 'other';
}

// ---------------------------------------------------------------------------------------------
// Careers-link classification (M5 import)
// ---------------------------------------------------------------------------------------------

/** How the importer plans to watch one careers link. */
export type CareersLinkPlan =
  | { mode: 'board'; atsType: PolledAtsType; boardSlug: string; boardRef: string | null }
  | { mode: 'page'; url: string }
  | { mode: 'review'; reason: WatchStatusReason };

/** Longest link the classifier looks at (`WatchUrlSchema` allows 2048). */
const MAX_LINK_CHARS = 2048;
/** `www.acme.com/careers`: a bare host (with a dot and a letter TLD), no scheme. */
const BARE_HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,63}(?::\d{1,5})?(?:[/?#]|$)/i;

function isIpLiteral(host: string): boolean {
  return host.startsWith('[') || /^[0-9.]+$/.test(host) || /^0x/i.test(host);
}

/** A path segment without a page extension or a `-1` / `_2` copy number, `_` read as `-`. */
function segmentStem(segment: string): string {
  return segment
    .replace(/\.(?:html?|php|aspx?|jsp|cfm)$/, '')
    .replace(/[-_]\d{1,3}$/, '')
    .replace(/_/g, '-');
}

function isJunk(u: URL): boolean {
  const bare = bareHost(u.hostname);
  if (NOT_CAREERS_EXACT_HOSTS.has(bare)) return true;
  if (NOT_CAREERS_HOST_SUFFIXES.some((d) => hostIs(bare, d))) return true;
  if (NOT_CAREERS_FIRST_LABELS.has(bare.split('.')[0] ?? '')) return true;
  let path: string;
  try {
    path = decodeURIComponent(u.pathname).toLowerCase();
  } catch {
    path = u.pathname.toLowerCase();
  }
  if (NOT_CAREERS_HOST_PATHS.some((r) => hostIs(bare, r.host) && r.path.test(path))) return true;
  const segments = path.split('/').filter((s) => s !== '');
  // B5-A11: `contact.htm`, `contact-1`, `privacy_policy.php` are the same segment as `contact` / `privacy-policy`.
  if (segments.some((s) => NOT_CAREERS_SEGMENTS.has(s) || NOT_CAREERS_SEGMENTS.has(segmentStem(s)))) return true;
  const last = segments.at(-1) ?? '';
  const dot = last.lastIndexOf('.');
  return dot > 0 && NOT_CAREERS_EXTENSIONS.has(last.slice(dot + 1));
}

/**
 * Parses a spreadsheet link: trimmed, at most 2048 chars, `http:` / `https:` (a bare `www.acme.com/...`
 * gets `https://`), no credentials, a public host name (no IP literal). Null otherwise.
 */
export function parseCareersLink(raw: string | null | undefined): URL | null {
  if (typeof raw !== 'string') return null;
  let value = raw.trim();
  if (value === '' || value.length > MAX_LINK_CHARS) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    if (!BARE_HOST_RE.test(value)) return null;
    value = `https://${value}`;
  }
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username !== '' || u.password !== '') return null;
  // B5-B03: `linkedin.com.` is `linkedin.com`. Every later check (aggregator, board, junk) and the
  // stored page link see the bare host; the HTTP client refuses trailing-dot hosts anyway.
  const host = bareHost(u.hostname);
  if (host === '' || isIpLiteral(host) || !isPublicHostname(host)) return null;
  if (host !== u.hostname) u.hostname = host;
  return u;
}

/**
 * How to watch a company's careers link (M5 import, pure). The spreadsheet's "Link Type" `hint` is
 * never trusted: the URL alone decides (the hint is only stored for display).
 * - `board`: a polled API board (all seven types), with its identity from `detectBoard`;
 * - `page`: change alerts on the link; an `http:` link is upgraded to `https:` (the client is https-only);
 * - `review`: `no_link` (missing / invalid / not a public http(s) URL), `job_aggregator` (LinkedIn,
 *   Indeed, …: never watched) or `not_a_careers_page` (the `junk-rules.ts` lists).
 * A false "review" is preferred over a false "page": the user can include review rows by hand.
 */
export function classifyCareersUrl(url: string | null | undefined, hint?: string | null): CareersLinkPlan {
  void hint;
  const u = parseCareersLink(url);
  if (!u) return { mode: 'review', reason: 'no_link' };
  const host = u.hostname.toLowerCase();
  if (isAggregatorHost(host)) return { mode: 'review', reason: 'job_aggregator' };
  const board = detectBoard(u.href);
  if (board) return { mode: 'board', atsType: board.atsType, boardSlug: board.slug, boardRef: board.ref ?? null };
  if (isJunk(u)) return { mode: 'review', reason: 'not_a_careers_page' };
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (u.port === '443') u.port = '';
  u.hash = '';
  const page = WatchUrlSchema.safeParse(u.href);
  return page.success ? { mode: 'page', url: page.data } : { mode: 'review', reason: 'no_link' };
}
