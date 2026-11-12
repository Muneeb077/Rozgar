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

/** Lever Postings API: `GET api.lever.co/v0/postings/{slug}?mode=json` (a bare JSON array). */
export const LEVER_API = 'https://api.lever.co/v0/postings';

const str = z.string().max(2_000_000).nullish();

export const LeverPostingSchema = z.object({
  id: z.string().min(1).max(200),
  text: z.string().max(1000),
  hostedUrl: z.string().max(4096),
  applyUrl: str,
  categories: z
    .object({
      location: str,
      allLocations: z.array(z.string().max(1000)).max(100).nullish(),
      team: str,
      department: str,
      commitment: str,
    })
    .nullish(),
  country: str,
  workplaceType: str,
  description: str,
  descriptionPlain: str,
  lists: z.array(z.object({ text: str, content: str })).max(50).nullish(),
  additional: str,
  createdAt: z.number().nullish(),
});

const spec: BoardSpec = {
  source: 'lever',
  url: (slug) => `${LEVER_API}/${encodeURIComponent(slug)}?mode=json`,
  postings: (body) => (Array.isArray(body) ? body : null),
  externalId: (p) => idString((p as { id?: unknown } | null)?.id),
};

export function createLeverSource(options: BoardSourceOptions): ReportingJobSource {
  const fetchWithReport = (ctx: SourceContext) => fetchBoards(spec, options, ctx);
  return {
    id: 'lever',
    fetchWithReport,
    fetchJobs: async (ctx) => (await fetchWithReport(ctx)).jobs,
    normalize: normalizeLever,
  };
}

export function normalizeLever(raw: RawJob): Job | null {
  if (raw.source !== 'lever') return null;
  const payload = BoardPayloadSchema.safeParse(raw.payload);
  if (!payload.success) return null;
  const p = LeverPostingSchema.safeParse(payload.data.posting);
  if (!p.success) return null;
  const l = p.data;
  const cats = l.categories ?? {};
  // `description` holds the opening + body; requirements etc. live in `lists`, closing text in `additional`.
  const html = [
    l.description ?? '',
    ...(l.lists ?? []).map((list) => `<h3>${list.text ?? ''}</h3><ul>${list.content ?? ''}</ul>`),
    l.additional ?? '',
  ].join('\n');
  return assembleJob({
    source: 'lever',
    externalId: raw.externalId,
    url: l.hostedUrl,
    applyUrl: l.applyUrl ?? l.hostedUrl,
    atsType: 'lever',
    companyName: payload.data.board.companyName ?? companyNameFromSlug(payload.data.board.slug),
    boardSlug: payload.data.board.slug,
    title: l.text,
    locations: [cats.location, ...(cats.allLocations ?? [])],
    locationHints: { country: l.country ?? null, workplace: workplaceHint(l.workplaceType) },
    descriptionHtml: html.trim() === '' ? null : html,
    descriptionText: l.descriptionPlain ?? null,
    department: cats.department ?? cats.team ?? null,
    postedAt: l.createdAt ?? null,
  });
}
