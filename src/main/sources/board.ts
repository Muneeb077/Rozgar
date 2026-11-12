import { z } from 'zod';
import { BoardSlugSchema, type RawJob, type SourceContext } from '../../shared/contracts';
import {
  classifyStatus,
  classifyThrown,
  emptyReport,
  makeError,
  runPool,
  safeTarget,
  type ConditionalValidators,
  type SourceFetchReport,
  type TargetResult,
} from './core';

/** A public board to poll. `companyName` is needed for Lever/Ashby, whose APIs do not name the company. */
export interface BoardRef {
  slug: string;
  companyName?: string | null;
}

export interface BoardSourceOptions {
  slugs: readonly (string | BoardRef)[];
  /** Validators stored from the previous run, keyed by (lower-case) slug. */
  validators?: Readonly<Record<string, ConditionalValidators | undefined>>;
  /** Boards fetched in parallel (default 4; the HttpClient still applies its per-host limits). */
  concurrency?: number;
  /** Per-request timeout passed to the HttpClient (default 30 s). */
  timeoutMs?: number;
  /** Postings kept per board (default 2000); the rest are ignored. */
  maxPostingsPerBoard?: number;
}

/** What board adapters put in `RawJob.payload`: the posting plus the board it came from. */
export interface BoardPayload {
  board: { slug: string; companyName: string | null };
  posting: unknown;
}

export const BoardPayloadSchema = z.object({
  board: z.object({ slug: BoardSlugSchema, companyName: z.string().max(300).nullable() }),
  posting: z.unknown(),
});

export interface BoardSpec {
  source: 'greenhouse' | 'lever' | 'ashby';
  url(slug: string): string;
  /** Postings array from the response body, or null when the body is not the documented shape. */
  postings(body: unknown): unknown[] | null;
  /** The posting's id, or null to skip a posting that cannot be identified (or is unlisted). */
  externalId(posting: unknown): string | null;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BOARDS = 10_000;

interface ResolvedBoard {
  slug: string;
  companyName: string | null;
}

/** Validates and de-duplicates the slug list; invalid entries become `invalid_input` errors. */
function resolveBoards(spec: BoardSpec, slugs: BoardSourceOptions['slugs'], report: SourceFetchReport): ResolvedBoard[] {
  const seen = new Set<string>();
  const boards: ResolvedBoard[] = [];
  for (const entry of slugs.slice(0, MAX_BOARDS)) {
    const rawSlug: unknown = typeof entry === 'string' ? entry : (entry as Partial<BoardRef> | null)?.slug;
    const parsed = BoardSlugSchema.safeParse(rawSlug);
    if (!parsed.success) {
      report.errors.push(
        makeError(spec.source, safeTarget(rawSlug), { kind: 'invalid_input', retryable: false, retryAfterSeconds: null, message: 'invalid board slug' }, null),
      );
      continue;
    }
    if (seen.has(parsed.data)) continue;
    seen.add(parsed.data);
    const name = typeof entry === 'string' ? null : entry.companyName;
    boards.push({ slug: parsed.data, companyName: typeof name === 'string' && name.trim() !== '' ? name.trim().slice(0, 300) : null });
  }
  return boards;
}

/**
 * Fetches every board with conditional requests and per-board error isolation. A 429 stops the source
 * for the rest of the run (remaining boards are `skipped`), because the whole host is limiting us.
 */
export async function fetchBoards(spec: BoardSpec, options: BoardSourceOptions, ctx: SourceContext): Promise<SourceFetchReport> {
  const report = emptyReport(spec.source);
  const boards = resolveBoards(spec, options.slugs, report);
  const maxPostings = Math.max(1, options.maxPostingsPerBoard ?? 2000);
  let stop = false;
  const results = new Map<string, TargetResult>();

  await runPool(
    boards,
    options.concurrency ?? 4,
    async (board) => {
      const result: TargetResult = { target: board.slug, outcome: 'skipped', postings: 0, requests: 0, validators: null };
      results.set(board.slug, result);
      if (ctx.signal.aborted) {
        report.cancelled = true;
        return;
      }
      const previous = options.validators?.[board.slug];
      const headers: Record<string, string> = { accept: 'application/json' };
      if (previous?.etag) headers['if-none-match'] = previous.etag;
      if (previous?.lastModified) headers['if-modified-since'] = previous.lastModified;

      let res;
      try {
        result.requests++;
        report.requests++;
        res = await ctx.http.getJson(spec.url(board.slug), {
          headers,
          signal: ctx.signal,
          timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        });
      } catch (err) {
        const problem = classifyThrown(err, ctx.signal);
        if (problem.kind === 'cancelled') {
          report.cancelled = true;
          result.outcome = 'skipped';
          return;
        }
        result.outcome = 'failed';
        report.errors.push(makeError(spec.source, board.slug, problem, null));
        return;
      }

      const validators = pickValidators(res.headers);
      if (res.status === 304) {
        result.outcome = 'not_modified';
        result.validators = validators ?? previous ?? null;
        return;
      }
      if (res.status < 200 || res.status > 299) {
        const problem = classifyStatus(res, ctx.now());
        result.outcome = 'failed';
        report.errors.push(makeError(spec.source, board.slug, problem, res.status));
        if (problem.kind === 'rate_limited') stop = true;
        return;
      }
      const postings = spec.postings(res.body);
      if (postings === null) {
        result.outcome = 'failed';
        report.errors.push(
          makeError(spec.source, board.slug, { kind: 'invalid_response', retryable: true, retryAfterSeconds: null, message: 'response is not a job board' }, res.status),
        );
        return;
      }
      const fetchedAt = ctx.now().toISOString();
      const seenIds = new Set<string>();
      for (const posting of postings.slice(0, maxPostings)) {
        const externalId = spec.externalId(posting);
        if (externalId === null || seenIds.has(externalId)) continue;
        seenIds.add(externalId);
        const payload: BoardPayload = { board: { slug: board.slug, companyName: board.companyName }, posting };
        const raw: RawJob<BoardPayload> = { source: spec.source, externalId, boardSlug: board.slug, fetchedAt, payload };
        report.jobs.push(raw);
        result.postings++;
      }
      result.outcome = 'ok';
      result.validators = validators;
    },
    () => stop || ctx.signal.aborted,
  );

  if (ctx.signal.aborted) report.cancelled = true;
  // Boards never started (rate limited or cancelled) are reported as skipped, in input order.
  report.targets = boards.map(
    (b) => results.get(b.slug) ?? { target: b.slug, outcome: 'skipped', postings: 0, requests: 0, validators: null },
  );
  return report;
}

function pickValidators(headers: Readonly<Record<string, string>>): ConditionalValidators | null {
  const v: ConditionalValidators = {};
  const etag = headers['etag'];
  const lastModified = headers['last-modified'];
  if (etag && etag.length <= 512) v.etag = etag;
  if (lastModified && lastModified.length <= 100) v.lastModified = lastModified;
  return v.etag || v.lastModified ? v : null;
}

/** `pointclickcare` -> `Pointclickcare`; used only when the registry gave no company name. */
export function companyNameFromSlug(slug: string): string {
  return slug
    .split(/[-_.]+/)
    .filter((p) => p !== '')
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
}

/** Coerces an id field (number or string) to a bounded string id, or null. */
export function idString(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.trim() !== '' && value.length <= 200) return value.trim();
  return null;
}

/** An array whose elements are plain objects (non-objects are dropped by the caller's zod parse). */
export function isRecordArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}
