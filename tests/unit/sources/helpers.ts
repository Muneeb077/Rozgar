import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { HttpClient, HttpRequestOptions, HttpResponse, SourceContext } from '../../../src/shared/contracts';

/** Test-only transport: every adapter request lands here; nothing reaches a socket. */

const FIXTURE_DIR = fileURLToPath(new URL('../../fixtures/sources/', import.meta.url));

export function fixtureText(name: string): string {
  return readFileSync(FIXTURE_DIR + name, 'utf8');
}

export function fixtureJson(name: string): unknown {
  return JSON.parse(fixtureText(name)) as unknown;
}

export interface FakeRequest {
  method: 'getJson' | 'postJson' | 'postForm' | 'getText';
  url: string;
  body?: unknown;
  options?: HttpRequestOptions;
}

export type Handler = (req: FakeRequest) => HttpResponse<unknown> | Promise<HttpResponse<unknown>>;

export class FakeHttpClient implements HttpClient {
  readonly requests: FakeRequest[] = [];
  constructor(private readonly handler: Handler) {}

  getJson(url: string, options?: HttpRequestOptions): Promise<HttpResponse<unknown>> {
    return this.call({ method: 'getJson', url, options });
  }
  postJson(url: string, body: unknown, options?: HttpRequestOptions): Promise<HttpResponse<unknown>> {
    return this.call({ method: 'postJson', url, body, options });
  }
  postForm(url: string, fields: Record<string, string>, options?: HttpRequestOptions): Promise<HttpResponse<unknown>> {
    return this.call({ method: 'postForm', url, body: fields, options });
  }
  async getText(url: string, options?: HttpRequestOptions): Promise<HttpResponse<string>> {
    const res = await this.call({ method: 'getText', url, options });
    return res as HttpResponse<string>;
  }
  private async call(req: FakeRequest): Promise<HttpResponse<unknown>> {
    this.requests.push(req);
    return this.handler(req);
  }
}

export function respond(body: unknown, status = 200, headers: Record<string, string> = {}): HttpResponse<unknown> {
  return { status, headers, body };
}

/** Routes by URL substring (first match wins); unknown URLs throw like an allowlist violation. */
export function routes(table: Array<[string | RegExp, Handler | HttpResponse<unknown>]>): Handler {
  return (req) => {
    for (const [pattern, handler] of table) {
      const hit = typeof pattern === 'string' ? req.url.includes(pattern) : pattern.test(req.url);
      if (hit) return typeof handler === 'function' ? handler(req) : handler;
    }
    throw new Error(`unexpected request in test: ${req.method} ${req.url}`);
  };
}

export const NOW = new Date('2026-11-10T12:00:00.000Z');

export function makeCtx(http: HttpClient, signal: AbortSignal = new AbortController().signal): SourceContext {
  return { http, signal, now: () => NOW };
}

export function timeoutError(): Error {
  const e = new Error('The operation was aborted due to timeout');
  e.name = 'TimeoutError';
  return e;
}
