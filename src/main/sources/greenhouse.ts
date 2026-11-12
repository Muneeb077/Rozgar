import { z } from 'zod';
import type { Job, RawJob, SourceContext } from '../../shared/contracts';
import { assembleJob } from '../pipeline/normalize';
import {
  BoardPayloadSchema,
  companyNameFromSlug,
  fetchBoards,
  idString,
  isRecordArray,
  type BoardSourceOptions,
  type BoardSpec,
} from './board';
import type { ReportingJobSource } from './core';

/** Greenhouse Job Board API: `GET boards-api.greenhouse.io/v1/boards/{slug}/jobs?content=true`. */
export const GREENHOUSE_API = 'https://boards-api.greenhouse.io/v1/boards';

const str = z.string().max(2_000_000).nullish();

/** The fields Rozgar reads; everything else in the posting is ignored. `content` is entity-escaped HTML. */
export const GreenhousePostingSchema = z.object({
  id: z.union([z.number(), z.string()]),
  title: z.string().max(1000),
  absolute_url: z.string().max(4096),
  location: z.object({ name: str }).nullish(),
  content: str,
  company_name: str,
  first_published: str,
  updated_at: str,
  departments: z.array(z.object({ name: str })).max(100).nullish(),
  offices: z.array(z.object({ name: str, location: str })).max(100).nullish(),
});

const spec: BoardSpec = {
  source: 'greenhouse',
  url: (slug) => `${GREENHOUSE_API}/${encodeURIComponent(slug)}/jobs?content=true`,
  postings: (body) => {
    if (typeof body !== 'object' || body === null || !('jobs' in body)) return null;
    const jobs = body.jobs;
    return isRecordArray(jobs) ? jobs : null;
  },
  externalId: (p) => idString((p as { id?: unknown } | null)?.id),
};

export function createGreenhouseSource(options: BoardSourceOptions): ReportingJobSource {
  const fetchWithReport = (ctx: SourceContext) => fetchBoards(spec, options, ctx);
  return {
    id: 'greenhouse',
    fetchWithReport,
    fetchJobs: async (ctx) => (await fetchWithReport(ctx)).jobs,
    normalize: normalizeGreenhouse,
  };
}

export function normalizeGreenhouse(raw: RawJob): Job | null {
  if (raw.source !== 'greenhouse') return null;
  const payload = BoardPayloadSchema.safeParse(raw.payload);
  if (!payload.success) return null;
  const p = GreenhousePostingSchema.safeParse(payload.data.posting);
  if (!p.success) return null;
  const g = p.data;
  const primary = g.location?.name ?? null;
  const offices = (g.offices ?? []).map((o) => o.location ?? o.name);
  return assembleJob({
    source: 'greenhouse',
    externalId: raw.externalId,
    url: g.absolute_url,
    applyUrl: g.absolute_url,
    atsType: 'greenhouse',
    companyName: g.company_name ?? payload.data.board.companyName ?? companyNameFromSlug(payload.data.board.slug),
    boardSlug: payload.data.board.slug,
    title: g.title,
    // Offices only fill in when the posting has no location of its own.
    locations: primary && primary.trim() !== '' ? [primary] : offices,
    descriptionHtml: g.content ?? null,
    department: g.departments?.[0]?.name ?? null,
    postedAt: g.first_published ?? g.updated_at ?? null,
  });
}
