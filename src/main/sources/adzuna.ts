import { z } from 'zod';
import type { Job, RawJob, SourceContext } from '../../shared/contracts';
import { htmlToText } from '../pipeline/html';
import { assembleJob, extractApplyEmail } from '../pipeline/normalize';
import { cleanTerm, clampInt, fetchPaged, type PagedSpec } from './aggregator';
import { idString } from './board';
import { detectAtsType, detectBoard } from './board-slug';
import { makeError, type ReportingJobSource, type SourceError } from './core';

/**
 * Adzuna Canada search: `GET api.adzuna.com/v1/api/jobs/ca/search/{page}?app_id&app_key&...`.
 * Documented at developer.adzuna.com. The free tier is small (confirm the limits on the developer
 * portal), so the adapter has a hard request budget (`maxRequests`) the scheduler sets from its quota
 * counter, stops on 401/403/429, and pages only while pages are full.
 */
export const ADZUNA_API = 'https://api.adzuna.com/v1/api/jobs/ca/search';

export interface AdzunaSearch {
  /** Keywords, e.g. `software developer`. */
  what?: string;
  /** Place, e.g. `Toronto` or `Ontario`. */
  where?: string;
  /** Adzuna category tag, e.g. `it-jobs`, `sales-jobs`, `admin-jobs`. */
  category?: string;
  maxDaysOld?: number;
  /** Label for run history; defaults to `what @ where`. */
  label?: string;
}

export interface AdzunaSourceOptions {
  appId: string;
  appKey: string;
  searches: readonly AdzunaSearch[];
  /** Results per page (1–50, default 50). */
  resultsPerPage?: number;
  /** Pages per search (default 3). */
  maxPagesPerSearch?: number;
  /** Hard cap on requests this run (default 20) — set it from the remaining daily quota. */
  maxRequests?: number;
  timeoutMs?: number;
}

const str = z.string().max(2_000_000).nullish();

export const AdzunaResultSchema = z.object({
  id: z.union([z.string(), z.number()]),
  title: z.string().max(1000),
  description: str,
  redirect_url: z.string().max(4096),
  created: str,
  company: z.object({ display_name: str }).nullish(),
  location: z.object({ display_name: str, area: z.array(z.string().max(300)).max(10).nullish() }).nullish(),
  category: z.object({ label: str, tag: str }).nullish(),
});

const PageSchema = z.object({
  results: z.array(z.unknown()),
  count: z.number().nullish(),
});

const CREDENTIAL_RE = /^[A-Za-z0-9_-]{1,200}$/;

export function createAdzunaSource(options: AdzunaSourceOptions): ReportingJobSource {
  const perPage = clampInt(options.resultsPerPage, 1, 50, 50);
  const preflight: SourceError[] = [];
  if (!CREDENTIAL_RE.test(options.appId ?? '') || !CREDENTIAL_RE.test(options.appKey ?? '')) {
    preflight.push(
      makeError('adzuna', 'credentials', { kind: 'invalid_input', retryable: false, retryAfterSeconds: null, message: 'Adzuna app id / key missing or malformed' }, null),
    );
  }
  const spec: PagedSpec<AdzunaSearch> = {
    source: 'adzuna',
    secrets: [options.appKey ?? '', options.appId ?? ''],
    label: (s, i) => cleanTerm(s.label, 100) ?? ([cleanTerm(s.what, 50), cleanTerm(s.where, 50)].filter(Boolean).join(' @ ') || `search ${i + 1}`),
    request: (s, page, ctx: SourceContext) => {
      const q = new URLSearchParams({ app_id: options.appId, app_key: options.appKey, results_per_page: String(perPage) });
      const what = cleanTerm(s.what);
      const where = cleanTerm(s.where);
      const category = cleanTerm(s.category, 100);
      if (what) q.set('what', what);
      if (where) q.set('where', where);
      if (category) q.set('category', category);
      if (s.maxDaysOld !== undefined) q.set('max_days_old', String(clampInt(s.maxDaysOld, 1, 365, 30)));
      q.set('content-type', 'application/json');
      return ctx.http.getJson(`${ADZUNA_API}/${page}?${q.toString()}`, {
        headers: { accept: 'application/json' },
        signal: ctx.signal,
        timeoutMs: options.timeoutMs ?? 30_000,
      });
    },
    parse: (body, page) => {
      const p = PageSchema.safeParse(body);
      if (!p.success) return null;
      const postings = p.data.results.flatMap((r) => {
        const id = idString((r as { id?: unknown } | null)?.id);
        return id === null ? [] : [{ externalId: id, payload: r }];
      });
      const total = p.data.count ?? null;
      const last = p.data.results.length < perPage || (total !== null && page * perPage >= total);
      return { postings, last };
    },
    // Adzuna answers some quota failures with 200 + an exception body.
    quotaProblem: (res) => {
      const b = res.body as { exception?: unknown; display?: unknown } | null;
      if (b && typeof b.exception === 'string' && /limit|quota/i.test(b.exception)) return 'Adzuna quota exhausted';
      return null;
    },
  };
  const fetchWithReport = (ctx: SourceContext) =>
    fetchPaged(
      spec,
      options.searches ?? [],
      { maxPagesPerSearch: clampInt(options.maxPagesPerSearch, 1, 20, 3), maxRequests: clampInt(options.maxRequests, 0, 1000, 20) },
      ctx,
      preflight,
    );
  return {
    id: 'adzuna',
    fetchWithReport,
    fetchJobs: async (ctx) => (await fetchWithReport(ctx)).jobs,
    normalize: normalizeAdzuna,
  };
}

export function normalizeAdzuna(raw: RawJob): Job | null {
  if (raw.source !== 'adzuna') return null;
  const p = AdzunaResultSchema.safeParse(raw.payload);
  if (!p.success) return null;
  const a = p.data;
  const area = (a.location?.area ?? []).slice().reverse().join(', ');
  const board = detectBoard(a.redirect_url);
  const text = htmlToText(a.description ?? '');
  return assembleJob({
    source: 'adzuna',
    externalId: raw.externalId,
    url: a.redirect_url,
    applyUrl: a.redirect_url,
    applyEmail: extractApplyEmail(text),
    atsType: detectAtsType(a.redirect_url),
    companyName: a.company?.display_name ?? null,
    boardSlug: board?.slug ?? null,
    title: a.title,
    locations: [a.location?.display_name, area],
    // The endpoint is Canada-only (`/jobs/ca/`).
    locationHints: { country: 'CA' },
    descriptionText: text,
    department: a.category?.label ?? null,
    postedAt: a.created ?? null,
  });
}
