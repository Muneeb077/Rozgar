/**
 * M5-3: the watcher's own `HttpClient`, built with the app's hardened `createHttpClient` (https only,
 * public addresses only, DNS pinning, caps): no host is allowed by default, so it can reach nothing
 * until `fetchCareersPage` adds one page's host for one request. 20 s timeout, 2 MB cap, redirects
 * returned to the watcher instead of followed (`redirectVisibleTransport`), and its own per-host
 * rate limiter (one request per 2 s, on top of the watcher's per-host gate).
 */
import type { Logger } from '../log/logger';
import { createHttpClient, type Resolver, type RozgarHttpClient } from '../net/http';
import { createRateLimiter, type RateLimiter } from '../net/rate-limit';
import { createNodeTransport, type Transport } from '../net/transport';
import { MAX_PAGE_BYTES, PAGE_TIMEOUT_MS, redirectVisibleTransport } from './fetch';

export interface WatcherClientOptions {
  version: string;
  log?: Logger;
  /** Tests only. */
  transport?: Transport;
  /** Tests only. */
  resolver?: Resolver;
  /** Tests only (default: one request per host every 2 s). */
  rateLimiter?: RateLimiter;
}

export function createWatcherHttpClient(options: WatcherClientOptions): RozgarHttpClient {
  return createHttpClient({
    version: options.version,
    allowedHosts: [],
    timeoutMs: PAGE_TIMEOUT_MS,
    maxResponseBytes: MAX_PAGE_BYTES,
    transport: redirectVisibleTransport(options.transport ?? createNodeTransport()),
    rateLimiter: options.rateLimiter ?? createRateLimiter({ defaults: { capacity: 1, refillPerSecond: 0.5 } }),
    ...(options.resolver ? { resolver: options.resolver } : {}),
    ...(options.log ? { log: options.log } : {}),
  });
}
