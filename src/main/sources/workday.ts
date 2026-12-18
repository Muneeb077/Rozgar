import { z } from 'zod';
import { parseWorkdaySlug, type Job, type RawJob } from '../../shared/contracts';
import { workplaceHint } from '../pipeline/location';
import { assembleJob } from '../pipeline/normalize';
import {
  apiBoardCompanyName,
  ApiBoardPayloadSchema,
  apiBoardSource,
  countField,
  urlOnHost,
  type ApiBoardOptions,
  type ApiBoardSpec,
  type ApiBoardTarget,
} from './board';
import { isRecord, type ReportingJobSource } from './core';

/**
 * Workday candidate-experience (CXS) JSON API, the one the careers site itself calls (no key):
 * - list:   `POST https://{tenant}.wd{N}.myworkdayjobs.com/wday/cxs/{tenant}/{site}/jobs`
 *           body `{ appliedFacets: {}, limit: 20, offset: N, searchText: "" }`
 *           -> `{ total, jobPostings: [{ title, externalPath, locationsText, postedOn, bulletFields }] }`
 * - detail: `GET .../wday/cxs/{tenant}/{site}{externalPath}`
 *           -> `{ jobPostingInfo: { jobDescription, location, additionalLocations, startDate, country, ... } }`
 * The posting page is `https://{host}/{site}{externalPath}`. The host is per company: it comes only
 * from `parseWorkdaySlug` and is allowed for the discovery run only. Prepare-only: never filled.
 */
const PAGE_SIZE = 20;
/** `externalPath` is server data that becomes part of a URL: a plain absolute path, nothing else. */
const EXTERNAL_PATH_RE = /^\/job\/[A-Za-z0-9._~%!$&'()*+,;=:@/-]{1,300}$/;
/** `locationsText` like `2 Locations`: the real places are only in the detail. */
const MANY_LOCATIONS_RE = /^\s*\d+\s+locations?\s*$/i;
const str = z.string().max(2_000_000).nullish();

export function isSafeExternalPath(path: unknown): path is string {
  if (typeof path !== 'string' || !EXTERNAL_PATH_RE.test(path)) return false;
  // No dot segments (also percent-encoded), no empty segments, no backslashes.
  return !path.split('/').slice(1).some((seg) => seg === '' || /^(\.|%2e){1,2}$/i.test(seg)) && !/%2f|%5c/i.test(path);
}

export const WorkdayPostingSchema = z.object({
  title: z.string().max(1000),
  externalPath: z.string().max(400),
  locationsText: str,
  postedOn: str,
  bulletFields: z.array(z.string().max(1000)).max(20).nullish(),
});

export const WorkdayDetailSchema = z.object({
  jobPostingInfo: z.object({
    title: str,
    jobDescription: str,
    location: str,
    additionalLocations: z.array(z.string().max(1000)).max(100).nullish(),
    startDate: str,
    postedOn: str,
    remoteType: str,
    timeType: str,
    jobReqId: str,
    externalUrl: str,
    country: z.object({ descriptor: str }).nullish(),
  }),
  hiringOrganization: z.object({ name: str }).nullish(),
});

function target(slug: string, ref: string | null) {
  return parseWorkdaySlug(slug, ref);
}

/** `/wday/cxs/{tenant}/{site}` of a board; null when the board is not a valid Workday identity. */
function cxsBase(t: ApiBoardTarget): string | null {
  const w = target(t.slug, t.ref);
  if (w === null || w.host !== t.host) return null;
  return `https://${w.host}/wday/cxs/${encodeURIComponent(w.tenant)}/${encodeURIComponent(w.site)}`;
}

/** Builds a URL from validated parts and checks it stayed on the board's host and path. */
function onBoard(url: string, host: string, prefix: string): string | null {
  try {
    const u = new URL(url);
    return u.hostname === host && u.pathname.startsWith(prefix) && u.search === '' && u.hash === '' ? u.toString() : null;
  } catch {
    return null;
  }
}

export const workdaySpec: ApiBoardSpec = {
  source: 'workday',
  resolve: (slug, ref) => {
    const w = target(slug, ref);
    return w === null ? null : { host: w.host, ref: w.site };
  },
  listRequest: (t, offset) => ({
    method: 'POST',
    // `resolve` already validated the board, so `cxsBase` is non-null here; the fallback never matches a host.
    url: `${cxsBase(t) ?? 'https://invalid.invalid'}/jobs`,
    body: { appliedFacets: {}, limit: PAGE_SIZE, offset, searchText: '' },
  }),
  pageSize: PAGE_SIZE,
  parseList: (body) => {
    if (!isRecord(body) || !Array.isArray(body.jobPostings)) return null;
    const total = countField(body.total);
    // Some tenants answer `total: 0` on later pages; a first page with postings and total 0 is unknown.
    return { postings: body.jobPostings, total: total === 0 && body.jobPostings.length > 0 ? null : total };
  },
  externalId: (p) => (isRecord(p) && isSafeExternalPath(p.externalPath) ? p.externalPath : null),
  detailRequest: (t, _posting, externalPath) => {
    const base = cxsBase(t);
    if (base === null || !isSafeExternalPath(externalPath)) return null;
    const url = onBoard(`${base}${externalPath}`, t.host, new URL(base).pathname + '/job/');
    return url === null ? null : { method: 'GET', url };
  },
  parseDetail: (body) => (WorkdayDetailSchema.safeParse(body).success ? body : null),
  normalize: (raw) => normalizeWorkday(raw),
  minIntervalMs: 1000,
  perCompanyHost: true,
};

export function createWorkdaySource(options: ApiBoardOptions): ReportingJobSource {
  return apiBoardSource(workdaySpec, options);
}

export function normalizeWorkday(raw: RawJob): Job | null {
  if (raw.source !== 'workday') return null;
  const payload = ApiBoardPayloadSchema.safeParse(raw.payload);
  if (!payload.success) return null;
  const p = WorkdayPostingSchema.safeParse(payload.data.posting);
  if (!p.success || !isSafeExternalPath(p.data.externalPath)) return null;
  const board = payload.data.board;
  const w = target(board.slug, board.ref);
  if (w === null) return null;
  const detailParsed = payload.data.detail === undefined ? null : WorkdayDetailSchema.safeParse(payload.data.detail);
  const d = detailParsed?.success ? detailParsed.data.jobPostingInfo : null;
  const org = detailParsed?.success ? (detailParsed.data.hiringOrganization?.name ?? null) : null;

  const url = onBoard(`https://${w.host}/${encodeURIComponent(w.site)}${p.data.externalPath}`, w.host, `/${encodeURIComponent(w.site)}/job/`);
  const listText = p.data.locationsText ?? null;
  const locations = d
    ? [d.location, ...(d.additionalLocations ?? [])]
    : [listText !== null && !MANY_LOCATIONS_RE.test(listText) ? listText : null];
  return assembleJob({
    source: 'workday',
    externalId: raw.externalId,
    url,
    applyUrl: urlOnHost(d?.externalUrl, [w.host]) ?? url,
    atsType: 'workday',
    companyName: apiBoardCompanyName({ ...board, apiCompanyName: board.apiCompanyName ?? org }),
    boardSlug: board.slug,
    title: d?.title ?? p.data.title,
    locations,
    locationHints: { country: d?.country?.descriptor ?? null, workplace: workplaceHint(d?.remoteType) },
    descriptionHtml: d?.jobDescription ?? null,
    department: null,
    postedAt: d?.startDate ?? null,
  });
}
