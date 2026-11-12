import { Readable } from 'node:stream';
import type { Transport, TransportRequest, TransportResponse } from '../../src/main/net/transport';
import type { Resolver } from '../../src/main/net/http';

export interface FakeReply {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Buffer | Readable;
  /** Wait before responding (honours the request signal). */
  delayMs?: number;
}

export type FakeRoute = (req: TransportRequest) => FakeReply | Promise<FakeReply>;

export interface FakeTransport {
  transport: Transport;
  requests: TransportRequest[];
}

/** Routes by `host + pathname` (exact), e.g. `api.github.com/users/x`. Unknown routes return 404. */
export function fakeTransport(routes: Record<string, FakeRoute | FakeReply>): FakeTransport {
  const requests: TransportRequest[] = [];
  const transport: Transport = async (req) => {
    requests.push(req);
    const route = routes[`${req.url.hostname}${req.url.pathname}`];
    const reply: FakeReply = route === undefined ? { status: 404 } : typeof route === 'function' ? await route(req) : route;
    if (reply.delayMs) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, reply.delayMs);
        req.signal.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new Error('aborted'));
        });
      });
    }
    const body =
      reply.body instanceof Readable ? reply.body : Readable.from(reply.body === undefined ? [] : [Buffer.from(reply.body)]);
    const res: TransportResponse = { status: reply.status ?? 200, headers: reply.headers ?? {}, body };
    return res;
  };
  return { transport, requests };
}

/** A resolver with a fixed table; unknown hosts fail like NXDOMAIN. */
export function fakeResolver(table: Record<string, string | string[]>): Resolver & { calls: string[] } {
  const calls: string[] = [];
  const fn: Resolver = (host) => {
    calls.push(host);
    const entry = table[host];
    if (entry === undefined) return Promise.reject(new Error('ENOTFOUND'));
    const list = Array.isArray(entry) ? entry : [entry];
    return Promise.resolve(list.map((address) => ({ address, family: address.includes(':') ? (6 as const) : (4 as const) })));
  };
  return Object.assign(fn, { calls });
}

export const PUBLIC_IP = '140.82.112.5';
