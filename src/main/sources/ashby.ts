import { z } from 'zod';
import type { Job, RawJob, SourceContext } from '../../shared/contracts';
import { workplaceHint } from '../pipeline/location';
import { assembleJob } from '../pipeline/normalize';
import {
  BoardPayloadSchema,
  companyNameFromSlug,
  fetchBoards,
  idString,
  type BoardSourceOptions,
  type BoardSpec,
} from './board';
import type { ReportingJobSource } from './core';

/** Ashby public Job Posting API: `GET api.ashbyhq.com/posting-api/job-board/{slug}` -> `{ jobs: [...] }`. */
export const ASHBY_API = 'https://api.ashbyhq.com/posting-api/job-board';

const str = z.string().max(2_000_000).nullish();

export const AshbyPostingSchema = z.object({
  id: str,
  title: z.string().max(1000),
  jobUrl: z.string().max(4096),
  applyUrl: str,
  location: str,
  secondaryLocations: z.array(z.object({ location: str })).max(100).nullish(),
  department: str,
  team: str,
  isListed: z.boolean().nullish(),
  isRemote: z.boolean().nullish(),
  workplaceType: str,
  address: z
    .object({
      postalAddress: z
        .object({ addressCountry: str, addressRegion: str, addressLocality: str })
        .nullish(),
    })
    .nullish(),
  descriptionHtml: str,
  descriptionPlain: str,
  publishedAt: str,
});

/** Ashby ids are UUIDs; fall back to the last path segment of `jobUrl`. Unlisted postings are skipped. */
function ashbyId(p: unknown): string | null {
  if (typeof p !== 'object' || p === null) return null;
  const rec = p as { id?: unknown; jobUrl?: unknown; isListed?: unknown };
  if (rec.isListed === false) return null;
  const id = idString(rec.id);
  if (id) return id;
  if (typeof rec.jobUrl !== 'string') return null;
  try {
    const last = new URL(rec.jobUrl).pathname.split('/').filter((s) => s !== '').pop();
    return idString(last);
  } catch {
    return null;
  }
}

const spec: BoardSpec = {
  source: 'ashby',
  url: (slug) => `${ASHBY_API}/${encodeURIComponent(slug)}`,
  postings: (body) => {
    if (typeof body !== 'object' || body === null || !('jobs' in body)) return null;
    const jobs = body.jobs;
    return Array.isArray(jobs) ? jobs : null;
  },
  externalId: ashbyId,
};

export function createAshbySource(options: BoardSourceOptions): ReportingJobSource {
  const fetchWithReport = (ctx: SourceContext) => fetchBoards(spec, options, ctx);
  return {
    id: 'ashby',
    fetchWithReport,
    fetchJobs: async (ctx) => (await fetchWithReport(ctx)).jobs,
    normalize: normalizeAshby,
  };
}

export function normalizeAshby(raw: RawJob): Job | null {
  if (raw.source !== 'ashby') return null;
  const payload = BoardPayloadSchema.safeParse(raw.payload);
  if (!payload.success) return null;
  const p = AshbyPostingSchema.safeParse(payload.data.posting);
  if (!p.success || p.data.isListed === false) return null;
  const a = p.data;
  const postal = a.address?.postalAddress;
  return assembleJob({
    source: 'ashby',
    externalId: raw.externalId,
    url: a.jobUrl,
    applyUrl: a.applyUrl ?? a.jobUrl,
    atsType: 'ashby',
    companyName: payload.data.board.companyName ?? companyNameFromSlug(payload.data.board.slug),
    boardSlug: payload.data.board.slug,
    title: a.title,
    locations: [a.location, ...(a.secondaryLocations ?? []).map((s) => s.location)],
    locationHints: {
      country: postal?.addressCountry ?? null,
      workplace: workplaceHint(a.workplaceType) ?? (a.isRemote === true ? 'remote' : null),
    },
    descriptionHtml: a.descriptionHtml ?? null,
    descriptionText: a.descriptionPlain ?? null,
    department: a.department ?? a.team ?? null,
    postedAt: a.publishedAt ?? null,
  });
}
