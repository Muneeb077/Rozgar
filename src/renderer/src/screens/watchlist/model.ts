/**
 * Watchlist screen (M5-4): label records, plain-language reason texts and pure helpers. Contract enums
 * are typed as `Record<Enum, …>`, so a value added to a contract fails the typecheck until it gets a
 * text here (the renderer imports contract *types* only, never zod values).
 */
import type {
  AtsType,
  ImportReviewRow,
  PolledAtsType,
  Province,
  WatchlistEntry,
  WatchlistQuery,
  WatchStatusReason,
} from '../../../../shared/contracts';

/** Mirrors `WATCH_ALERT_MAX_LINES` (a unit test keeps them equal): lines shown per alert. */
export const WATCH_ALERT_MAX_LINES = 10;
/** Mirrors `WATCHLIST_DEFAULT_PAGE`: companies per table page. */
export const WATCHLIST_PAGE = 50;

export const ATS_LABELS: Record<AtsType, string> = {
  greenhouse: 'Greenhouse',
  lever: 'Lever',
  ashby: 'Ashby',
  workday: 'Workday',
  smartrecruiters: 'SmartRecruiters',
  workable: 'Workable',
  recruitee: 'Recruitee',
  other: 'Other',
};

/** The job boards Rozgar reads, in the order the import preview lists them. */
export const POLLED_ATS: Record<PolledAtsType, true> = {
  greenhouse: true,
  lever: true,
  ashby: true,
  smartrecruiters: true,
  workable: true,
  recruitee: true,
  workday: true,
};
export const POLLED_ATS_LIST = Object.keys(POLLED_ATS) as PolledAtsType[];

/** Short reason for the Status column ("Needs review: Not a careers page"). */
// `'needs_javascript'` is quoted below: the M3 renderer-sink scan rejects the bare key followed by a colon.
export const REASON_SHORT: Record<WatchStatusReason, string> = {
  no_link: 'No careers link',
  not_a_careers_page: 'Not a careers page',
  shared_link: 'Link shared with other companies',
  job_aggregator: 'Job search site, not the company',
  no_https: 'No secure (https) version',
  redirects_elsewhere: 'Sends you to another site',
  'needs_javascript': 'Page needs JavaScript',
  robots_disallowed: 'Site asks not to be checked',
  http_error: 'Page did not load',
  too_large: 'Page is too large',
  not_html: 'Not a web page',
  unconfirmed_board: 'Found in a job ad',
};

/** What the reason means and what the user can do, in plain words. */
export const REASON_TEXT: Record<WatchStatusReason, string> = {
  no_link: 'There is no usable careers link for this company. Paste a link to its careers page or job board.',
  not_a_careers_page:
    'This link does not look like a careers page (for example a help article, a blog post or a contact page). Paste the company’s own careers or job-board link.',
  shared_link:
    'Several different companies use this same link, so it is probably not this company’s own careers page. Check it, or paste the right link.',
  job_aggregator:
    'This link goes to a job search site, not to the company’s own careers page. Rozgar doesn’t watch job search sites. Paste the company’s own careers link.',
  no_https:
    'This page only works over plain http. Rozgar only reads secure (https) pages, so it can’t check it. Open it yourself, or paste an https link.',
  redirects_elsewhere:
    'This link sends Rozgar to a different website. Open it to see where it goes, and paste that link if it is the company’s careers page.',
  'needs_javascript':
    'This page loads much of its content with JavaScript, so Rozgar may miss new jobs here. Open it now and then, or paste a direct job-board link.',
  robots_disallowed:
    'This site asks automated tools not to read this page, so Rozgar leaves it alone. Open it yourself from time to time.',
  http_error: 'The page answered with an error the last time Rozgar checked it. It may have moved. Open it to check, or paste a new link.',
  too_large: 'This page is too large for Rozgar to check. Paste a link to a smaller careers or job-board page.',
  not_html: 'This link points to a file (such as a PDF or a spreadsheet), not a web page. Paste the company’s careers page instead.',
  unconfirmed_board: 'Rozgar found this job board in a job ad, not in your list. Turn it on if you want Rozgar to read it.',
};

/** The Status column's four states. "Off" (the user's switch) wins over what the watcher knows. */
export type EntryStatus = 'ok' | 'needs_review' | 'unreachable' | 'off';

export const STATUS_LABELS: Record<EntryStatus, string> = {
  ok: 'OK',
  needs_review: 'Needs review',
  unreachable: 'Unreachable',
  off: 'Off',
};

export function entryStatus(e: Pick<WatchlistEntry, 'enabled' | 'watchStatus'>): EntryStatus {
  return e.enabled ? e.watchStatus : 'off';
}

/** "Greenhouse board" / "Careers page". */
export function watchingLabel(e: Pick<WatchlistEntry, 'watchMode' | 'atsType'>): string {
  return e.watchMode === 'board' ? `${ATS_LABELS[e.atsType]} board` : 'Careers page';
}

/** "Ontario · Toronto", "Toronto", "—". */
export function placeText(province: Province | null, city: string | null, labels?: Record<Province, string>): string {
  const p = province ? (labels ? labels[province] : province) : null;
  const parts = [p, city].filter((x): x is string => !!x);
  return parts.length > 0 ? parts.join(' · ') : '—';
}

/** The host of a stored link, for display (never fetched or opened by the renderer). */
export function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------------------------

/** "Watching" filter: any, any board, careers pages, or one board type. */
export type WatchingFilter = 'any' | 'board' | 'page' | PolledAtsType;
export type StatusFilter = 'any' | EntryStatus;

export interface WatchlistFilters {
  q: string;
  province: Province | 'any';
  watching: WatchingFilter;
  status: StatusFilter;
}

export const DEFAULT_FILTERS: WatchlistFilters = { q: '', province: 'any', watching: 'any', status: 'any' };

export const WATCHING_OPTIONS: readonly { value: WatchingFilter; label: string }[] = [
  { value: 'any', label: 'Anything' },
  { value: 'page', label: 'Careers pages' },
  { value: 'board', label: 'Any job board' },
  ...POLLED_ATS_LIST.map((a) => ({ value: a, label: `${ATS_LABELS[a]} boards` })),
];

export const STATUS_OPTIONS: readonly { value: StatusFilter; label: string }[] = [
  { value: 'any', label: 'Any status' },
  { value: 'ok', label: 'OK' },
  { value: 'needs_review', label: 'Needs review' },
  { value: 'unreachable', label: 'Unreachable' },
  { value: 'off', label: 'Off' },
];

export function activeFilterCount(f: WatchlistFilters): number {
  return (f.q.trim() !== '' ? 1 : 0) + (f.province !== 'any' ? 1 : 0) + (f.watching !== 'any' ? 1 : 0) + (f.status !== 'any' ? 1 : 0);
}

/** The `watchlist.list` query for the filters and a page cursor. "OK" means on and OK. */
export function toQuery(f: WatchlistFilters, cursor?: string): WatchlistQuery {
  const q: WatchlistQuery = { limit: WATCHLIST_PAGE };
  const text = f.q.trim().slice(0, 200);
  if (text !== '') q.q = text;
  if (f.province !== 'any') q.province = f.province;
  if (f.watching === 'page' || f.watching === 'board') q.mode = f.watching;
  else if (f.watching !== 'any') {
    q.mode = 'board';
    q.atsType = f.watching;
  }
  if (f.status === 'off') q.enabled = false;
  else if (f.status !== 'any') {
    q.status = f.status;
    if (f.status === 'ok') q.enabled = true;
  }
  if (cursor !== undefined) q.cursor = cursor;
  return q;
}

// ---------------------------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------------------------

/** Client-side check of an edited careers link; main validates it again (public host, no credentials). */
export function careersUrlError(raw: string): string | null {
  const v = raw.trim();
  if (v === '') return 'Paste the company’s careers page or job-board link.';
  if (v.length > 2048) return 'The link is too long.';
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return 'Paste a full link, starting with https://';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'The link must start with https://';
  if (url.username !== '' || url.password !== '') return 'The link must not contain a user name or password.';
  return null;
}

// ---------------------------------------------------------------------------------------------
// Import preview
// ---------------------------------------------------------------------------------------------

export interface ReviewGroup {
  reason: WatchStatusReason;
  rows: ImportReviewRow[];
}

/** Review rows grouped by reason, in `REASON_TEXT` order, keeping the file order inside a group. */
export function groupReviewRows(rows: readonly ImportReviewRow[]): ReviewGroup[] {
  const order = Object.keys(REASON_TEXT) as WatchStatusReason[];
  const by = new Map<WatchStatusReason, ImportReviewRow[]>();
  for (const r of rows) {
    let list = by.get(r.reason);
    if (!list) by.set(r.reason, (list = []));
    list.push(r);
  }
  return order.filter((r) => by.has(r)).map((reason) => ({ reason, rows: by.get(reason)! }));
}

/** Sum of the per-ATS board counts. */
export function boardTotal(board: Partial<Record<AtsType, number>>): number {
  return Object.values(board).reduce<number>((s, n) => s + (n ?? 0), 0);
}

// ---------------------------------------------------------------------------------------------
// Nav badge
// ---------------------------------------------------------------------------------------------

/** Window event: alerts or companies changed, so the nav badge re-reads `watchlist.summary` now. */
export const WATCHLIST_CHANGED_EVENT = 'rozgar:watchlist-changed';

export function notifyWatchlistChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(WATCHLIST_CHANGED_EVENT));
}

/** M5-3's app notice after a run with new alerts has an id with this prefix; it links to the Watchlist. */
export const WATCHLIST_NOTICE_PREFIX = 'watchlist_alerts:';

/** How often the shell re-reads the badge while the app is open (the watcher runs in main). */
export const SUMMARY_POLL_MS = 60_000;
