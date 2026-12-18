import { z } from 'zod';
import { BOARD_API_HOSTS, smartRecruitersBoard, type Job, type RawJob } from '../../shared/contracts';
import { assembleJob } from '../pipeline/normalize';
import {
  apiBoardCompanyName,
  ApiBoardPayloadSchema,
  apiBoardSource,
  countField,
  urlOnHost,
  type ApiBoardOptions,
  type ApiBoardSpec,
} from './board';
import { isRecord, type ReportingJobSource } from './core';

/**
 * SmartRecruiters Posting API (public, no key):
 * - list:   `GET api.smartrecruiters.com/v1/companies/{company}/postings?limit=100&offset=N`
 *           -> `{ offset, limit, totalFound, content: [posting] }`
 * - detail: `GET .../postings/{id}` -> the posting plus `jobAd.sections.*.{title,text}` (HTML).
 * The posting page is `https://jobs.smartrecruiters.com/{company}/{id}`. Prepare-only: never filled.
 */
export const SMARTRECRUITERS_API = `https://${BOARD_API_HOSTS.smartrecruiters}/v1/companies`;
export const SMARTRECRUITERS_JOBS_HOST = 'jobs.smartrecruiters.com';

const PAGE_SIZE = 100;
const POSTING_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const str = z.string().max(2_000_000).nullish();
const label = z.object({ label: str }).nullish();

export const SmartRecruitersLocationSchema = z
  .object({
    city: str,
    region: str,
    country: str,
    fullLocation: str,
    remote: z.boolean().nullish(),
    hybrid: z.boolean().nullish(),
  })
  .nullish();

/** List entry fields Rozgar reads (everything else ignored). */
export const SmartRecruitersPostingSchema = z.object({
  id: z.string().regex(POSTING_ID_RE),
  name: z.string().max(1000),
  releasedDate: str,
  location: SmartRecruitersLocationSchema,
  department: label,
  function: label,
  company: z.object({ name: str, identifier: str }).nullish(),
  language: z.object({ code: str }).nullish(),
});

const SectionSchema = z.object({ title: str, text: str }).nullish();

/** Detail fields Rozgar reads. */
export const SmartRecruitersDetailSchema = z.object({
  name: str,
  location: SmartRecruitersLocationSchema,
  releasedDate: str,
  applyUrl: str,
  postingUrl: str,
  jobAd: z
    .object({
      sections: z
        .object({
          companyDescription: SectionSchema,
          jobDescription: SectionSchema,
          qualifications: SectionSchema,
          additionalInformation: SectionSchema,
        })
        .nullish(),
    })
    .nullish(),
});

function postingId(p: unknown): string | null {
  if (!isRecord(p)) return null;
  const id = p.id;
  return typeof id === 'string' && POSTING_ID_RE.test(id) ? id : null;
}

export const smartRecruitersSpec: ApiBoardSpec = {
  source: 'smartrecruiters',
  resolve: (slug, ref) => {
    const identity = smartRecruitersBoard(ref ?? slug);
    return identity !== null && identity.boardSlug === slug ? { host: BOARD_API_HOSTS.smartrecruiters, ref: identity.boardRef } : null;
  },
  listRequest: (t, offset) => ({
    method: 'GET',
    url: `${SMARTRECRUITERS_API}/${encodeURIComponent(t.ref ?? t.slug)}/postings?limit=${PAGE_SIZE}&offset=${offset}`,
  }),
  pageSize: PAGE_SIZE,
  parseList: (body) => {
    if (!isRecord(body) || !Array.isArray(body.content)) return null;
    return { postings: body.content, total: countField(body.totalFound) };
  },
  externalId: postingId,
  detailRequest: (t, _posting, id) => ({
    method: 'GET',
    url: `${SMARTRECRUITERS_API}/${encodeURIComponent(t.ref ?? t.slug)}/postings/${encodeURIComponent(id)}`,
  }),
  parseDetail: (body) => (isRecord(body) && SmartRecruitersDetailSchema.safeParse(body).success ? body : null),
  normalize: (raw) => normalizeSmartRecruiters(raw),
  minIntervalMs: 250,
  perCompanyHost: false,
};

export function createSmartRecruitersSource(options: ApiBoardOptions): ReportingJobSource {
  return apiBoardSource(smartRecruitersSpec, options);
}

export function normalizeSmartRecruiters(raw: RawJob): Job | null {
  if (raw.source !== 'smartrecruiters') return null;
  const payload = ApiBoardPayloadSchema.safeParse(raw.payload);
  if (!payload.success) return null;
  const p = SmartRecruitersPostingSchema.safeParse(payload.data.posting);
  if (!p.success) return null;
  const s = p.data;
  const detailParsed = payload.data.detail === undefined ? null : SmartRecruitersDetailSchema.safeParse(payload.data.detail);
  const d = detailParsed?.success ? detailParsed.data : null;
  const board = payload.data.board;
  const company = board.ref ?? board.slug;

  // The detail's location wins field by field; the list fills what it leaves out.
  const loc = { ...(s.location ?? {}), ...(d?.location ?? {}) };
  const place = [loc?.city, loc?.region].filter((x): x is string => typeof x === 'string' && x.trim() !== '').join(', ');
  const sections = d?.jobAd?.sections;
  const html = sections
    ? [sections.companyDescription, sections.jobDescription, sections.qualifications, sections.additionalInformation]
        .filter((sec) => sec && (sec.text ?? '') !== '')
        .map((sec) => `${sec!.title ? `<h3>${sec!.title}</h3>` : ''}${sec!.text ?? ''}`)
        .join('\n')
    : '';
  const url = `https://${SMARTRECRUITERS_JOBS_HOST}/${encodeURIComponent(company)}/${encodeURIComponent(s.id)}`;
  const job = assembleJob({
    source: 'smartrecruiters',
    externalId: raw.externalId,
    url: urlOnHost(d?.postingUrl, [SMARTRECRUITERS_JOBS_HOST]) ?? url,
    applyUrl: urlOnHost(d?.applyUrl, [SMARTRECRUITERS_JOBS_HOST]) ?? url,
    atsType: 'smartrecruiters',
    companyName: apiBoardCompanyName({ ...board, apiCompanyName: board.apiCompanyName ?? s.company?.name ?? null }),
    boardSlug: board.slug,
    title: d?.name ?? s.name,
    locations: [loc?.fullLocation ?? (place === '' ? null : place)],
    locationHints: {
      country: loc?.country ?? null,
      workplace: loc?.remote === true ? 'remote' : loc?.hybrid === true ? 'hybrid' : null,
    },
    descriptionHtml: html === '' ? null : html,
    department: s.department?.label ?? s.function?.label ?? null,
    postedAt: d?.releasedDate ?? s.releasedDate ?? null,
  });
  // SmartRecruiters tags each posting with its language: a French posting stays French even when the
  // text alone (a short title, no description yet) does not say.
  const code = s.language?.code?.toLowerCase() ?? '';
  if (job && code.startsWith('fr') && job.lang === 'unknown') return { ...job, lang: 'fr' };
  return job;
}
