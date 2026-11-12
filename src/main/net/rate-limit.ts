/**
 * Per-host token-bucket rate limiter and abortable sleep, for source adapters and the HttpClient.
 */

export interface TokenBucketConfig {
  /** Burst size. */
  capacity: number;
  /** Sustained requests per second. */
  refillPerSecond: number;
}

export interface RateLimiter {
  /** Waits until a request to `host` may go out. Rejects with the signal's reason when aborted. */
  acquire(host: string, signal?: AbortSignal): Promise<void>;
  /** Takes a token if one is available right now. */
  tryAcquire(host: string): boolean;
}

export interface RateLimiterOptions {
  defaults?: TokenBucketConfig;
  perHost?: Record<string, TokenBucketConfig>;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Conservative default: bursts of 4, then 2 requests/second per host. */
export const DEFAULT_BUCKET: TokenBucketConfig = { capacity: 4, refillPerSecond: 2 };

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted', 'AbortError');
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    function onAbort() {
      clearTimeout(timer);
      reject(abortReason(signal!));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function createRateLimiter(options: RateLimiterOptions = {}): RateLimiter {
  const defaults = options.defaults ?? DEFAULT_BUCKET;
  const now = options.now ?? (() => Date.now());
  const wait = options.sleep ?? sleep;
  const buckets = new Map<string, { tokens: number; last: number; cfg: TokenBucketConfig }>();

  for (const cfg of [defaults, ...Object.values(options.perHost ?? {})]) {
    if (!(cfg.capacity >= 1) || !(cfg.refillPerSecond > 0)) throw new RangeError('Invalid token bucket');
  }

  function bucket(host: string) {
    const key = host.toLowerCase();
    let b = buckets.get(key);
    if (!b) {
      const cfg = options.perHost?.[key] ?? defaults;
      b = { tokens: cfg.capacity, last: now(), cfg };
      buckets.set(key, b);
    }
    const t = now();
    b.tokens = Math.min(b.cfg.capacity, b.tokens + ((t - b.last) / 1000) * b.cfg.refillPerSecond);
    b.last = t;
    return b;
  }

  return {
    tryAcquire(host) {
      const b = bucket(host);
      if (b.tokens < 1) return false;
      b.tokens -= 1;
      return true;
    },
    async acquire(host, signal) {
      if (signal?.aborted) throw abortReason(signal);
      const b = bucket(host);
      // Reserve a token now (may go negative); concurrent callers queue up behind each other.
      b.tokens -= 1;
      if (b.tokens >= 0) return;
      const ms = (-b.tokens / b.cfg.refillPerSecond) * 1000;
      try {
        await wait(ms, signal);
      } catch (err) {
        b.tokens += 1; // give the reservation back
        throw err;
      }
    },
  };
}
