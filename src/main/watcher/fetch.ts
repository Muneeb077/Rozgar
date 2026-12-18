/**
 * M5-3: one careers-page request, always through the app's hardened `HttpClient` (https only, public
 * addresses only, DNS pinning, size and time caps). Never a browser, never JavaScript.
 *
 * - The page's host (and its `www.` / apex twin) is allowed for this request only
 *   (`withAllowedHosts`); the watcher's own client allows no host at all by default.
 * - robots.txt is read once per host (cached 7 days) and `Disallow` is respected.
 * - Redirects: only to the same host or its twin. Anything else stops with `redirects_elsewhere`
 *   and only the target host is kept (logged); a redirect to a known API board becomes a suggestion.
 *   The watcher's client makes redirects visible (`redirectVisibleTransport`) so the watcher decides
 *   per hop; with a client that follows redirects itself, a hop to another host fails with
 *   `BLOCKED_HOST` naming that host, which is handled the same way.
 * - Conditional requests (`If-None-Match` / `If-Modified-Since`); `304` = unchanged.
 */
import type { HttpClient, HttpRequestOptions, HttpResponse } from '../../shared/contracts';
import { isHttpClientError } from '../net/errors';
import { parseRetryAfter } from '../net/retry';
import type { Transport } from '../net/transport';
import type { RobotsCacheRepo } from '../repos/watchlist';
import { boardFromUrl, type BoardSuggestion } from './extract';
import { isSameSite, twinHost, type HostGate } from './hosts';
import { ALLOW_ALL_RULES, isPathAllowed, MAX_ROBOTS_BYTES, parseRobotsTxt, toRuleSet, type RobotsRuleSet } from './robots';

export const PAGE_TIMEOUT_MS = 20_000;
export const ROBOTS_TIMEOUT_MS = 10_000;
/** Page size cap (the watcher's client is built with the same cap). */
export const MAX_PAGE_BYTES = 2 * 1024 * 1024;
export const ROBOTS_CACHE_MS = 7 * 24 * 3_600_000;
/** B5-B07: cached robots rules older than this are deleted at the start of each watcher run. */
export const ROBOTS_CACHE_PRUNE_MS = 30 * 24 * 3_600_000;

/**
 * B5-B07: deletes `robots_cache` rows fetched more than {@link ROBOTS_CACHE_PRUNE_MS} ago (hosts no
 * longer watched, or not checked for a month; a live host is fetched again anyway after 7 days).
 * Returns how many were deleted.
 */
export function pruneRobotsCache(robots: Pick<RobotsCacheRepo, 'prune'>, now: Date): number {
  return robots.prune(new Date(now.getTime() - ROBOTS_CACHE_PRUNE_MS).toISOString());
}
export const MAX_PAGE_REDIRECTS = 5;
/** Where `redirectVisibleTransport` moves a redirect's `Location`. */
export const REDIRECT_LOCATION_HEADER = 'x-rozgar-redirect-location';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const HTML_ACCEPT = 'text/html,application/xhtml+xml;q=0.9';

/** A client that can derive a client with extra allowed hosts (`RozgarHttpClient`). */
export type WatcherHttp = HttpClient & { withAllowedHosts?(hosts: Iterable<string>): HttpClient };

/**
 * Wraps a transport so the client returns redirects instead of following them: the `Location`
 * header is renamed, so the client sees a plain response. Every hop the watcher then requests goes
 * through the client's full checks again (allowlist, DNS, public address).
 */
export function redirectVisibleTransport(inner: Transport): Transport {
  return async (req) => {
    const res = await inner(req);
    if (!REDIRECT_STATUSES.has(res.status) || res.headers['location'] === undefined) return res;
    const headers = { ...res.headers };
    headers[REDIRECT_LOCATION_HEADER] = headers['location'];
    delete headers['location'];
    return { ...res, headers };
  };
}

export type FetchOutcome =
  | { kind: 'ok'; status: number; html: string; etag: string | null; lastModified: string | null }
  | { kind: 'not_modified'; status: 304 }
  | {
      kind: 'review';
      reason: 'redirects_elsewhere' | 'robots_disallowed' | 'no_https';
      status: number | null;
      /** `redirects_elsewhere`: the other host (kept for the log only; never fetched). */
      redirectHost?: string;
      suggestion?: BoardSuggestion | null;
    }
  | { kind: 'failure'; reason: 'http_error' | 'too_large' | 'not_html'; status: number | null; code?: string }
  | { kind: 'retry_later'; status: number; retryAfterMs: number | null }
  | { kind: 'cancelled' };

export interface PageRequest {
  /** The `https:` URL to fetch. */
  url: string;
  /** The stored link was `http:` (upgraded): a TLS / connection failure means `no_https`. */
  upgradedFromHttp: boolean;
  etag: string | null;
  lastModified: string | null;
}

export interface FetchDeps {
  http: WatcherHttp;
  gate: HostGate;
  robots: Pick<RobotsCacheRepo, 'get' | 'put'>;
  now(): Date;
  signal: AbortSignal;
}

/** The client for one request: the base client plus the host and its twin. */
export function clientFor(http: WatcherHttp, host: string): HttpClient {
  if (typeof http.withAllowedHosts !== 'function') return http;
  const twin = twinHost(host);
  return http.withAllowedHosts(twin ? [host, twin] : [host]);
}

function locationOf(res: HttpResponse<unknown>): string | null {
  if (!REDIRECT_STATUSES.has(res.status)) return null;
  const loc = res.headers[REDIRECT_LOCATION_HEADER] ?? res.headers['location'];
  return typeof loc === 'string' && loc.trim() !== '' ? loc.trim() : null;
}

function isHtml(res: HttpResponse<string>): boolean {
  const type = (res.headers['content-type'] ?? '').toLowerCase();
  if (type === '') return /^\s*(?:<!doctype html|<html|<head|<body)/i.test(res.body.slice(0, 1024));
  return type.includes('text/html') || type.includes('application/xhtml+xml');
}

async function get(deps: FetchDeps, client: HttpClient, url: URL, options: HttpRequestOptions): Promise<HttpResponse<string>> {
  await deps.gate.turn(url.hostname, deps.signal);
  return client.getText(url.href, { ...options, signal: deps.signal });
}

/** robots.txt rules of a host: cached for 7 days; 4xx = no rules (cached); unreachable = no rules (not cached). */
export async function robotsFor(deps: FetchDeps, host: string): Promise<RobotsRuleSet> {
  const cached = deps.robots.get(host);
  if (cached) {
    const age = deps.now().getTime() - Date.parse(cached.fetchedAt);
    const rules = toRuleSet(cached.rules);
    if (rules && Number.isFinite(age) && age >= 0 && age < ROBOTS_CACHE_MS) return rules;
  }
  const client = clientFor(deps.http, host);
  let url = new URL(`https://${host}/robots.txt`);
  for (let hop = 0; hop <= 2; hop++) {
    let res: HttpResponse<string>;
    try {
      res = await get(deps, client, url, { headers: { accept: 'text/plain' }, timeoutMs: ROBOTS_TIMEOUT_MS });
    } catch (err) {
      if (deps.signal.aborted) throw err;
      return ALLOW_ALL_RULES;
    }
    const loc = locationOf(res);
    if (loc !== null) {
      let next: URL;
      try {
        next = new URL(loc, url);
      } catch {
        return ALLOW_ALL_RULES;
      }
      if (next.protocol !== 'https:' || !isSameSite(next.hostname, host)) return ALLOW_ALL_RULES;
      url = next;
      continue;
    }
    let rules: RobotsRuleSet;
    if (res.status >= 200 && res.status < 300) rules = parseRobotsTxt(res.body.slice(0, MAX_ROBOTS_BYTES));
    else if (res.status >= 400 && res.status < 500) rules = ALLOW_ALL_RULES;
    else return ALLOW_ALL_RULES;
    deps.robots.put({ host, fetchedAt: deps.now().toISOString(), rules });
    return rules;
  }
  return ALLOW_ALL_RULES;
}

function pathOf(url: URL): string {
  return `${url.pathname || '/'}${url.search}`;
}

/** Fetches one careers page under the rules above. Never throws (cancellation is an outcome). */
export async function fetchCareersPage(deps: FetchDeps, page: PageRequest): Promise<FetchOutcome> {
  try {
    return await fetchInner(deps, page);
  } catch {
    if (deps.signal.aborted) return { kind: 'cancelled' };
    return { kind: 'failure', reason: 'http_error', status: null };
  }
}

async function fetchInner(deps: FetchDeps, page: PageRequest): Promise<FetchOutcome> {
  let url = new URL(page.url);
  const siteHost = url.hostname.toLowerCase();
  const client = clientFor(deps.http, siteHost);
  const checkedRobots = new Set<string>();

  for (let hop = 0; ; hop++) {
    const host = url.hostname.toLowerCase();
    if (!checkedRobots.has(host)) {
      checkedRobots.add(host);
      const rules = await robotsFor(deps, host);
      if (!isPathAllowed(rules, pathOf(url))) return { kind: 'review', reason: 'robots_disallowed', status: null };
    }
    const headers: Record<string, string> = { accept: HTML_ACCEPT };
    if (hop === 0 && page.etag) headers['if-none-match'] = page.etag;
    if (hop === 0 && page.lastModified) headers['if-modified-since'] = page.lastModified;

    let res: HttpResponse<string>;
    try {
      res = await get(deps, client, url, { headers, timeoutMs: PAGE_TIMEOUT_MS });
    } catch (err) {
      if (deps.signal.aborted) return { kind: 'cancelled' };
      return fromError(err, siteHost, page.upgradedFromHttp);
    }

    const loc = locationOf(res);
    if (loc !== null) {
      let next: URL;
      try {
        next = new URL(loc, url);
      } catch {
        return { kind: 'failure', reason: 'http_error', status: res.status };
      }
      next.hash = '';
      const sameSite = isSameSite(next.hostname, siteHost);
      if (sameSite && next.protocol === 'http:') return { kind: 'review', reason: 'no_https', status: res.status };
      if (!sameSite || next.protocol !== 'https:') {
        return {
          kind: 'review',
          reason: 'redirects_elsewhere',
          status: res.status,
          redirectHost: next.hostname.toLowerCase().slice(0, 253),
          suggestion: boardFromUrl(next.href),
        };
      }
      if (hop + 1 > MAX_PAGE_REDIRECTS) return { kind: 'failure', reason: 'http_error', status: res.status, code: 'TOO_MANY_REDIRECTS' };
      url = next;
      continue;
    }

    if (res.status === 304) return { kind: 'not_modified', status: 304 };
    if (res.status === 429 || res.status === 503) {
      const retryAfterMs = parseRetryAfter(res.headers['retry-after'], deps.now().getTime());
      if (res.status === 429 || retryAfterMs !== null) return { kind: 'retry_later', status: res.status, retryAfterMs };
    }
    if (res.status < 200 || res.status >= 300) return { kind: 'failure', reason: 'http_error', status: res.status };
    if (typeof res.body !== 'string') return { kind: 'failure', reason: 'not_html', status: res.status };
    if (Buffer.byteLength(res.body, 'utf8') > MAX_PAGE_BYTES) return { kind: 'failure', reason: 'too_large', status: res.status };
    if (!isHtml(res)) return { kind: 'failure', reason: 'not_html', status: res.status };
    return {
      kind: 'ok',
      status: res.status,
      html: res.body,
      etag: res.headers['etag']?.slice(0, 500) ?? null,
      lastModified: res.headers['last-modified']?.slice(0, 200) ?? null,
    };
  }
}

function fromError(err: unknown, siteHost: string, upgradedFromHttp: boolean): FetchOutcome {
  if (!isHttpClientError(err)) return { kind: 'failure', reason: 'http_error', status: null };
  const otherHost = err.host !== null && !isSameSite(err.host, siteHost) ? err.host.toLowerCase().slice(0, 253) : null;
  switch (err.code) {
    case 'BLOCKED_HOST':
    case 'BLOCKED_URL':
      // A followed redirect left the site (or went to http:, a port, an IP literal).
      if (otherHost !== null) {
        return { kind: 'review', reason: 'redirects_elsewhere', status: null, redirectHost: otherHost, suggestion: boardFromUrl(`https://${otherHost}/`) };
      }
      if (err.code === 'BLOCKED_URL') return { kind: 'review', reason: 'no_https', status: null };
      return { kind: 'failure', reason: 'http_error', status: null, code: err.code };
    case 'TOO_LARGE':
      return { kind: 'failure', reason: 'too_large', status: null, code: err.code };
    case 'NETWORK':
    case 'TIMEOUT':
      if (upgradedFromHttp) return { kind: 'review', reason: 'no_https', status: null };
      return { kind: 'failure', reason: 'http_error', status: null, code: err.code };
    default:
      return { kind: 'failure', reason: 'http_error', status: null, code: err.code };
  }
}
