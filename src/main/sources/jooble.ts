import { z } from 'zod';
import type { Job, RawJob, SourceContext } from '../../shared/contracts';
import { htmlToText } from '../pipeline/html';
import { assembleJob, extractApplyEmail } from '../pipeline/normalize';
import { cleanTerm, clampInt, fetchPaged, type PagedSpec } from './aggregator';
import { idString } from './board';
import { detectAtsType, detectBoard } from './board-slug';
import { makeError, type ReportingJobSource, type SourceError } from './core';

/**
 * Jooble REST API: `POST jooble.org/api/{key}` with `{ keywords, location, page }` ->
 * `{ totalCount, jobs: [{ id, title, location, snippet, salary, source, type, link, company, updated }] }`.
 * The key is part of the URL path, so it is redacted from every message. Optional backup source.
 */
export const JOOBLE_API = 'https://jooble.org/api';

export interface JoobleSearch {
  keywords: string;
  /** Defaults to `Canada`; non-Canadian results are dropped by `normalize` anyway. */
  location?: string;
  /** Radius in km (Jooble accepts 0, 8, 16, 26, 40, 80). */
  radius?: number;
  label?: string;
}

export interface JoobleSourceOptions {
  apiKey: string;
  searches: readonly JoobleSearch[];
  /** Results per page (`ResultOnPage`, default 20). */
  resultsPerPage?: number;
  maxPagesPerSearch?: number;
  /** Hard cap on requests this run (default 10). */
  maxRequests?: number;
  timeoutMs?: number;
}

const str = z.string().max(2_000_000).nullish();

export const JoobleJobSchema = z.object({
  id: z.union([z.string(), z.number()]),
  title: z.string().max(1000),
  location: str,
  snippet: str,
  link: z.string().max(4096),
  company: str,
  updated: str,
  type: str,
  source: str,
});

const PageSchema = z.object({
  totalCount: z.number().nullish(),
  jobs: z.array(z.unknown()),
});

const KEY_RE = /^[A-Za-z0-9-]{8,200}$/;

export function createJoobleSource(options: JoobleSourceOptions): ReportingJobSource {
  const perPage = clampInt(options.resultsPerPage, 1, 100, 20);
  const preflight: SourceError[] = [];
  if (!KEY_RE.test(options.apiKey ?? '')) {
    preflight.push(
      makeError('jooble', 'credentials', { kind: 'invalid_input', retryable: false, retryAfterSeconds: null, message: 'Jooble API key missing or malformed' }, null),
    );
  }
  const spec: PagedSpec<JoobleSearch> = {
    source: 'jooble',
    secrets: [options.apiKey ?? ''],
    label: (s, i) => cleanTerm(s.label, 100) ?? ([cleanTerm(s.keywords, 50), cleanTerm(s.location, 50)].filter(Boolean).join(' @ ') || `search ${i + 1}`),
    request: (s, page, ctx: SourceContext) => {
      const body: Record<string, string> = {
        keywords: cleanTerm(s.keywords) ?? '',
        location: cleanTerm(s.location) ?? 'Canada',
        page: String(page),
        ResultOnPage: String(perPage),
      };
      if (s.radius !== undefined) body.radius = String(clampInt(s.radius, 0, 80, 40));
      return ctx.http.postJson(`${JOOBLE_API}/${encodeURIComponent(options.apiKey)}`, body, {
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        signal: ctx.signal,
        timeoutMs: options.timeoutMs ?? 30_000,
      });
    },
    parse: (body, page) => {
      const p = PageSchema.safeParse(body);
      if (!p.success) return null;
      const postings = p.data.jobs.flatMap((j) => {
        const id = idString((j as { id?: unknown } | null)?.id);
        return id === null ? [] : [{ externalId: id, payload: j }];
      });
      const total = p.data.totalCount ?? null;
      const last = p.data.jobs.length === 0 || p.data.jobs.length < perPage || (total !== null && page * perPage >= total);
      return { postings, last };
    },
  };
  const fetchWithReport = (ctx: SourceContext) =>
    fetchPaged(
      spec,
      options.searches ?? [],
      { maxPagesPerSearch: clampInt(options.maxPagesPerSearch, 1, 20, 3), maxRequests: clampInt(options.maxRequests, 0, 1000, 10) },
      ctx,
      preflight,
    );
  return {
    id: 'jooble',
    fetchWithReport,
    fetchJobs: async (ctx) => (await fetchWithReport(ctx)).jobs,
    normalize: normalizeJooble,
  };
}

export function normalizeJooble(raw: RawJob): Job | null {
  if (raw.source !== 'jooble') return null;
  const p = JoobleJobSchema.safeParse(raw.payload);
  if (!p.success) return null;
  const j = p.data;
  const text = htmlToText(j.snippet ?? '');
  return assembleJob({
    source: 'jooble',
    externalId: raw.externalId,
    url: j.link,
    applyUrl: j.link,
    applyEmail: extractApplyEmail(text),
    atsType: detectAtsType(j.link),
    companyName: j.company ?? null,
    boardSlug: detectBoard(j.link)?.slug ?? null,
    title: j.title,
    locations: [j.location],
    descriptionText: text,
    postedAt: j.updated ?? null,
  });
}
