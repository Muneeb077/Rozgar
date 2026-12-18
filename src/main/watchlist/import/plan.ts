/**
 * Classify and dedupe parsed rows into an import plan (M5-1, pure; nothing is written).
 *
 * - Every row's careers link goes through `classifyCareersUrl`. A row without one uses its website as
 *   a `page` candidate, but in review (`no_link`): a home page is never watched silently.
 * - **Boards** dedupe on `(atsType, boardSlug)`: one company, named by the row whose name is closest to
 *   the slug (else the first). **Pages** dedupe on a normalized URL ({@link pageKey}); a page URL shared
 *   by 3 or more different name keys sends all of them to review (`shared_link`), unless every name
 *   starts with the URL's own brand (subsidiaries sharing the parent's page, {@link isOneBrand}). Slug-less companies
 *   (pages, review rows) are unique per name key in the registry, so a second page of the same name is
 *   a duplicate too. Every row folded into another is counted in `duplicates`.
 * - An entry is "off" (planned disabled) only when all its rows came from a "not verified" sheet.
 */
import {
  ATS_TYPES,
  IMPORT_MAX_OFF_SAMPLE,
  IMPORT_MAX_REVIEW_ROWS,
  WatchUrlSchema,
  type AtsType,
  type ImportCounts,
  type ImportOffRow,
  type ImportReviewRow,
  type PolledAtsType,
  type Province,
  type WatchStatusReason,
} from '../../../shared/contracts';
import { classifyCareersUrl, parseCareersLink } from '../../sources/board-slug';
import type { ImportRow } from './parse';

/** Different name keys on one page URL from which the URL is treated as a wrong match. */
export const SHARED_LINK_MIN_NAMES = 3;

/** Query parameters that only track a click; removed before comparing page URLs. */
const TRACKING_PARAMS = /^(utm_[a-z0-9_]*|gclid|fbclid|msclkid|mc_cid|mc_eid|_ga|_gl|ref|referrer|source|trk|trkcampaign|hsa_[a-z]*)$/i;

/**
 * The page-dedupe key of a URL: lower-case host without `www.`, path without trailing slash, no
 * fragment, tracking parameters removed, the rest of the query sorted. Scheme-insensitive
 * (`http:` and `https:` are the same page). Null when the URL does not parse.
 */
export function pageKey(url: string): string | null {
  const u = parseCareersLink(url);
  if (!u) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  const path = u.pathname.replace(/\/+$/, '');
  const params = [...u.searchParams.entries()].filter(([k]) => !TRACKING_PARAMS.test(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = params.length > 0 ? `?${new URLSearchParams(params).toString()}` : '';
  return `${host}${u.port ? `:${u.port}` : ''}${path}${query}`;
}

/** What the plan keeps of a row for its entry. */
interface EntryFields {
  name: string;
  nameKey: string;
  province: Province | null;
  city: string | null;
  website: string | null;
  linkTypeHint: string | null;
}

export interface PlannedBoard extends EntryFields {
  kind: 'board';
  atsType: PolledAtsType;
  boardSlug: string;
  boardRef: string | null;
  /** The spreadsheet link, stored as `careersUrl` when it is a valid watch URL. */
  careersUrl: string | null;
  off: boolean;
  rows: number[];
}

export interface PlannedPage extends EntryFields {
  kind: 'page';
  careersUrl: string;
  pageKey: string;
  off: boolean;
  rows: number[];
}

export interface PlannedReview extends EntryFields {
  kind: 'review';
  rowId: number;
  reason: WatchStatusReason;
  /** The raw link as given (display only). */
  rawUrl: string | null;
  /** What a ticked row is watched on (a valid watch URL), or null when there is none. */
  careersUrl: string | null;
  off: boolean;
  rows: number[];
}

export type PlannedEntry = PlannedBoard | PlannedPage | PlannedReview;

export interface ImportPlan {
  boards: PlannedBoard[];
  pages: PlannedPage[];
  review: PlannedReview[];
  totalRows: number;
  distinctLinks: number;
  duplicates: number;
}

/** A watch URL for storage (`WatchUrlSchema`), or null. */
function storableUrl(raw: string | null): string | null {
  if (raw === null) return null;
  const u = parseCareersLink(raw);
  if (!u) return null;
  u.hash = '';
  const parsed = WatchUrlSchema.safeParse(u.href);
  return parsed.success ? parsed.data : null;
}

/** The `https:` form of a link for a page candidate (the client is https-only), or null. */
function httpsUrl(raw: string | null): string | null {
  if (raw === null) return null;
  const u = parseCareersLink(raw);
  if (!u) return null;
  if (u.protocol === 'http:') u.protocol = 'https:';
  u.hash = '';
  const parsed = WatchUrlSchema.safeParse(u.href);
  return parsed.success ? parsed.data : null;
}

const compact = (s: string): string =>
  s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

/** How well a company name matches a board slug (higher is closer). */
function slugCloseness(nameKey: string, atsType: PolledAtsType, slug: string): number {
  const ident = compact(atsType === 'workday' ? slug.split('.')[0]! : slug);
  const name = compact(nameKey);
  if (ident === '' || name === '') return 0;
  if (name === ident) return 4;
  if (name.startsWith(ident) || ident.startsWith(name)) return 3;
  if (name.includes(ident) || ident.includes(name)) return 2;
  let p = 0;
  while (p < name.length && p < ident.length && name[p] === ident[p]) p++;
  return p >= 4 ? 1 : 0;
}

/** Words that are never a brand (host labels and path segments of careers URLs). */
const GENERIC_TOKENS = new Set(['www', 'careers', 'career', 'jobs', 'job', 'apply', 'join', 'joinus', 'work', 'hiring', 'recruiting', 'recruitment', 'candidate', 'candidateportal', 'jobboard', 'company', 'home', 'about', 'the']);

/**
 * Brand candidates of a URL: its host labels (without the public suffix) and path segments, compacted,
 * at least 3 characters, generic words dropped (`jobs.dayforcehcm.com/en-CA/WestJet/...` -> `dayforcehcm`, `westjet`, ...).
 */
function brandTokens(url: string): string[] {
  const u = parseCareersLink(url);
  if (!u) return [];
  const labels = u.hostname.toLowerCase().replace(/\.$/, '').split('.');
  const twoPart = labels.length >= 3 && /^(co|com|org|net|gc|gov)$/.test(labels.at(-2)!) && labels.at(-1)!.length === 2;
  const hostTokens = labels.slice(0, twoPart ? -2 : -1);
  let path = u.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // keep the raw path
  }
  return [...hostTokens, ...path.split('/')].map(compact).filter((t) => t.length >= 3 && !GENERIC_TOKENS.has(t));
}

/**
 * True when every name on a shared page URL starts with one brand the URL itself names: subsidiaries of
 * one employer sharing its careers page (`Enbridge Inc.`, `ENBRIDGE MANAGEMENT SERVICES INC.` on
 * `enbridge.com`; `WESTJET ENCORE LTD.` on `jobs.dayforcehcm.com/en-CA/WestJet/...`). Names that merely
 * share a word with each other but not with the URL (`METRO ___ LTD.` on an ATS login page) stay in review.
 */
function isOneBrand(nameKeys: ReadonlySet<string>, url: string): boolean {
  const names = [...nameKeys].map(compact);
  return brandTokens(url).some((brand) => names.every((n) => n.startsWith(brand)));
}

function fieldsOf(r: ImportRow): EntryFields {
  return { name: r.name, nameKey: r.nameKey, province: r.province, city: r.city, website: storableUrl(r.website), linkTypeHint: r.linkType };
}

/** Fills the entry's empty fields from a duplicate row. */
function absorb(e: EntryFields, r: ImportRow): void {
  e.province ??= r.province;
  e.city ??= r.city;
  e.website ??= storableUrl(r.website);
  e.linkTypeHint ??= r.linkType;
}

/** Builds the plan from parsed rows (see the module comment). */
export function planImport(rows: readonly ImportRow[]): ImportPlan {
  const boards = new Map<string, PlannedBoard>();
  const pageGroups = new Map<string, { rows: ImportRow[]; url: string }>();
  const reviews: Array<{ row: ImportRow; reason: WatchStatusReason; careersUrl: string | null }> = [];
  const links = new Set<string>();
  let duplicates = 0;

  for (const r of rows) {
    const plan = r.careers === null ? null : classifyCareersUrl(r.careers, r.linkType);
    if (r.careers !== null) links.add(plan?.mode === 'board' ? `${plan.atsType}:${plan.boardSlug}` : (pageKey(r.careers) ?? r.careers.trim()));
    if (plan === null) {
      // No careers link: the website is only a review candidate.
      reviews.push({ row: r, reason: 'no_link', careersUrl: httpsUrl(r.website) });
      continue;
    }
    if (plan.mode === 'board') {
      const key = `${plan.atsType}:${plan.boardSlug}`;
      const existing = boards.get(key);
      if (!existing) {
        boards.set(key, {
          kind: 'board',
          ...fieldsOf(r),
          atsType: plan.atsType,
          boardSlug: plan.boardSlug,
          boardRef: plan.boardRef,
          careersUrl: storableUrl(r.careers),
          off: r.off,
          rows: [r.index],
        });
        continue;
      }
      duplicates++;
      existing.rows.push(r.index);
      existing.off &&= r.off;
      existing.boardRef ??= plan.boardRef;
      // The name closest to the slug wins; ties keep the first.
      if (slugCloseness(r.nameKey, plan.atsType, plan.boardSlug) > slugCloseness(existing.nameKey, plan.atsType, plan.boardSlug)) {
        const keep = { province: existing.province, city: existing.city, website: existing.website, linkTypeHint: existing.linkTypeHint };
        Object.assign(existing, fieldsOf(r));
        existing.province ??= keep.province;
        existing.city ??= keep.city;
        existing.website ??= keep.website;
        existing.linkTypeHint ??= keep.linkTypeHint;
      } else {
        absorb(existing, r);
      }
      continue;
    }
    if (plan.mode === 'review') {
      reviews.push({ row: r, reason: plan.reason, careersUrl: plan.reason === 'no_link' ? null : httpsUrl(r.careers) });
      continue;
    }
    const key = pageKey(plan.url) ?? plan.url;
    const group = pageGroups.get(key);
    if (group) group.rows.push(r);
    else pageGroups.set(key, { rows: [r], url: plan.url });
  }

  // Pages: one company per URL; a URL shared by many different names goes to review.
  const pages: PlannedPage[] = [];
  const pageNameKeys = new Set<string>();
  for (const [key, group] of pageGroups) {
    const names = new Set(group.rows.map((r) => r.nameKey));
    if (names.size >= SHARED_LINK_MIN_NAMES && !isOneBrand(names, group.url)) {
      for (const r of group.rows) reviews.push({ row: r, reason: 'shared_link', careersUrl: group.url });
      continue;
    }
    // The parent's name is usually the shortest (`Enbridge Inc.` among its subsidiaries); ties keep the first.
    const first = group.rows
      .filter((r) => !pageNameKeys.has(r.nameKey))
      .reduce<ImportRow | undefined>((best, r) => (best === undefined || r.nameKey.length < best.nameKey.length ? r : best), undefined);
    if (!first) {
      // Every name here already has a page: a second careers page of the same company.
      duplicates += group.rows.length;
      continue;
    }
    const page: PlannedPage = { kind: 'page', ...fieldsOf(first), careersUrl: group.url, pageKey: key, off: first.off, rows: [first.index] };
    for (const r of group.rows) {
      if (r === first) continue;
      duplicates++;
      page.rows.push(r.index);
      page.off &&= r.off;
      if (r.nameKey === first.nameKey) absorb(page, r);
    }
    pageNameKeys.add(first.nameKey);
    pages.push(page);
  }

  // Review rows: one per (name key, reason, link); a name that already has a page is a duplicate.
  const review: PlannedReview[] = [];
  const reviewKeys = new Map<string, PlannedReview>();
  for (const { row: r, reason, careersUrl } of reviews.sort((a, b) => a.row.index - b.row.index)) {
    if (pageNameKeys.has(r.nameKey)) {
      duplicates++;
      continue;
    }
    const key = JSON.stringify([r.nameKey, reason, r.careers === null ? null : (pageKey(r.careers) ?? r.careers)]);
    const existing = reviewKeys.get(key);
    if (existing) {
      duplicates++;
      existing.rows.push(r.index);
      existing.off &&= r.off;
      absorb(existing, r);
      continue;
    }
    const entry: PlannedReview = {
      kind: 'review',
      ...fieldsOf(r),
      rowId: review.length,
      reason,
      rawUrl: (r.careers ?? r.website)?.slice(0, 2048) ?? null,
      careersUrl,
      off: r.off,
      rows: [r.index],
    };
    reviewKeys.set(key, entry);
    review.push(entry);
  }

  return { boards: [...boards.values()], pages, review, totalRows: rows.length, distinctLinks: links.size, duplicates };
}

/** Looks a planned entry up in the registry (company id, or null when new). */
export interface RegistryLookup {
  board(atsType: PolledAtsType, slug: string): number | null;
  /** A company whose stored careers URL has this {@link pageKey}. */
  page(key: string): number | null;
  /** The slug-less company with this name key. */
  employer(nameKey: string): number | null;
}

/** The registry company a planned entry merges into, or null when it is new. */
export function knownId(e: PlannedEntry, lookup: RegistryLookup): number | null {
  if (e.kind === 'board') return lookup.board(e.atsType, e.boardSlug);
  // A shared link belongs to many companies: match it by name key, never by the URL alone, or every
  // ticked row would merge into the first company with that link (B5-A03). A same-name slug-less
  // company is the same company whatever its link (its name key is unique among slug-less rows).
  if (e.kind === 'review' && e.reason === 'shared_link') return lookup.employer(e.nameKey);
  const byUrl = e.careersUrl === null ? null : lookup.page(pageKey(e.careersUrl) ?? e.careersUrl);
  return byUrl ?? lookup.employer(e.nameKey);
}

export interface PreviewParts {
  counts: ImportCounts;
  reviewRows: ImportReviewRow[];
  offRows: number;
  offSample: ImportOffRow[];
}

/** The preview counts and rows of a plan (`alreadyKnown`: planned entries that are already in the registry). */
export function previewOf(plan: ImportPlan, lookup: RegistryLookup): PreviewParts {
  const board = Object.fromEntries(ATS_TYPES.map((a) => [a, 0])) as Record<AtsType, number>;
  for (const b of plan.boards) board[b.atsType]++;
  let alreadyKnown = 0;
  let offRows = 0;
  const offSample: ImportOffRow[] = [];
  for (const e of [...plan.boards, ...plan.pages]) {
    if (knownId(e, lookup) !== null) alreadyKnown++;
    if (e.off) {
      offRows++;
      if (offSample.length < IMPORT_MAX_OFF_SAMPLE) {
        offSample.push({ rowId: e.rows[0]!, name: e.name, province: e.province, url: e.careersUrl });
      }
    }
  }
  for (const r of plan.review) if (knownId(r, lookup) !== null) alreadyKnown++;
  const reviewRows: ImportReviewRow[] = plan.review.slice(0, IMPORT_MAX_REVIEW_ROWS).map((r) => ({
    rowId: r.rowId,
    name: r.name,
    province: r.province,
    url: r.rawUrl,
    reason: r.reason,
    plannedMode: 'page',
    plannedAts: 'other',
  }));
  return {
    counts: { board, page: plan.pages.length, needsReview: plan.review.length, off: offRows, duplicates: plan.duplicates, alreadyKnown },
    reviewRows,
    offRows,
    offSample,
  };
}
