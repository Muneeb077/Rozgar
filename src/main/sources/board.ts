import { z } from 'zod';
import { BoardSlugSchema, type HttpResponse, type Job, type RawJob, type SourceContext } from '../../shared/contracts';
import {
  abortableSleep,
  classifyStatus,
  classifyThrown,
  emptyReport,
  isRecord,
  makeError,
  runPool,
  safeTarget,
  type ConditionalValidators,
  type ReportingJobSource,
  type SourceError,
  type SourceFetchReport,
  type StatusProblem,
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

// ---------------------------------------------------------------------------------------------
// M5: paged API boards (SmartRecruiters, Workable, Recruitee, Workday)
// ---------------------------------------------------------------------------------------------

export type ApiBoardSource = 'smartrecruiters' | 'workable' | 'recruitee' | 'workday';

/** A registry board to poll: slug, original-case ref (Workday site, SmartRecruiters company) and name. */
export interface ApiBoardInput {
  slug: string;
  ref?: string | null;
  companyName?: string | null;
}

/** Detail requests left for this run; shared by every source of one discovery run. */
export interface DetailBudget {
  remaining: number;
}

export interface ApiBoardOptions {
  boards: readonly ApiBoardInput[];
  /**
   * External ids already stored, keyed by (lower-case) slug. Their details are never fetched again,
   * and they are not returned as jobs (so a stored description is never overwritten by list data).
   */
  knownIds?: Readonly<Record<string, ReadonlySet<string> | undefined>>;
  /**
   * Cheap pre-filter on a job normalized from list data only (no description). False = the posting
   * would be dropped anyway, so its detail is not fetched. Only used by sources with detail requests.
   */
  prefilter?: (job: Job) => boolean;
  /** Hosts polled in parallel (default 4). Requests to one host are always sequential. */
  concurrency?: number;
  timeoutMs?: number;
  /** Postings read per board (default 1000). */
  maxPostingsPerBoard?: number;
  /** Detail requests per board per run (default 60). */
  maxDetailsPerBoard?: number;
  /** Detail requests left for the whole run (default: a fresh budget of 600). */
  detailBudget?: DetailBudget;
  /** Minimum gap between two requests to one host (default: the source's own). */
  minIntervalMs?: number;
  /** Test seam for the pacing sleep. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export const API_BOARD_DEFAULTS = {
  maxPostingsPerBoard: 1000,
  maxDetailsPerBoard: 60,
  maxDetailsPerRun: 600,
  concurrency: 4,
} as const;

/** What M5 board adapters put in `RawJob.payload`: the board, the list entry and (when fetched) its detail. */
export interface ApiBoardPayload {
  board: { slug: string; ref: string | null; companyName: string | null; apiCompanyName: string | null };
  posting: unknown;
  detail?: unknown;
}

export const ApiBoardPayloadSchema = z.object({
  board: z.object({
    slug: BoardSlugSchema,
    ref: z.string().max(100).nullable(),
    companyName: z.string().max(300).nullable(),
    apiCompanyName: z.string().max(300).nullable(),
  }),
  posting: z.unknown(),
  detail: z.unknown().optional(),
});

/** A resolved board: its validated host plus what the spec needs to build URLs. */
export interface ApiBoardTarget {
  slug: string;
  ref: string | null;
  host: string;
  companyName: string | null;
}

export interface ApiRequest {
  method: 'GET' | 'POST';
  url: string;
  body?: unknown;
}

export interface ApiListPage {
  postings: unknown[];
  /** Total postings on the board, when the API says. */
  total: number | null;
  /** The company name the API gives, if any. */
  companyName?: string | null;
}

export interface ApiBoardSpec {
  source: ApiBoardSource;
  /** Validated host and ref of a board, or null when the slug/ref is not valid for this ATS. */
  resolve(slug: string, ref: string | null): { host: string; ref: string | null } | null;
  listRequest(target: ApiBoardTarget, offset: number): ApiRequest;
  /** Page size of the list endpoint; null = one request returns the whole board. */
  pageSize: number | null;
  parseList(body: unknown): ApiListPage | null;
  externalId(posting: unknown): string | null;
  /** Detail request of a posting (null: cannot be built safely, skip it). Absent = no detail calls. */
  detailRequest?(target: ApiBoardTarget, posting: unknown, externalId: string): ApiRequest | null;
  /** The detail body to keep, or null when it has the wrong shape. */
  parseDetail?(body: unknown): unknown;
  normalize(raw: RawJob): Job | null;
  /** Default minimum gap between two requests to one host. */
  minIntervalMs: number;
  /** One host per company (Recruitee, Workday): a 429 stops only that host, not the whole source. */
  perCompanyHost: boolean;
}

const NOT_FOUND_TEXT = /not.?found|does not exist|doesn't exist|no such|unknown (company|account)|invalid (company|account)/i;

/**
 * A 2xx body that is not a board but an explicit "no such account" error (e.g. `{"error":"Not found"}`).
 * Treated like a 404 so the board is archived.
 */
export function isNotFoundBody(body: unknown): boolean {
  if (!isRecord(body)) return false;
  for (const key of ['error', 'message', 'code', 'errorCode']) {
    const v = body[key];
    if (typeof v === 'string' && v.length <= 500 && NOT_FOUND_TEXT.test(v)) return true;
  }
  const errors = body.errors;
  if (Array.isArray(errors)) {
    return errors.slice(0, 10).some((e) => isRecord(e) && typeof e.message === 'string' && NOT_FOUND_TEXT.test(e.message.slice(0, 500)));
  }
  return false;
}

/** A finite, non-negative integer count from an API field, else null. */
export function countField(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10_000_000 ? value : null;
}

type CallResult = { ok: true; res: HttpResponse<unknown> } | { ok: false; problem: StatusProblem };

/**
 * Fetches M5 API boards: paged listing up to `total` or the posting cap, then (for sources with a
 * detail endpoint) one detail request per posting that is new, survives the cheap pre-filter, and
 * fits the per-board and per-run caps. Requests to one host are sequential and spaced by
 * `minIntervalMs`; a 429 stops the host (per-company hosts) or the whole source (shared hosts).
 */
export async function fetchApiBoards(spec: ApiBoardSpec, options: ApiBoardOptions, ctx: SourceContext): Promise<SourceFetchReport> {
  const report = emptyReport(spec.source);
  const maxPostings = Math.max(1, options.maxPostingsPerBoard ?? API_BOARD_DEFAULTS.maxPostingsPerBoard);
  const maxDetails = Math.max(0, options.maxDetailsPerBoard ?? API_BOARD_DEFAULTS.maxDetailsPerBoard);
  const budget = options.detailBudget ?? { remaining: API_BOARD_DEFAULTS.maxDetailsPerRun };
  const minInterval = Math.max(0, options.minIntervalMs ?? spec.minIntervalMs);
  const pause = options.sleep ?? abortableSleep;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  // Resolve and group the boards by host.
  const targets: ApiBoardTarget[] = [];
  const seen = new Set<string>();
  for (const entry of options.boards.slice(0, MAX_BOARDS)) {
    const rawSlug: unknown = (entry as Partial<ApiBoardInput> | null)?.slug;
    const rawRef: unknown = (entry as Partial<ApiBoardInput> | null)?.ref;
    const parsed = BoardSlugSchema.safeParse(rawSlug);
    const resolved = parsed.success ? spec.resolve(parsed.data, typeof rawRef === 'string' ? rawRef : null) : null;
    if (!parsed.success || resolved === null) {
      report.errors.push(
        makeError(spec.source, safeTarget(rawSlug), { kind: 'invalid_input', retryable: false, retryAfterSeconds: null, message: 'invalid board slug' }, null),
      );
      continue;
    }
    if (seen.has(parsed.data)) continue;
    seen.add(parsed.data);
    const name = entry.companyName;
    targets.push({
      slug: parsed.data,
      ref: resolved.ref,
      host: resolved.host,
      companyName: typeof name === 'string' && name.trim() !== '' ? name.trim().slice(0, 300) : null,
    });
  }
  const byHost = new Map<string, ApiBoardTarget[]>();
  for (const t of targets) byHost.set(t.host, [...(byHost.get(t.host) ?? []), t]);

  const results = new Map<string, TargetResult>();
  const stoppedHosts = new Set<string>();
  let stopAll = false;
  const lastAt = new Map<string, number>();

  const call = async (host: string, req: ApiRequest, result: TargetResult): Promise<CallResult> => {
    const last = lastAt.get(host);
    const wait = last === undefined ? 0 : last + minInterval - Date.now();
    try {
      if (wait > 0) await pause(wait, ctx.signal);
      result.requests++;
      report.requests++;
      const opts = { headers: { accept: 'application/json' }, signal: ctx.signal, timeoutMs };
      const res = req.method === 'POST' ? await ctx.http.postJson(req.url, req.body ?? {}, opts) : await ctx.http.getJson(req.url, opts);
      return { ok: true, res };
    } catch (err) {
      return { ok: false, problem: classifyThrown(err, ctx.signal) };
    } finally {
      lastAt.set(host, Date.now());
    }
  };

  const rateLimited = (host: string) => {
    if (spec.perCompanyHost) stoppedHosts.add(host);
    else stopAll = true;
  };
  const halted = (host: string) => stopAll || stoppedHosts.has(host) || ctx.signal.aborted;

  const pollBoard = async (target: ApiBoardTarget): Promise<void> => {
    const result: TargetResult = { target: target.slug, outcome: 'skipped', postings: 0, requests: 0, validators: null, listedIds: [], complete: false };
    results.set(target.slug, result);
    if (halted(target.host)) {
      if (ctx.signal.aborted) report.cancelled = true;
      return;
    }
    const fail = (problem: StatusProblem, status: number | null) => {
      result.outcome = 'failed';
      report.errors.push(makeError(spec.source, target.slug, problem, status));
    };

    // 1. Listing.
    const listed: Array<{ id: string; posting: unknown }> = [];
    const ids = new Set<string>();
    let apiCompanyName: string | null = null;
    let total: number | null = null;
    let offset = 0;
    let complete = false;
    const maxPages = spec.pageSize === null ? 1 : Math.ceil(maxPostings / spec.pageSize);
    for (let page = 0; page < maxPages; page++) {
      if (ctx.signal.aborted) {
        report.cancelled = true;
        return;
      }
      const r = await call(target.host, spec.listRequest(target, offset), result);
      if (!r.ok) {
        if (r.problem.kind === 'cancelled') {
          report.cancelled = true;
          return;
        }
        fail(r.problem, null);
        return;
      }
      const { res } = r;
      if (res.status < 200 || res.status > 299) {
        const problem = classifyStatus(res, ctx.now());
        fail(problem, res.status);
        if (problem.kind === 'rate_limited') rateLimited(target.host);
        return;
      }
      const parsed = spec.parseList(res.body);
      if (parsed === null) {
        if (page === 0 && isNotFoundBody(res.body)) {
          fail({ kind: 'not_found', retryable: false, retryAfterSeconds: null, message: 'the board says this account does not exist' }, res.status);
        } else {
          fail({ kind: 'invalid_response', retryable: true, retryAfterSeconds: null, message: 'response is not a job board' }, res.status);
        }
        return;
      }
      if (page === 0) {
        // Some APIs (Workday) only report the total on the first page.
        total = parsed.total;
        const name = parsed.companyName;
        apiCompanyName = typeof name === 'string' && name.trim() !== '' ? name.trim().slice(0, 300) : null;
      }
      let capped = false;
      for (const posting of parsed.postings) {
        if (listed.length >= maxPostings) {
          capped = true;
          break;
        }
        const id = spec.externalId(posting);
        if (id === null || ids.has(id)) continue;
        ids.add(id);
        listed.push({ id, posting });
      }
      const n = parsed.postings.length;
      offset += n;
      if (capped) break;
      if (spec.pageSize === null || n === 0 || n < spec.pageSize || (total !== null && offset >= total)) {
        complete = true;
        break;
      }
    }
    result.complete = complete;
    result.postings = listed.length;
    result.listedIds = listed.map((l) => l.id);
    result.outcome = 'ok';

    // 2. Jobs (and details for new postings).
    const fetchedAt = ctx.now().toISOString();
    const board = { slug: target.slug, ref: target.ref, companyName: target.companyName, apiCompanyName };
    const rawOf = (id: string, posting: unknown, detail?: unknown): RawJob<ApiBoardPayload> => ({
      source: spec.source,
      externalId: id,
      boardSlug: target.slug,
      fetchedAt,
      payload: detail === undefined ? { board, posting } : { board, posting, detail },
    });
    if (!spec.detailRequest) {
      for (const l of listed) report.jobs.push(rawOf(l.id, l.posting));
      return;
    }
    const known = options.knownIds?.[target.slug];
    let details = 0;
    let detailFailures = 0;
    let firstFailure: { problem: StatusProblem; status: number | null } | null = null;
    for (const l of listed) {
      if (known?.has(l.id)) continue;
      const provisional = spec.normalize(rawOf(l.id, l.posting));
      if (provisional === null) continue;
      if (options.prefilter && !options.prefilter(provisional)) continue;
      if (details >= maxDetails || budget.remaining <= 0) break;
      if (halted(target.host)) {
        if (ctx.signal.aborted) report.cancelled = true;
        break;
      }
      const req = spec.detailRequest(target, l.posting, l.id);
      if (req === null) continue;
      details++;
      budget.remaining--;
      const r = await call(target.host, req, result);
      if (!r.ok) {
        if (r.problem.kind === 'cancelled') {
          report.cancelled = true;
          break;
        }
        detailFailures++;
        firstFailure ??= { problem: r.problem, status: null };
        continue;
      }
      if (r.res.status === 404 || r.res.status === 410) continue; // unlisted since the listing
      if (r.res.status < 200 || r.res.status > 299) {
        const problem = classifyStatus(r.res, ctx.now());
        detailFailures++;
        firstFailure ??= { problem, status: r.res.status };
        if (problem.kind === 'rate_limited') {
          rateLimited(target.host);
          break;
        }
        continue;
      }
      const detail: unknown = spec.parseDetail ? spec.parseDetail(r.res.body) : r.res.body;
      if (detail === null || detail === undefined) {
        detailFailures++;
        firstFailure ??= {
          problem: { kind: 'invalid_response', retryable: true, retryAfterSeconds: null, message: 'posting detail has an unexpected shape' },
          status: r.res.status,
        };
        continue;
      }
      report.jobs.push(rawOf(l.id, l.posting, detail));
    }
    if (firstFailure !== null) {
      const e: SourceError = makeError(spec.source, target.slug, firstFailure.problem, firstFailure.status);
      e.message = `${detailFailures} posting detail(s) not fetched, retried next run: ${e.message}`.slice(0, 300);
      report.errors.push(e);
    }
  };

  await runPool(
    [...byHost.values()],
    options.concurrency ?? API_BOARD_DEFAULTS.concurrency,
    async (group) => {
      for (const target of group) await pollBoard(target);
    },
    () => stopAll || ctx.signal.aborted,
  );

  if (ctx.signal.aborted) report.cancelled = true;
  report.targets = targets.map(
    (t) => results.get(t.slug) ?? { target: t.slug, outcome: 'skipped', postings: 0, requests: 0, validators: null, listedIds: [], complete: false },
  );
  return report;
}

/** A `ReportingJobSource` over `fetchApiBoards`. */
export function apiBoardSource(spec: ApiBoardSpec, options: ApiBoardOptions): ReportingJobSource {
  const fetchWithReport = (ctx: SourceContext) => fetchApiBoards(spec, options, ctx);
  return {
    id: spec.source,
    fetchWithReport,
    fetchJobs: async (ctx) => (await fetchWithReport(ctx)).jobs,
    normalize: (raw) => spec.normalize(raw),
  };
}

/** The board's company name: the registry's, else the API's, else one made from the slug. */
export function apiBoardCompanyName(board: ApiBoardPayload['board']): string {
  return board.companyName ?? board.apiCompanyName ?? companyNameFromSlug(board.slug);
}

/** `value` when it is an https URL on exactly one of `hosts` (no credentials, default port), else null. */
export function urlOnHost(value: unknown, hosts: readonly string[]): string | null {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const u = new URL(value);
    const ok = u.protocol === 'https:' && u.username === '' && u.password === '' && u.port === '' && hosts.includes(u.hostname.toLowerCase());
    return ok ? u.toString() : null;
  } catch {
    return null;
  }
}

/** A bounded string field of an untrusted record, else null. */
export function strField(rec: unknown, key: string, max = 2_000_000): string | null {
  if (!isRecord(rec)) return null;
  const v = rec[key];
  return typeof v === 'string' && v.length <= max ? v : null;
}
