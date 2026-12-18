import { z } from 'zod';
import { BOARD_API_HOSTS, boardApiHost, type Job, type RawJob } from '../../shared/contracts';
import { assembleJob } from '../pipeline/normalize';
import {
  apiBoardCompanyName,
  ApiBoardPayloadSchema,
  apiBoardSource,
  urlOnHost,
  type ApiBoardOptions,
  type ApiBoardSpec,
} from './board';
import { isRecord, type ReportingJobSource } from './core';

/**
 * Workable public widget API (no key): `GET apply.workable.com/api/v1/widget/accounts/{account}?details=true`
 * -> `{ name, description, jobs: [job] }`, every job with its HTML `description` (one request per
 * board, no paging). The posting page is the job's `url`/`shortlink`, else
 * `https://apply.workable.com/{account}/j/{shortcode}/`. Prepare-only: never filled.
 */
export const WORKABLE_API = `https://${BOARD_API_HOSTS.workable}/api/v1/widget/accounts`;

const SHORTCODE_RE = /^[A-Za-z0-9_-]{1,64}$/;
const str = z.string().max(2_000_000).nullish();

export const WorkableJobSchema = z.object({
  shortcode: z.string().regex(SHORTCODE_RE),
  title: z.string().max(1000),
  url: str,
  shortlink: str,
  application_url: str,
  city: str,
  state: str,
  country: str,
  telecommuting: z.boolean().nullish(),
  workplace_type: str,
  locations: z
    .array(z.object({ city: str, region: str, country: str, countryCode: str, hidden: z.boolean().nullish() }))
    .max(100)
    .nullish(),
  department: str,
  description: str,
  requirements: str,
  benefits: str,
  published_on: str,
  created_at: str,
});

function shortcode(p: unknown): string | null {
  if (!isRecord(p)) return null;
  const c = p.shortcode;
  return typeof c === 'string' && SHORTCODE_RE.test(c) ? c : null;
}

export const workableSpec: ApiBoardSpec = {
  source: 'workable',
  resolve: (slug) => (boardApiHost('workable', slug) === null ? null : { host: BOARD_API_HOSTS.workable, ref: null }),
  listRequest: (t) => ({ method: 'GET', url: `${WORKABLE_API}/${encodeURIComponent(t.slug)}?details=true` }),
  pageSize: null,
  parseList: (body) => {
    if (!isRecord(body) || !Array.isArray(body.jobs)) return null;
    return { postings: body.jobs, total: null, companyName: typeof body.name === 'string' ? body.name : null };
  },
  externalId: shortcode,
  normalize: (raw) => normalizeWorkable(raw),
  minIntervalMs: 250,
  perCompanyHost: false,
};

export function createWorkableSource(options: ApiBoardOptions): ReportingJobSource {
  return apiBoardSource(workableSpec, options);
}

const place = (...parts: Array<string | null | undefined>) =>
  parts.filter((x): x is string => typeof x === 'string' && x.trim() !== '').join(', ');

export function normalizeWorkable(raw: RawJob): Job | null {
  if (raw.source !== 'workable') return null;
  const payload = ApiBoardPayloadSchema.safeParse(raw.payload);
  if (!payload.success) return null;
  const p = WorkableJobSchema.safeParse(payload.data.posting);
  if (!p.success) return null;
  const w = p.data;
  const board = payload.data.board;
  const hosts = [BOARD_API_HOSTS.workable, `${board.slug}.workable.com`];
  const fallback = `https://${BOARD_API_HOSTS.workable}/${encodeURIComponent(board.slug)}/j/${encodeURIComponent(w.shortcode)}/`;
  const url = urlOnHost(w.url, hosts) ?? urlOnHost(w.shortlink, hosts) ?? fallback;
  const listed = (w.locations ?? []).filter((l) => l.hidden !== true).map((l) => place(l.city, l.region, l.country));
  const html = [w.description ?? '', w.requirements ? `<h3>Requirements</h3>${w.requirements}` : '', w.benefits ? `<h3>Benefits</h3>${w.benefits}` : '']
    .filter((s) => s !== '')
    .join('\n');
  const remote = w.telecommuting === true || /remote/i.test(w.workplace_type ?? '');
  return assembleJob({
    source: 'workable',
    externalId: raw.externalId,
    url,
    applyUrl: urlOnHost(w.application_url, hosts) ?? url,
    atsType: 'workable',
    companyName: apiBoardCompanyName(board),
    boardSlug: board.slug,
    title: w.title,
    locations: [place(w.city, w.state, w.country), ...listed],
    locationHints: {
      country: w.country ?? w.locations?.[0]?.countryCode ?? null,
      workplace: remote ? 'remote' : /hybrid/i.test(w.workplace_type ?? '') ? 'hybrid' : null,
    },
    descriptionHtml: html === '' ? null : html,
    department: w.department ?? null,
    postedAt: w.published_on ?? w.created_at ?? null,
  });
}
