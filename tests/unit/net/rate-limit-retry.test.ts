import { describe, expect, it } from 'vitest';
import { HttpClientError, createRateLimiter, parseRetryAfter, sleep, withRetry } from '../../../src/main/net';
import type { HttpResponse } from '../../../src/shared/contracts/job';

function clock() {
  let t = 0;
  const waits: number[] = [];
  return {
    now: () => t,
    sleep: (ms: number) => {
      waits.push(ms);
      t += ms;
      return Promise.resolve();
    },
    advance: (ms: number) => {
      t += ms;
    },
    waits,
  };
}

describe('token bucket rate limiter', () => {
  it('allows a burst, then spaces requests at the refill rate', async () => {
    const c = clock();
    const rl = createRateLimiter({ defaults: { capacity: 2, refillPerSecond: 4 }, now: c.now, sleep: c.sleep });
    await rl.acquire('api.lever.co');
    await rl.acquire('api.lever.co');
    expect(c.waits).toEqual([]);
    await rl.acquire('api.lever.co');
    expect(c.waits).toEqual([250]);
  });

  it('keeps buckets per host (case-insensitive) and honours per-host config', async () => {
    const c = clock();
    const rl = createRateLimiter({
      defaults: { capacity: 1, refillPerSecond: 1 },
      perHost: { 'api.adzuna.com': { capacity: 1, refillPerSecond: 0.5 } },
      now: c.now,
      sleep: c.sleep,
    });
    expect(rl.tryAcquire('API.lever.co')).toBe(true);
    expect(rl.tryAcquire('api.lever.co')).toBe(false);
    expect(rl.tryAcquire('api.github.com')).toBe(true);
    await rl.acquire('api.adzuna.com');
    await rl.acquire('api.adzuna.com');
    expect(c.waits).toEqual([2000]);
  });

  it('refills over time up to capacity', () => {
    const c = clock();
    const rl = createRateLimiter({ defaults: { capacity: 3, refillPerSecond: 1 }, now: c.now, sleep: c.sleep });
    for (let i = 0; i < 3; i++) expect(rl.tryAcquire('h.example.com')).toBe(true);
    expect(rl.tryAcquire('h.example.com')).toBe(false);
    c.advance(10_000);
    for (let i = 0; i < 3; i++) expect(rl.tryAcquire('h.example.com')).toBe(true);
    expect(rl.tryAcquire('h.example.com')).toBe(false);
  });

  it('concurrent waiters queue behind each other', async () => {
    const c = clock();
    const rl = createRateLimiter({ defaults: { capacity: 1, refillPerSecond: 10 }, now: () => c.now(), sleep: (ms) => {
      c.waits.push(ms);
      return Promise.resolve();
    } });
    await Promise.all([rl.acquire('x.example.com'), rl.acquire('x.example.com'), rl.acquire('x.example.com')]);
    expect(c.waits.map(Math.round)).toEqual([100, 200]);
  });

  it('acquire rejects when aborted and returns its reservation', async () => {
    const rl = createRateLimiter({ defaults: { capacity: 1, refillPerSecond: 0.001 } });
    expect(rl.tryAcquire('y.example.com')).toBe(true);
    const ac = new AbortController();
    const p = rl.acquire('y.example.com', ac.signal);
    ac.abort(new Error('stop'));
    await expect(p).rejects.toThrow('stop');
    await expect(rl.acquire('y.example.com', AbortSignal.abort())).rejects.toThrow();
  });

  it('rejects invalid configs', () => {
    expect(() => createRateLimiter({ defaults: { capacity: 0, refillPerSecond: 1 } })).toThrow(RangeError);
    expect(() => createRateLimiter({ defaults: { capacity: 1, refillPerSecond: 0 } })).toThrow(RangeError);
  });

  it('sleep resolves and is abortable', async () => {
    await expect(sleep(1)).resolves.toBeUndefined();
    const ac = new AbortController();
    const p = sleep(10_000, ac.signal);
    ac.abort();
    await expect(p).rejects.toThrow();
  });
});

describe('parseRetryAfter', () => {
  const now = Date.parse('2026-11-10T12:00:00Z');
  it.each([
    ['120', 120_000],
    ['0', 0],
    ['Tue, 10 Nov 2026 12:00:30 GMT', 30_000],
    ['Tue, 10 Nov 2026 11:00:00 GMT', 0],
    ['-5', null],
    ['1.5', null],
    ['soon', null],
    [undefined, null],
  ])('%s -> %s', (v, ms) => {
    expect(parseRetryAfter(v, now)).toBe(ms);
  });
});

const res = (status: number, headers: Record<string, string> = {}): HttpResponse<unknown> => ({
  status,
  headers,
  body: null,
});

describe('withRetry', () => {
  it('returns immediately on success / non-retryable status', async () => {
    const c = clock();
    let n = 0;
    const out = await withRetry(() => {
      n++;
      return Promise.resolve(res(404));
    }, { sleep: c.sleep });
    expect(out.status).toBe(404);
    expect(n).toBe(1);
  });

  it('retries 5xx with exponential backoff and full jitter', async () => {
    const c = clock();
    const statuses = [503, 502, 200];
    const out = await withRetry(() => Promise.resolve(res(statuses.shift()!)), {
      sleep: c.sleep,
      random: () => 0.999,
      baseDelayMs: 100,
    });
    expect(out.status).toBe(200);
    expect(c.waits).toEqual([99, 199]);
  });

  it('honours Retry-After (seconds) on 429', async () => {
    const c = clock();
    const statuses = [429, 200];
    await withRetry(() => Promise.resolve(res(statuses.shift()!, { 'retry-after': '3' })), { sleep: c.sleep });
    expect(c.waits).toEqual([3000]);
  });

  it('returns the 429 when Retry-After exceeds the max (caller pauses the source)', async () => {
    const c = clock();
    const out = await withRetry(() => Promise.resolve(res(429, { 'retry-after': '3600' })), { sleep: c.sleep });
    expect(out.status).toBe(429);
    expect(c.waits).toEqual([]);
  });

  it('gives up after `retries` and returns the last response', async () => {
    const c = clock();
    let n = 0;
    const out = await withRetry(() => {
      n++;
      return Promise.resolve(res(500));
    }, { sleep: c.sleep, retries: 2 });
    expect(out.status).toBe(500);
    expect(n).toBe(3);
  });

  it('retries transient client errors but not policy errors', async () => {
    const c = clock();
    let n = 0;
    const out = await withRetry(() => {
      n++;
      if (n < 3) return Promise.reject(new HttpClientError('NETWORK', 'x'));
      return Promise.resolve(res(200));
    }, { sleep: c.sleep });
    expect(out.status).toBe(200);
    let m = 0;
    await expect(
      withRetry(() => {
        m++;
        return Promise.reject(new HttpClientError('BLOCKED_HOST', 'x'));
      }, { sleep: c.sleep }),
    ).rejects.toThrow(HttpClientError);
    expect(m).toBe(1);
    await expect(withRetry(() => Promise.reject(new Error('boom')), { sleep: c.sleep })).rejects.toThrow('boom');
  });

  it('stops waiting when the signal aborts', async () => {
    const ac = new AbortController();
    const p = withRetry(() => Promise.resolve(res(503)), { signal: ac.signal, baseDelayMs: 10_000, random: () => 1 });
    setTimeout(() => ac.abort(), 10);
    await expect(p).rejects.toThrow();
  });

  it('reports retries through onRetry', async () => {
    const c = clock();
    const seen: unknown[] = [];
    const statuses = [503, 200];
    await withRetry(() => Promise.resolve(res(statuses.shift()!)), {
      sleep: c.sleep,
      random: () => 0,
      onRetry: (i) => seen.push(i),
    });
    expect(seen).toEqual([{ attempt: 1, delayMs: 0, status: 503 }]);
  });
});
