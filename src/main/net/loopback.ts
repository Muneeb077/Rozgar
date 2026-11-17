/**
 * The one plain-`http` exception (SECURITY §4.9): a client for the local Ollama server, which only
 * ever talks to `http://127.0.0.1:<port>` from `settings.ai.ollama.baseUrl`.
 *
 * - The base URL must match `OllamaBaseUrlSchema` (exactly `http://127.0.0.1:<port>`).
 * - Every request URL must have that exact origin; no DNS is involved (the IP is the literal).
 * - Redirects are never followed (a 3xx is returned as-is), so nothing can bounce the request off
 *   the machine. Timeouts, cancellation and a size cap apply as for `createHttpClient`.
 */
import { OllamaBaseUrlSchema } from '../../shared/contracts/settings';
import type { HttpClient, HttpRequestOptions, HttpResponse } from '../../shared/contracts/job';
import { HttpClientError, isHttpClientError } from './errors';
import { encodePayload, type RequestPayload } from './http';
import { createNodeTransport, normalizeHeaders, readBody, type Transport } from './transport';

export interface LoopbackHttpClientOptions {
  /** e.g. `http://127.0.0.1:11434` (validated with `OllamaBaseUrlSchema`). */
  baseUrl: string;
  version: string;
  transport?: Transport;
  /** Local models can be slow: default 120 s. */
  timeoutMs?: number;
  /** Default 20 MB. */
  maxResponseBytes?: number;
  maxRequestBytes?: number;
}

export const LOOPBACK_ADDRESS = '127.0.0.1';

export function createLoopbackHttpClient(options: LoopbackHttpClientOptions): HttpClient {
  const parsedBase = OllamaBaseUrlSchema.safeParse(options.baseUrl);
  if (!parsedBase.success) {
    throw new HttpClientError('BLOCKED_URL', 'The local model server must be http://127.0.0.1:<port>');
  }
  const origin = new URL(parsedBase.data).origin;
  const transport = options.transport ?? createNodeTransport();
  const timeoutMs = options.timeoutMs ?? 120_000;
  const maxResponse = options.maxResponseBytes ?? 20 * 1024 * 1024;
  const maxRequest = options.maxRequestBytes ?? 10 * 1024 * 1024;
  const userAgent = `Rozgar/${options.version}`;

  function checkUrl(raw: string): URL {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new HttpClientError('BLOCKED_URL', 'Invalid URL');
    }
    if (
      url.protocol !== 'http:' ||
      url.hostname !== LOOPBACK_ADDRESS ||
      url.origin !== origin ||
      url.username !== '' ||
      url.password !== ''
    ) {
      throw new HttpClientError('BLOCKED_URL', 'Only the configured local model server may be contacted');
    }
    url.hash = '';
    return url;
  }

  async function request(
    method: 'GET' | 'POST',
    raw: string,
    payload: RequestPayload | undefined,
    opts: HttpRequestOptions | undefined,
  ): Promise<{ status: number; headers: Record<string, string>; data: Buffer }> {
    const url = checkUrl(raw);
    const timeout = AbortSignal.timeout(opts?.timeoutMs ?? timeoutMs);
    const signal = opts?.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts?.headers ?? {})) {
      const key = k.toLowerCase();
      if (/[\r\n\0]/.test(v) || !/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(key)) {
        throw new HttpClientError('BLOCKED_URL', 'Invalid request header');
      }
      if (!['host', 'content-length', 'connection', 'transfer-encoding', 'user-agent'].includes(key)) headers[key] = v;
    }
    headers['user-agent'] = userAgent;
    headers['accept-encoding'] = 'gzip, deflate, br';
    let body: Buffer | undefined;
    if (method === 'POST') {
      const encoded = encodePayload(payload ?? { kind: 'json', value: null });
      body = encoded.bytes;
      if (body.byteLength > maxRequest) throw new HttpClientError('TOO_LARGE', 'Request to the local model server is too large');
      if (encoded.forceType) headers['content-type'] = encoded.contentType;
      else headers['content-type'] ??= encoded.contentType;
      headers['content-length'] = String(body.byteLength);
    }
    const fail = (err: unknown): never => {
      if (isHttpClientError(err)) throw err;
      if (opts?.signal?.aborted) throw new HttpClientError('ABORTED', 'Request to the local model server was cancelled');
      if (timeout.aborted) throw new HttpClientError('TIMEOUT', 'The local model server timed out');
      throw new HttpClientError('NETWORK', 'The local model server is not reachable');
    };
    try {
      const res = await transport({ url, address: LOOPBACK_ADDRESS, family: 4, method, headers, ...(body ? { body } : {}), signal });
      const { data, decoded } = await readBody(res, maxResponse, LOOPBACK_ADDRESS);
      if (signal.aborted) fail(signal.reason);
      return { status: res.status, headers: normalizeHeaders(res.headers, decoded), data };
    } catch (err) {
      return fail(err);
    }
  }

  const json = (r: { status: number; headers: Record<string, string>; data: Buffer }): HttpResponse<unknown> => {
    let parsed: unknown = null;
    if (r.data.byteLength > 0) {
      try {
        parsed = JSON.parse(r.data.toString('utf8'));
      } catch {
        parsed = null;
      }
    }
    return { status: r.status, headers: r.headers, body: parsed };
  };

  return {
    getJson: async (url, opts) => json(await request('GET', url, undefined, opts)),
    postJson: async (url, body, opts) => json(await request('POST', url, { kind: 'json', value: body }, opts)),
    postForm: async (url, fields, opts) => json(await request('POST', url, { kind: 'form', value: fields }, opts)),
    getText: async (url, opts) => {
      const r = await request('GET', url, undefined, opts);
      return { status: r.status, headers: r.headers, body: r.data.toString('utf8') };
    },
  };
}
