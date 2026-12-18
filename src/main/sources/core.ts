import type {
  DiscoveryError,
  DiscoverySourceId,
  HttpResponse,
  JobSource,
  RawJob,
  SourceContext,
  SourceId,
} from '../../shared/contracts';

/**
 * Shared plumbing for source adapters: structured, secret-free errors, status classification,
 * Retry-After / quota header parsing, and a small concurrency pool.
 *
 * Error isolation: adapters never reject because one board, search or page failed. Every failure
 * becomes a `SourceError` in the `SourceFetchReport`, which the M2 scheduler records in run history.
 */

export type SourceErrorKind =
  /** Bad per-run input (invalid slug, missing credentials). Fix the input; do not retry. */
  | 'invalid_input'
  /** 404/410: the board or endpoint does not exist (slug removed). Do not retry this run. */
  | 'not_found'
  /** 401/403: credentials rejected (aggregators) or access denied. Stops the whole source. */
  | 'auth'
  /** 429: rate limited. Stops the whole source for this run; honour `retryAfterSeconds`. */
  | 'rate_limited'
  /** The provider says the quota is used up (Adzuna/Jooble). Pause the source until the next window. */
  | 'quota_exhausted'
  /** 5xx. Transient; retry next run. */
  | 'server'
  /** Any other unexpected status. */
  | 'http'
  | 'timeout'
  | 'network'
  /** 2xx with a body that does not have the documented shape. */
  | 'invalid_response'
  /** The HTTP client refused an oversized response. */
  | 'too_large'
  /** The run was cancelled through `ctx.signal`. */
  | 'cancelled';

export interface SourceError {
  source: DiscoverySourceId;
  /** Board slug, search label or `csv` — never a URL, never a secret. */
  target: string;
  kind: SourceErrorKind;
  status: number | null;
  retryAfterSeconds: number | null;
  retryable: boolean;
  /** Short, user-facing, secret-free text. */
  message: string;
}

/** HTTP cache validators of one board, sent back next run as If-None-Match / If-Modified-Since. */
export interface ConditionalValidators {
  etag?: string;
  lastModified?: string;
}

export type TargetOutcome =
  /** Fetched and parsed. */
  | 'ok'
  /** 304: unchanged since the validators were issued. Keep the postings stored from earlier runs. */
  | 'not_modified'
  | 'failed'
  /** Not attempted: the run was cancelled, rate limited, or the request budget ran out. */
  | 'skipped';

export interface TargetResult {
  target: string;
  outcome: TargetOutcome;
  /** Postings returned for this target. */
  postings: number;
  /** Requests made for this target. */
  requests: number;
  /** Validators to store for the next run (board sources only; null when the server sent none). */
  validators: ConditionalValidators | null;
  /**
   * M5 API boards: every external id the board listed this run, including postings whose details were
   * not fetched (already stored, pre-filtered out, or over the detail cap) and so are not in `jobs`.
   * When present, the caller uses it, not `jobs`, to tell which stored postings are gone.
   */
  listedIds?: string[];
  /** M5 API boards: every page was read (not cut by the posting cap); only then can `listedIds` close postings. */
  complete?: boolean;
}

export interface SourceFetchReport {
  source: SourceId;
  jobs: RawJob[];
  targets: TargetResult[];
  errors: SourceError[];
  /** HTTP requests made. Aggregators count these against their quota. */
  requests: number;
  /** Remaining provider quota from response headers, when the provider reports it. */
  quotaRemaining: number | null;
  /** The adapter's own request budget (`maxRequests`) ran out before every page was fetched. */
  budgetExhausted: boolean;
  cancelled: boolean;
}

/** A `JobSource` that can also explain what happened during a fetch. `fetchJobs` = `.jobs` of it. */
export interface ReportingJobSource extends JobSource {
  fetchWithReport(ctx: SourceContext): Promise<SourceFetchReport>;
}

/** Converts report errors into the run-history `DiscoveryError` shape (B0-A03). */
export function toDiscoveryErrors(errors: readonly SourceError[]): DiscoveryError[] {
  return errors.map((e) => ({
    component: e.source,
    message: `${e.target}: ${e.message}`.slice(0, 1000),
  }));
}

// ---------------------------------------------------------------------------------------------

/** Removes secrets and URLs (which may carry keys in their path or query) from a message. */
export function safeMessage(text: unknown, secrets: readonly string[] = []): string {
  let s = typeof text === 'string' ? text : text instanceof Error ? text.message : 'unknown error';
  for (const secret of secrets) {
    if (secret.length >= 4) s = s.split(secret).join('[redacted]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret && encoded.length >= 4) s = s.split(encoded).join('[redacted]');
  }
  s = s.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]');
  s = s.replace(/\b(app_key|app_id|api_key|apikey|key|token)=\S+/gi, '$1=[redacted]');
  return s.replace(/\s+/g, ' ').trim().slice(0, 300) || 'unknown error';
}

/** Safe label for an untrusted input value in error messages. */
export function safeTarget(value: unknown): string {
  const s = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
  return s.replace(/[^\p{L}\p{N} ._:-]/gu, '?').slice(0, 100) || '?';
}

/** Retry-After: delta seconds or an HTTP date. */
export function parseRetryAfter(value: string | undefined, now: Date): number | null {
  if (value === undefined) return null;
  const v = value.trim();
  if (/^\d{1,9}$/.test(v)) return Number(v);
  const at = Date.parse(v);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.ceil((at - now.getTime()) / 1000));
}

const QUOTA_HEADERS = [
  'x-ratelimit-remaining',
  'x-rate-limit-remaining',
  'ratelimit-remaining',
  'x-ratelimit-remaining-day',
  'x-quota-remaining',
];

export function quotaFromHeaders(headers: Readonly<Record<string, string>>): number | null {
  for (const name of QUOTA_HEADERS) {
    const v = headers[name];
    if (v === undefined) continue;
    const n = Number.parseInt(v.split(',')[0]?.trim() ?? '', 10);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

export interface StatusProblem {
  kind: SourceErrorKind;
  retryable: boolean;
  retryAfterSeconds: number | null;
  message: string;
}

/** Classifies a non-2xx, non-304 status. */
export function classifyStatus(res: HttpResponse<unknown>, now: Date): StatusProblem {
  const status = res.status;
  const retryAfterSeconds = parseRetryAfter(res.headers['retry-after'], now);
  if (status === 404 || status === 410) return { kind: 'not_found', retryable: false, retryAfterSeconds, message: `HTTP ${status}: not found` };
  if (status === 401 || status === 403) return { kind: 'auth', retryable: false, retryAfterSeconds, message: `HTTP ${status}: access denied` };
  if (status === 429) return { kind: 'rate_limited', retryable: true, retryAfterSeconds, message: 'HTTP 429: rate limited' };
  if (status >= 500) return { kind: 'server', retryable: true, retryAfterSeconds, message: `HTTP ${status}: server error` };
  return { kind: 'http', retryable: status === 408, retryAfterSeconds, message: `HTTP ${status}: unexpected status` };
}

/** Classifies a rejected request: cancellation, timeout, size cap, or network failure. */
export function classifyThrown(err: unknown, ctxSignal: AbortSignal, secrets: readonly string[] = []): StatusProblem {
  const name = err instanceof Error ? err.name : '';
  const code = typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : '';
  const message = safeMessage(err, secrets);
  if (ctxSignal.aborted) return { kind: 'cancelled', retryable: true, retryAfterSeconds: null, message: 'cancelled' };
  if (name === 'TimeoutError' || /timeout|timed out|ETIMEDOUT/i.test(`${code} ${message}`)) {
    return { kind: 'timeout', retryable: true, retryAfterSeconds: null, message: `timeout: ${message}` };
  }
  if (/too.?large|E2BIG|SIZE/i.test(`${code} ${name}`) || /too large|size cap|exceeds .*(size|bytes|limit)/i.test(message)) {
    return { kind: 'too_large', retryable: false, retryAfterSeconds: null, message: `response too large: ${message}` };
  }
  if (name === 'AbortError') return { kind: 'timeout', retryable: true, retryAfterSeconds: null, message: `aborted: ${message}` };
  return { kind: 'network', retryable: true, retryAfterSeconds: null, message: `network error: ${message}` };
}

export function makeError(
  source: DiscoverySourceId,
  target: string,
  problem: StatusProblem,
  status: number | null,
): SourceError {
  return { source, target, status, ...problem };
}

/** Runs `worker` over `items` with at most `concurrency` in flight; stops picking new items when `shouldStop()`. */
export async function runPool<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
  shouldStop: () => boolean,
): Promise<void> {
  let next = 0;
  const lanes = Math.max(1, Math.min(Math.floor(concurrency) || 1, 16, items.length));
  const lane = async () => {
    while (next < items.length && !shouldStop()) {
      const i = next++;
      const item = items[i] as T;
      await worker(item, i);
    }
  };
  await Promise.all(Array.from({ length: lanes }, lane));
}

export function emptyReport(source: SourceId): SourceFetchReport {
  return { source, jobs: [], targets: [], errors: [], requests: 0, quotaRemaining: null, budgetExhausted: false, cancelled: false };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Abortable sleep for adapter pacing; rejects with an `AbortError` when `signal` fires. */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new DOMException('The operation was aborted', 'AbortError'));
    if (signal.aborted) {
      abort();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    function onAbort() {
      clearTimeout(timer);
      abort();
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
