/**
 * Retry with exponential backoff and full jitter for adapters, honouring `Retry-After`
 * (SYSTEM_DESIGN §6 "Error handling": network errors retry with backoff; quota exhaustion pauses).
 */
import type { HttpResponse } from '../../shared/contracts/job';
import { isHttpClientError } from './errors';
import { sleep as defaultSleep } from './rate-limit';

export interface RetryOptions {
  /** Retries after the first attempt. Default 3. */
  retries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /**
   * A `Retry-After` longer than this is not waited for: the last response is returned so the caller
   * can pause the source until its quota window. Default 120 s.
   */
  maxRetryAfterMs?: number;
  /** Statuses worth retrying. Default 408, 425, 429, 500, 502, 503, 504. */
  retryOnStatus?: (status: number) => boolean;
  signal?: AbortSignal;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  now?: () => number;
  /** Called before each wait (for logging / run history). */
  onRetry?: (info: { attempt: number; delayMs: number; status: number | null }) => void;
}

const RETRY_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
/** Transient client errors worth another attempt. */
const RETRY_ERROR_CODES = new Set(['NETWORK', 'TIMEOUT', 'DNS_FAILED']);

/** `Retry-After` as milliseconds from now: delta-seconds or an HTTP-date. Null when absent/invalid. */
export function parseRetryAfter(value: string | undefined, now: number = Date.now()): number | null {
  if (value === undefined) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  if (!/[a-z]/i.test(v)) return null;
  const at = Date.parse(v);
  if (Number.isNaN(at)) return null;
  return Math.max(0, at - now);
}

export async function withRetry<B>(
  attempt: (n: number) => Promise<HttpResponse<B>>,
  options: RetryOptions = {},
): Promise<HttpResponse<B>> {
  const retries = Math.max(0, options.retries ?? 3);
  const base = options.baseDelayMs ?? 500;
  const maxDelay = options.maxDelayMs ?? 30_000;
  const maxRetryAfter = options.maxRetryAfterMs ?? 120_000;
  const retryOn = options.retryOnStatus ?? ((s: number) => RETRY_STATUSES.has(s));
  const wait = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  const now = options.now ?? (() => Date.now());

  for (let n = 0; ; n++) {
    const backoff = () => Math.floor(random() * Math.min(maxDelay, base * 2 ** n));
    let delay: number;
    let status: number | null = null;
    try {
      const res = await attempt(n);
      if (!retryOn(res.status) || n >= retries) return res;
      status = res.status;
      const retryAfter = parseRetryAfter(res.headers['retry-after'], now());
      if (retryAfter !== null && retryAfter > maxRetryAfter) return res;
      delay = retryAfter ?? backoff();
    } catch (err) {
      const transient = isHttpClientError(err) && RETRY_ERROR_CODES.has(err.code);
      if (!transient || n >= retries || options.signal?.aborted) throw err;
      delay = backoff();
    }
    options.onRetry?.({ attempt: n + 1, delayMs: delay, status });
    await wait(delay, options.signal);
  }
}
