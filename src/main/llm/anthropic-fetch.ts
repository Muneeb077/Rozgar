/**
 * The `fetch` handed to the Anthropic SDK. It is the SDK's only way out of the process, and it only
 * ever reaches `https://api.anthropic.com` (SECURITY §4.9):
 *
 * - The URL must have exactly that origin and a known Messages API path; anything else throws
 *   `HttpClientError('BLOCKED_HOST' | 'BLOCKED_URL')` before any I/O.
 * - Only `POST` with a JSON body and `stream` not set (Rozgar never streams).
 * - Headers are an allowlist (version, beta flags, content type). Anything else the SDK or the
 *   environment adds (e.g. `ANTHROPIC_CUSTOM_HEADERS`) is dropped, and the credential header is set
 *   here from the key the provider fetched for this call (SDK 1.x sends `Authorization: Bearer`), so
 *   no ambient credential can ride along.
 * - The request goes through the M1-1 `HttpClient` (host allowlist, public-IP DNS check, TLS,
 *   timeouts, size caps), wrapped in `withRetry` for 408/409/429/5xx/529 with backoff that honours
 *   `retry-after`. The SDK's own retries are turned off.
 */
import type { HttpClient } from '../../shared/contracts/job';
import { HttpClientError } from '../net/errors';
import { withRetry, type RetryOptions } from '../net/retry';

export const ANTHROPIC_ORIGIN = 'https://api.anthropic.com';
const ALLOWED_PATHS = new Set(['/v1/messages', '/v1/messages/count_tokens']);
const ALLOWED_QUERY_KEYS = new Set(['beta']);
const FORWARDED_HEADERS = new Set(['anthropic-version', 'anthropic-beta', 'content-type', 'accept']);
/** Response headers that describe the original encoding, not the re-serialized body. */
const DROPPED_RESPONSE_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding']);

export interface AnthropicFetchOptions {
  http: HttpClient;
  /** The API key for this call; sent as `Authorization: Bearer`. */
  apiKey: string;
  /** Per attempt. */
  timeoutMs: number;
  retry?: Omit<RetryOptions, 'signal'>;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export const isRetryableAnthropicStatus = (s: number): boolean => s === 408 || s === 409 || s === 429 || s >= 500;

function checkUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpClientError('BLOCKED_URL', 'Invalid URL');
  }
  if (url.origin !== ANTHROPIC_ORIGIN || url.username !== '' || url.password !== '') {
    throw new HttpClientError('BLOCKED_HOST', `Host ${url.hostname} is not allowed for the Claude provider`, url.hostname || null);
  }
  if (!ALLOWED_PATHS.has(url.pathname) || [...url.searchParams.keys()].some((k) => !ALLOWED_QUERY_KEYS.has(k))) {
    throw new HttpClientError('BLOCKED_URL', 'Only the Messages API may be called', url.hostname);
  }
  return url;
}

function headerRecord(init: RequestInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  new Headers(init?.headers).forEach((value, name) => {
    const key = name.toLowerCase();
    if (FORWARDED_HEADERS.has(key)) out[key] = value;
  });
  return out;
}

export function createAnthropicFetch(options: AnthropicFetchOptions): FetchLike {
  return async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = checkUrl(rawUrl);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (method !== 'POST') throw new HttpClientError('BLOCKED_URL', 'Only POST requests are allowed', url.hostname);
    if (typeof init?.body !== 'string') {
      throw new HttpClientError('BLOCKED_URL', 'The request body must be JSON text', url.hostname);
    }
    let body: unknown;
    try {
      body = JSON.parse(init.body);
    } catch {
      throw new HttpClientError('BLOCKED_URL', 'The request body must be JSON', url.hostname);
    }
    if (typeof body !== 'object' || body === null || (body as { stream?: unknown }).stream === true) {
      throw new HttpClientError('BLOCKED_URL', 'Streaming requests are not supported', url.hostname);
    }
    if (/[\r\n\0]/.test(options.apiKey) || options.apiKey.trim() === '') {
      throw new HttpClientError('BLOCKED_URL', 'Invalid API key', url.hostname);
    }
    const headers = { ...headerRecord(init), authorization: `Bearer ${options.apiKey}` };
    const signal = init?.signal ?? undefined;

    const res = await withRetry((_n) => options.http.postJson(url.href, body, { headers, timeoutMs: options.timeoutMs, ...(signal ? { signal } : {}) }), {
      retryOnStatus: isRetryableAnthropicStatus,
      ...options.retry,
      ...(signal ? { signal } : {}),
    });

    const responseHeaders = new Headers();
    for (const [name, value] of Object.entries(res.headers)) {
      if (!DROPPED_RESPONSE_HEADERS.has(name)) responseHeaders.set(name, value);
    }
    responseHeaders.set('content-type', 'application/json');
    return new Response(JSON.stringify(res.body ?? null), { status: res.status, headers: responseHeaders });
  };
}
