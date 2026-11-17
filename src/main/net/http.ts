/**
 * The hardened outbound HTTP client every main-process module uses (SECURITY §4.9, SYSTEM_DESIGN §5.2).
 * Implements the frozen `HttpClient` contract:
 *
 * - `https:` only, port 443, no credentials in the URL.
 * - Exact host allowlist (`DEFAULT_ALLOWED_HOSTS` + per-client extras via `withAllowedHosts`).
 * - DNS is resolved here; every answer must be a public address (`isPublicHostname`), and the socket
 *   connects to that checked address (DNS-rebinding safe; TLS still verifies the host name).
 * - Redirects (max 5 by default) are followed manually and every hop is re-checked from scratch.
 * - Overall timeout, caller `AbortSignal`, decoded-size cap (zip-bomb safe), request-size cap.
 * - Generic `User-Agent: Rozgar/<version>`; caller headers are lower-cased, hop-by-hop ones dropped.
 * - Every HTTP status resolves; only network errors, timeouts, cancellation and policy violations
 *   reject (with `HttpClientError`, whose message names the host but never the URL).
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isPublicHostname } from '../../shared/contracts/common';
import type { HttpClient, HttpRequestOptions, HttpResponse } from '../../shared/contracts/job';
import type { Logger } from '../log/logger';
import { DEFAULT_ALLOWED_HOSTS, HostAllowlist } from './allowlist';
import { HttpClientError, isHttpClientError } from './errors';
import type { RateLimiter } from './rate-limit';
import {
  createNodeTransport,
  discardBody,
  normalizeHeaders,
  readBody,
  type Transport,
  type TransportResponse,
} from './transport';

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export const defaultResolver: Resolver = async (hostname) => {
  const results = await dnsLookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
};

export interface HttpClientOptions {
  /** App version for the User-Agent (`Rozgar/<version>`). */
  version: string;
  allowedHosts?: Iterable<string>;
  resolver?: Resolver;
  transport?: Transport;
  /**
   * Whether a resolved address may be connected to. Default: `isPublicHostname`. Tests may widen it
   * to reach a local HTTPS server; production never passes this.
   */
  isAllowedAddress?: (address: string) => boolean;
  /** Default 30 s, for the whole request including redirects and body. */
  timeoutMs?: number;
  /** Decoded response cap. Default 10 MB. */
  maxResponseBytes?: number;
  /** Request body cap (postJson). Default 5 MB. */
  maxRequestBytes?: number;
  maxRedirects?: number;
  /** Applied per hop, keyed by host. */
  rateLimiter?: RateLimiter;
  log?: Logger;
}

/** `HttpClient` plus Rozgar-specific helpers. Adapters should depend only on `HttpClient`. */
export interface RozgarHttpClient extends HttpClient {
  /** A client that also allows these hosts (e.g. the user's portfolio host). Invalid hosts throw. */
  withAllowedHosts(hosts: Iterable<string>): RozgarHttpClient;
  /** Hosts this client may contact. */
  allowedHosts(): string[];
}

export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
export const DEFAULT_MAX_REQUEST_BYTES = 5 * 1024 * 1024;
export const DEFAULT_MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** Headers callers may not set (the client owns them). */
const RESERVED_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
  'proxy-authorization',
  'proxy-connection',
  'user-agent',
  'accept-encoding',
  'expect',
]);
/** Dropped when a redirect leaves the original host. */
const CREDENTIAL_HEADERS = new Set(['authorization', 'cookie', 'x-api-key', 'anthropic-version']);

type Method = 'GET' | 'POST';

/** A POST body: JSON (`postJson`) or `application/x-www-form-urlencoded` fields (`postForm`). */
export type RequestPayload = { kind: 'json'; value: unknown } | { kind: 'form'; value: Record<string, string> };

/**
 * Serializes a POST body. Form fields must be a plain object of strings (no arrays, numbers or
 * prototype tricks); they are encoded with `URLSearchParams` (UTF-8, `+` for spaces).
 */
export function encodePayload(
  payload: RequestPayload,
  host: string | null = null,
): { bytes: Buffer; contentType: string; forceType: boolean } {
  if (payload.kind === 'json') {
    return { bytes: Buffer.from(JSON.stringify(payload.value ?? null), 'utf8'), contentType: 'application/json', forceType: false };
  }
  const fields = payload.value as unknown;
  if (typeof fields !== 'object' || fields === null || Array.isArray(fields) || Object.getPrototypeOf(fields) !== Object.prototype) {
    throw new HttpClientError('BLOCKED_URL', 'Invalid form body', host);
  }
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(fields as Record<string, unknown>)) {
    if (typeof value !== 'string') throw new HttpClientError('BLOCKED_URL', 'Invalid form body', host);
    params.append(name, value);
  }
  return { bytes: Buffer.from(params.toString(), 'utf8'), contentType: 'application/x-www-form-urlencoded', forceType: true };
}
type Kind = 'json' | 'text';

function prepareHeaders(input: Record<string, string> | undefined, userAgent: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(input ?? {})) {
    const key = name.toLowerCase();
    if (RESERVED_HEADERS.has(key)) continue;
    // Header injection guard.
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(key) || /[\r\n\0]/.test(String(value))) {
      throw new HttpClientError('BLOCKED_URL', 'Invalid request header');
    }
    out[key] = String(value);
  }
  out['user-agent'] = userAgent;
  out['accept-encoding'] = 'gzip, deflate, br';
  return out;
}

export function createHttpClient(options: HttpClientOptions): RozgarHttpClient {
  return build(new HostAllowlist(options.allowedHosts ?? DEFAULT_ALLOWED_HOSTS), options);
}

function build(allowlist: HostAllowlist, options: HttpClientOptions): RozgarHttpClient {
  const resolver = options.resolver ?? defaultResolver;
  const transport = options.transport ?? createNodeTransport();
  const isAllowedAddress = options.isAllowedAddress ?? ((a: string) => isPublicHostname(a));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxResponse = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const maxRequest = options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const userAgent = `Rozgar/${options.version}`;
  const log = options.log;

  function checkUrl(raw: string | URL): URL {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new HttpClientError('BLOCKED_URL', 'Invalid URL');
    }
    if (url.protocol !== 'https:') {
      throw new HttpClientError('BLOCKED_URL', 'Only https URLs are allowed', url.hostname || null);
    }
    if (url.username !== '' || url.password !== '') {
      throw new HttpClientError('BLOCKED_URL', 'URLs with credentials are not allowed', url.hostname);
    }
    if (url.port !== '' && url.port !== '443') {
      throw new HttpClientError('BLOCKED_URL', `Port ${url.port} is not allowed`, url.hostname);
    }
    // No IP literals, no trailing-dot variants (they would sidestep TLS/host matching): exact names only.
    if (
      isIP(url.hostname.replace(/^\[|\]$/g, '')) !== 0 ||
      url.hostname.endsWith('.') ||
      !allowlist.has(url.hostname)
    ) {
      throw new HttpClientError('BLOCKED_HOST', `Host ${url.hostname} is not on the allowlist`, url.hostname);
    }
    url.hash = '';
    return url;
  }

  async function resolve(host: string): Promise<{ address: string; family: 4 | 6 }> {
    let addrs: ResolvedAddress[];
    try {
      addrs = await resolver(host);
    } catch {
      throw new HttpClientError('DNS_FAILED', `Could not resolve ${host}`, host);
    }
    if (addrs.length === 0) throw new HttpClientError('DNS_FAILED', `Could not resolve ${host}`, host);
    // All answers must be public: a mixed answer is a rebinding/poisoning signal.
    for (const a of addrs) {
      if (isIP(a.address) === 0 || !isAllowedAddress(a.address)) {
        throw new HttpClientError('BLOCKED_ADDRESS', `${host} resolved to a non-public address`, host);
      }
    }
    const first = addrs[0]!;
    return { address: first.address, family: isIP(first.address) === 6 ? 6 : 4 };
  }

  async function request<K extends Kind>(
    method: Method,
    rawUrl: string,
    payload: RequestPayload | undefined,
    opts: HttpRequestOptions | undefined,
    kind: K,
  ): Promise<HttpResponse<K extends 'json' ? unknown : string>> {
    const timeout = AbortSignal.timeout(opts?.timeoutMs ?? timeoutMs);
    const signal = opts?.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    let url = checkUrl(rawUrl);
    const originalHost = url.hostname;
    let headers = prepareHeaders(opts?.headers, userAgent);
    let body: Buffer | undefined;
    if (method === 'POST') {
      const encoded = encodePayload(payload ?? { kind: 'json', value: null }, url.hostname);
      body = encoded.bytes;
      if (body.byteLength > maxRequest) {
        throw new HttpClientError('TOO_LARGE', `Request to ${url.hostname} exceeds ${maxRequest} bytes`, url.hostname);
      }
      // A form body always says so; a JSON body keeps a caller's more specific JSON type.
      if (encoded.forceType) headers['content-type'] = encoded.contentType;
      else headers['content-type'] ??= encoded.contentType;
      headers['content-length'] = String(body.byteLength);
    }
    headers['accept'] ??= kind === 'json' ? 'application/json' : '*/*';

    const failFromSignal = (host: string, err: unknown): never => {
      if (isHttpClientError(err)) throw err;
      if (opts?.signal?.aborted) throw new HttpClientError('ABORTED', `Request to ${host} was cancelled`, host);
      if (timeout.aborted) throw new HttpClientError('TIMEOUT', `Request to ${host} timed out`, host);
      throw new HttpClientError('NETWORK', `Request to ${host} failed`, host);
    };

    for (let hop = 0; ; hop++) {
      const host = url.hostname;
      if (signal.aborted) failFromSignal(host, signal.reason);
      let res: TransportResponse;
      try {
        await options.rateLimiter?.acquire(host, signal);
        const { address, family } = await resolve(host);
        if (signal.aborted) failFromSignal(host, signal.reason);
        res = await transport({ url, address, family, method, headers, ...(body ? { body } : {}), signal });
      } catch (err) {
        return failFromSignal(host, err);
      }

      const location = res.headers['location'];
      if (REDIRECT_STATUSES.has(res.status) && typeof location === 'string' && location !== '') {
        discardBody(res);
        if (hop >= maxRedirects) {
          throw new HttpClientError('TOO_MANY_REDIRECTS', `Too many redirects from ${originalHost}`, originalHost);
        }
        let next: URL;
        try {
          next = new URL(location, url);
        } catch {
          throw new HttpClientError('BLOCKED_URL', `Invalid redirect from ${host}`, host);
        }
        url = checkUrl(next);
        // 307/308 would re-send the POST body (prompt, resume text) unchanged: only to the same host.
        if (method === 'POST' && (res.status === 307 || res.status === 308) && url.hostname !== host) {
          throw new HttpClientError('BLOCKED_URL', `Refused a ${res.status} redirect of a request body from ${host} to another host`, host);
        }
        if (url.hostname !== host) {
          headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !CREDENTIAL_HEADERS.has(k)));
        }
        // 303 (and 301/302 after POST, as browsers do) turn into a body-less GET.
        if (method === 'POST' && (res.status === 303 || res.status === 301 || res.status === 302)) {
          method = 'GET';
          body = undefined;
          delete headers['content-type'];
          delete headers['content-length'];
        }
        log?.debug('http redirect', { from: host, to: url.hostname, status: res.status });
        continue;
      }

      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxResponse) {
        discardBody(res);
        throw new HttpClientError('TOO_LARGE', `Response from ${host} exceeds ${maxResponse} bytes`, host);
      }
      let data: Buffer;
      let decoded: boolean;
      try {
        ({ data, decoded } = await readBody(res, maxResponse, host));
        // A body cut short by cancellation must not look like a complete response.
        if (signal.aborted) failFromSignal(host, signal.reason);
      } catch (err) {
        return failFromSignal(host, err);
      }
      const responseHeaders = normalizeHeaders(res.headers, decoded);
      log?.debug('http response', { host, status: res.status, bytes: data.byteLength });
      if (kind === 'text') {
        return { status: res.status, headers: responseHeaders, body: data.toString('utf8') };
      }
      let parsed: unknown = null;
      if (data.byteLength > 0) {
        try {
          parsed = JSON.parse(data.toString('utf8'));
        } catch {
          parsed = null;
        }
      }
      return { status: res.status, headers: responseHeaders, body: parsed } as HttpResponse<
        K extends 'json' ? unknown : string
      >;
    }
  }

  return {
    getJson: (url, opts) => request('GET', url, undefined, opts, 'json'),
    postJson: (url, body, opts) => request('POST', url, { kind: 'json', value: body }, opts, 'json'),
    postForm: (url, fields, opts) => request('POST', url, { kind: 'form', value: fields }, opts, 'json'),
    getText: (url, opts) => request('GET', url, undefined, opts, 'text'),
    withAllowedHosts: (hosts) => build(allowlist.with(hosts), options),
    allowedHosts: () => allowlist.list(),
  };
}
