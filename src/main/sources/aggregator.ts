import type { HttpResponse, RawJob, SourceContext } from '../../shared/contracts';
import {
  classifyStatus,
  classifyThrown,
  emptyReport,
  makeError,
  quotaFromHeaders,
  type SourceError,
  type SourceFetchReport,
  type TargetResult,
} from './core';

/**
 * Paged search runner for keyed aggregators (Adzuna, Jooble). Quota-aware: every request counts
 * against `maxRequests`, a 401/403 (bad key) or 429 (quota/rate limit) stops the whole source, and a
 * failing page only ends its own search. Credentials are never part of error messages.
 */

export interface PageResult {
  /** Postings on this page with their ids; postings without an id are dropped by the adapter. */
  postings: Array<{ externalId: string; payload: unknown }>;
  /** True when this was the last page (short page, or total reached). */
  last: boolean;
}

export interface PagedSpec<S> {
  source: 'adzuna' | 'jooble';
  /** Strings to redact from any message (API keys). */
  secrets: readonly string[];
  label(search: S, index: number): string;
  request(search: S, page: number, ctx: SourceContext): Promise<HttpResponse<unknown>>;
  /** Parses one page body; null when it is not the documented shape. */
  parse(body: unknown, page: number, search: S): PageResult | null;
  /** Some providers answer 200 with an error body when the quota is gone; return a problem to stop. */
  quotaProblem?(res: HttpResponse<unknown>): string | null;
}

export interface PagedOptions {
  maxPagesPerSearch: number;
  maxRequests: number;
}

export async function fetchPaged<S>(
  spec: PagedSpec<S>,
  searches: readonly S[],
  options: PagedOptions,
  ctx: SourceContext,
  preflightErrors: SourceError[] = [],
): Promise<SourceFetchReport> {
  const report = emptyReport(spec.source);
  report.errors.push(...preflightErrors);
  const seen = new Set<string>();
  let stopAll = preflightErrors.some((e) => e.kind === 'invalid_input' && e.target === 'credentials');

  for (const [index, search] of searches.entries()) {
    const target: TargetResult = { target: spec.label(search, index), outcome: 'skipped', postings: 0, requests: 0, validators: null };
    report.targets.push(target);
    if (stopAll) continue;
    if (ctx.signal.aborted) {
      report.cancelled = true;
      continue;
    }

    for (let page = 1; page <= options.maxPagesPerSearch; page++) {
      if (report.requests >= options.maxRequests) {
        report.budgetExhausted = true;
        stopAll = true;
        break;
      }
      if (ctx.signal.aborted) {
        report.cancelled = true;
        stopAll = true;
        break;
      }
      let res: HttpResponse<unknown>;
      try {
        report.requests++;
        target.requests++;
        res = await spec.request(search, page, ctx);
      } catch (err) {
        const problem = classifyThrown(err, ctx.signal, spec.secrets);
        if (problem.kind === 'cancelled') {
          report.cancelled = true;
          stopAll = true;
        } else {
          target.outcome = 'failed';
          report.errors.push(makeError(spec.source, target.target, problem, null));
        }
        break;
      }
      const quota = quotaFromHeaders(res.headers);
      if (quota !== null) report.quotaRemaining = quota;

      if (res.status < 200 || res.status > 299) {
        const problem = classifyStatus(res, ctx.now());
        target.outcome = 'failed';
        report.errors.push(makeError(spec.source, target.target, problem, res.status));
        if (problem.kind === 'auth' || problem.kind === 'rate_limited') {
          stopAll = true;
          if (problem.kind === 'rate_limited' && report.quotaRemaining === null) report.quotaRemaining = 0;
        }
        break;
      }
      const quotaMessage = spec.quotaProblem?.(res) ?? null;
      if (quotaMessage !== null) {
        target.outcome = 'failed';
        report.quotaRemaining = 0;
        report.errors.push(
          makeError(spec.source, target.target, { kind: 'quota_exhausted', retryable: true, retryAfterSeconds: null, message: quotaMessage }, res.status),
        );
        stopAll = true;
        break;
      }
      const parsed = spec.parse(res.body, page, search);
      if (parsed === null) {
        target.outcome = 'failed';
        report.errors.push(
          makeError(spec.source, target.target, { kind: 'invalid_response', retryable: true, retryAfterSeconds: null, message: 'unexpected response shape' }, res.status),
        );
        break;
      }
      const fetchedAt = ctx.now().toISOString();
      for (const posting of parsed.postings) {
        if (seen.has(posting.externalId)) continue;
        seen.add(posting.externalId);
        const raw: RawJob = { source: spec.source, externalId: posting.externalId, boardSlug: null, fetchedAt, payload: posting.payload };
        report.jobs.push(raw);
        target.postings++;
      }
      target.outcome = 'ok';
      if (parsed.last) break;
    }
  }
  return report;
}

/** Bounded, trimmed search term (query strings and bodies stay small and printable). */
export function cleanTerm(value: unknown, max = 200): string | undefined {
  if (typeof value !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex
  const v = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  return v === '' ? undefined : v;
}

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}
