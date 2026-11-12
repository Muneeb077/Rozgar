/**
 * M1-1 HttpClient (SECURITY §4.9, SYSTEM_DESIGN §5.2): scheme, allowlist, resolved-address checks,
 * redirects, size caps, timeouts, cancellation, headers. Fake transport + resolver, plus one real
 * local HTTPS server to prove the socket goes to the checked IP with TLS verified on the host name.
 */
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HttpClientError, createHttpClient, type HttpClientOptions, type RozgarHttpClient } from '../../../src/main/net';
import { createNodeTransport } from '../../../src/main/net/transport';
import { PUBLIC_IP, fakeResolver, fakeTransport, type FakeRoute } from '../../helpers/fake-transport';

const GH = 'https://api.github.com';

function client(routes: Record<string, FakeRoute | object>, extra: Partial<HttpClientOptions> = {}) {
  const t = fakeTransport(routes);
  const resolver = fakeResolver({
    'api.github.com': PUBLIC_IP,
    'api.lever.co': '34.120.1.1',
    'jooble.org': '104.18.1.1',
    'portfolio.example.com': '93.184.216.34',
  });
  const http = createHttpClient({ version: '0.1.0', resolver, transport: t.transport, ...extra });
  return { http, ...t, resolver };
}

async function rejection(p: Promise<unknown>): Promise<HttpClientError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(HttpClientError);
    return err as HttpClientError;
  }
  throw new Error('expected a rejection');
}

describe('HttpClient: URL policy', () => {
  it.each([
    ['http://api.github.com/x', 'BLOCKED_URL'],
    ['ftp://api.github.com/x', 'BLOCKED_URL'],
    ['file:///etc/passwd', 'BLOCKED_URL'],
    ['data:text/plain,hi', 'BLOCKED_URL'],
    ['https://user:pw@api.github.com/x', 'BLOCKED_URL'],
    ['https://api.github.com:8443/x', 'BLOCKED_URL'],
    ['not a url', 'BLOCKED_URL'],
    ['https://evil.example.com/x', 'BLOCKED_HOST'],
    ['https://github.com/x', 'BLOCKED_HOST'],
    ['https://sub.api.github.com/x', 'BLOCKED_HOST'],
    ['https://api.github.com.evil.com/x', 'BLOCKED_HOST'],
    ['https://127.0.0.1/x', 'BLOCKED_HOST'],
    ['https://[::1]/x', 'BLOCKED_HOST'],
    ['https://140.82.112.5/x', 'BLOCKED_HOST'],
    ['https://localhost/x', 'BLOCKED_HOST'],
  ])('rejects %s (%s) without any network activity', async (url, code) => {
    const { http, requests, resolver } = client({});
    expect((await rejection(http.getJson(url))).code).toBe(code);
    expect(requests).toHaveLength(0);
    expect(resolver.calls).toHaveLength(0);
  });

  it('accepts allowlisted hosts case-insensitively; refuses the trailing-dot form', async () => {
    const { http } = client({ 'api.github.com/ok': { body: '{"a":1}' } });
    expect((await http.getJson('https://API.GitHub.com/ok')).body).toEqual({ a: 1 });
    expect((await rejection(http.getJson('https://api.github.com./ok'))).code).toBe('BLOCKED_HOST');
  });

  it('withAllowedHosts adds a host to a new client only', async () => {
    const { http } = client({ 'portfolio.example.com/': { body: 'hi' } });
    const scoped = http.withAllowedHosts(['portfolio.example.com']);
    expect((await scoped.getText('https://portfolio.example.com/')).body).toBe('hi');
    expect((await rejection(http.getText('https://portfolio.example.com/'))).code).toBe('BLOCKED_HOST');
    expect(scoped.allowedHosts()).toContain('portfolio.example.com');
  });

  it.each(['localhost', '127.0.0.1', 'printer.local', '10.0.0.1', 'intranet', 'a/b', ''])(
    'withAllowedHosts refuses non-public host %j',
    (host) => {
      const { http } = client({});
      expect(() => http.withAllowedHosts([host])).toThrow();
    },
  );

  it('error messages name the host only, never the path or query (Jooble key in path)', async () => {
    const { http } = client({}, { resolver: fakeResolver({ 'jooble.org': '10.0.0.5' }) });
    const err = await rejection(http.postJson('https://jooble.org/api/SECRET-KEY-123?x=SECRET2', {}));
    expect(err.code).toBe('BLOCKED_ADDRESS');
    expect(err.message).not.toMatch(/SECRET/);
    expect(err.host).toBe('jooble.org');
  });
});

describe('HttpClient: resolved address checks (DNS rebinding)', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '192.168.0.10',
    '172.16.0.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    'fe80::1',
    'fc00::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '64:ff9b::a00:1',
  ])('rejects a host that resolves to %s', async (ip) => {
    const { http, requests } = client({}, { resolver: fakeResolver({ 'api.github.com': ip }) });
    expect((await rejection(http.getJson(`${GH}/x`))).code).toBe('BLOCKED_ADDRESS');
    expect(requests).toHaveLength(0);
  });

  it('rejects when any of several answers is private', async () => {
    const { http, requests } = client({}, { resolver: fakeResolver({ 'api.github.com': [PUBLIC_IP, '127.0.0.1'] }) });
    expect((await rejection(http.getJson(`${GH}/x`))).code).toBe('BLOCKED_ADDRESS');
    expect(requests).toHaveLength(0);
  });

  it('connects to the address it checked', async () => {
    const { http, requests } = client({ 'api.github.com/x': { body: '{}' } });
    await http.getJson(`${GH}/x`);
    expect(requests[0]!.address).toBe(PUBLIC_IP);
    expect(requests[0]!.url.hostname).toBe('api.github.com');
  });

  it('resolves again on every request (a later rebind to a private IP is caught)', async () => {
    let n = 0;
    const resolver = Object.assign(
      (host: string) => {
        expect(host).toBe('api.github.com');
        n += 1;
        return Promise.resolve([{ address: n === 1 ? PUBLIC_IP : '127.0.0.1', family: 4 as const }]);
      },
      { calls: [] },
    );
    const { http } = client({ 'api.github.com/x': { body: '{}' } }, { resolver });
    expect((await http.getJson(`${GH}/x`)).status).toBe(200);
    expect((await rejection(http.getJson(`${GH}/x`))).code).toBe('BLOCKED_ADDRESS');
  });

  it('DNS failure is DNS_FAILED', async () => {
    const { http } = client({}, { resolver: fakeResolver({}) });
    expect((await rejection(http.getJson(`${GH}/x`))).code).toBe('DNS_FAILED');
  });
});

describe('HttpClient: redirects', () => {
  it('follows a redirect to another allowlisted host, re-checking it', async () => {
    const { http, requests } = client({
      'api.github.com/a': { status: 302, headers: { location: 'https://api.lever.co/b' } },
      'api.lever.co/b': { body: '{"ok":true}' },
    });
    const res = await http.getJson(`${GH}/a`);
    expect(res.body).toEqual({ ok: true });
    expect(requests.map((r) => r.address)).toEqual([PUBLIC_IP, '34.120.1.1']);
  });

  it.each([
    ['http://api.lever.co/b', 'BLOCKED_URL'],
    ['https://evil.example.com/', 'BLOCKED_HOST'],
    ['https://127.0.0.1/', 'BLOCKED_HOST'],
    ['https://169.254.169.254/latest/meta-data', 'BLOCKED_HOST'],
    ['file:///etc/passwd', 'BLOCKED_URL'],
  ])('refuses a redirect to %s', async (location, code) => {
    const { http, requests } = client({
      'api.github.com/a': { status: 301, headers: { location } },
    });
    expect((await rejection(http.getJson(`${GH}/a`))).code).toBe(code);
    expect(requests).toHaveLength(1);
  });

  it('refuses a redirect to an allowlisted host that now resolves privately', async () => {
    const resolver = fakeResolver({ 'api.github.com': PUBLIC_IP, 'api.lever.co': '192.168.1.1' });
    const { http, requests } = client(
      { 'api.github.com/a': { status: 307, headers: { location: 'https://api.lever.co/b' } } },
      { resolver },
    );
    expect((await rejection(http.getJson(`${GH}/a`))).code).toBe('BLOCKED_ADDRESS');
    expect(requests).toHaveLength(1);
  });

  it('stops after the redirect limit', async () => {
    const { http, requests } = client(
      { 'api.github.com/loop': { status: 302, headers: { location: '/loop' } } },
      { maxRedirects: 3 },
    );
    expect((await rejection(http.getJson(`${GH}/loop`))).code).toBe('TOO_MANY_REDIRECTS');
    expect(requests).toHaveLength(4);
  });

  it('drops credential headers when a redirect changes host, keeps them on the same host', async () => {
    const { http, requests } = client({
      'api.github.com/a': { status: 302, headers: { location: '/b' } },
      'api.github.com/b': { status: 302, headers: { location: 'https://api.lever.co/c' } },
      'api.lever.co/c': { body: '{}' },
    });
    await http.getJson(`${GH}/a`, { headers: { Authorization: 'Bearer t0ken', 'X-Api-Key': 'k' } });
    expect(requests[1]!.headers['authorization']).toBe('Bearer t0ken');
    expect(requests[2]!.headers['authorization']).toBeUndefined();
    expect(requests[2]!.headers['x-api-key']).toBeUndefined();
  });

  it('303 after POST becomes a GET without body; 307 keeps the POST', async () => {
    const { http, requests } = client({
      'api.github.com/p303': { status: 303, headers: { location: '/r' } },
      'api.github.com/p307': { status: 307, headers: { location: '/r' } },
      'api.github.com/r': { body: '{}' },
    });
    await http.postJson(`${GH}/p303`, { a: 1 });
    expect(requests[1]!.method).toBe('GET');
    expect(requests[1]!.body).toBeUndefined();
    await http.postJson(`${GH}/p307`, { a: 1 });
    expect(requests[3]!.method).toBe('POST');
    expect(requests[3]!.body?.toString()).toBe('{"a":1}');
  });

  it('a cross-host 307/308 after POST is refused without re-sending the body; a GET still follows', async () => {
    for (const status of [307, 308]) {
      const { http, requests } = client({
        'api.github.com/p': { status, headers: { location: 'https://api.lever.co/r' } },
        'api.lever.co/r': { body: '{}' },
      });
      expect((await rejection(http.postJson(`${GH}/p`, { prompt: 'secret' }))).code).toBe('BLOCKED_URL');
      expect(requests.map((r) => r.url.hostname)).toEqual(['api.github.com']);
      const res = await http.getJson(`${GH}/p`);
      expect(res.status).toBe(200);
      expect(requests.map((r) => r.url.hostname)).toEqual(['api.github.com', 'api.github.com', 'api.lever.co']);
    }
  });

  it('a 3xx without Location resolves as a normal response', async () => {
    const { http } = client({ 'api.github.com/nm': { status: 304, headers: { etag: '"x"' } } });
    const res = await http.getJson(`${GH}/nm`);
    expect(res).toEqual({ status: 304, headers: { etag: '"x"' }, body: null });
  });
});

describe('HttpClient: bodies, caps, timeouts, cancellation', () => {
  it('every HTTP status resolves', async () => {
    const { http } = client({
      'api.github.com/429': { status: 429, headers: { 'retry-after': '7' }, body: '{"e":1}' },
      'api.github.com/500': { status: 500, body: 'oops' },
    });
    expect(await http.getJson(`${GH}/429`)).toEqual({ status: 429, headers: { 'retry-after': '7' }, body: { e: 1 } });
    expect((await http.getJson(`${GH}/500`)).body).toBeNull();
    expect((await http.getText(`${GH}/500`)).body).toBe('oops');
  });

  it('lower-cases response header names and joins repeated headers', async () => {
    const t = fakeTransport({});
    const http = createHttpClient({
      version: '1.2.3',
      resolver: fakeResolver({ 'api.github.com': PUBLIC_IP }),
      transport: async (req) => ({
        ...(await t.transport(req)),
        status: 200,
        headers: { 'X-RateLimit-Remaining': '9', 'Set-Cookie': ['a=1', 'b=2'] },
      }),
    });
    const res = await http.getText(`${GH}/h`);
    expect(res.headers).toEqual({ 'x-ratelimit-remaining': '9', 'set-cookie': 'a=1, b=2' });
  });

  it('rejects a body over the cap (declared or streamed)', async () => {
    const big = 'x'.repeat(2000);
    const { http } = client(
      {
        'api.github.com/declared': { headers: { 'content-length': '5000' }, body: big },
        'api.github.com/streamed': { body: Readable.from([Buffer.from(big), Buffer.from(big)]) },
      },
      { maxResponseBytes: 1000 },
    );
    expect((await rejection(http.getText(`${GH}/declared`))).code).toBe('TOO_LARGE');
    expect((await rejection(http.getText(`${GH}/streamed`))).code).toBe('TOO_LARGE');
  });

  it('caps the decoded size of a compressed body (zip bomb)', async () => {
    const bomb = gzipSync(Buffer.alloc(5_000_000, 0));
    expect(bomb.byteLength).toBeLessThan(20_000);
    const { http } = client(
      { 'api.github.com/bomb': { headers: { 'content-encoding': 'gzip' }, body: bomb } },
      { maxResponseBytes: 100_000 },
    );
    expect((await rejection(http.getText(`${GH}/bomb`))).code).toBe('TOO_LARGE');
  });

  it('decodes gzip and drops content-encoding from the returned headers', async () => {
    const { http } = client({
      'api.github.com/gz': { headers: { 'content-encoding': 'gzip', etag: 'e' }, body: gzipSync('{"z":1}') },
    });
    const res = await http.getJson(`${GH}/gz`);
    expect(res.body).toEqual({ z: 1 });
    expect(res.headers).toEqual({ etag: 'e' });
  });

  it('rejects an oversized request body before sending', async () => {
    const { http, requests } = client({}, { maxRequestBytes: 100 });
    expect((await rejection(http.postJson(`${GH}/p`, { s: 'y'.repeat(200) }))).code).toBe('TOO_LARGE');
    expect(requests).toHaveLength(0);
  });

  it('times out (TIMEOUT), per client and per request', async () => {
    const { http } = client({ 'api.github.com/slow': { delayMs: 2000, body: '{}' } }, { timeoutMs: 50 });
    expect((await rejection(http.getJson(`${GH}/slow`))).code).toBe('TIMEOUT');
    const { http: h2 } = client({ 'api.github.com/slow': { delayMs: 2000, body: '{}' } });
    expect((await rejection(h2.getJson(`${GH}/slow`, { timeoutMs: 30 }))).code).toBe('TIMEOUT');
  });

  it('honours the caller AbortSignal (ABORTED), including an already-aborted one', async () => {
    const { http, requests } = client({ 'api.github.com/slow': { delayMs: 2000, body: '{}' } });
    const ac = new AbortController();
    const p = http.getJson(`${GH}/slow`, { signal: ac.signal });
    setTimeout(() => ac.abort(), 20);
    expect((await rejection(p)).code).toBe('ABORTED');
    const before = requests.length;
    expect((await rejection(http.getJson(`${GH}/slow`, { signal: AbortSignal.abort() }))).code).toBe('ABORTED');
    expect(requests.length).toBe(before);
  });

  it('a transport failure is NETWORK', async () => {
    const http = createHttpClient({
      version: '0',
      resolver: fakeResolver({ 'api.github.com': PUBLIC_IP }),
      transport: () => Promise.reject(new Error('ECONNRESET')),
    });
    expect((await rejection(http.getJson(`${GH}/x`))).code).toBe('NETWORK');
  });
});

describe('HttpClient: request headers', () => {
  it('sends a generic User-Agent that callers cannot override, and lower-cases names', async () => {
    const { http, requests } = client({ 'api.github.com/x': { body: '{}' } }, { version: '0.1.0' });
    await http.getJson(`${GH}/x`, {
      headers: { 'User-Agent': 'Mozilla muneeb@example.com', 'If-None-Match': '"abc"', Host: 'evil.com' },
    });
    const h = requests[0]!.headers;
    expect(h['user-agent']).toBe('Rozgar/0.1.0');
    expect(h['if-none-match']).toBe('"abc"');
    expect(h['host']).toBeUndefined();
    expect(Object.keys(h).every((k) => k === k.toLowerCase())).toBe(true);
  });

  it('rejects header injection', async () => {
    const { http } = client({});
    expect((await rejection(http.getJson(`${GH}/x`, { headers: { 'x-a': 'v\r\nInjected: 1' } }))).code).toBe(
      'BLOCKED_URL',
    );
    expect((await rejection(http.getJson(`${GH}/x`, { headers: { 'bad name': 'v' } }))).code).toBe('BLOCKED_URL');
  });

  it('postJson sends JSON with content-type and length', async () => {
    const { http, requests } = client({ 'api.github.com/p': { body: '{"ok":1}' } });
    expect((await http.postJson(`${GH}/p`, { q: 'é' })).body).toEqual({ ok: 1 });
    expect(requests[0]!.headers['content-type']).toBe('application/json');
    expect(requests[0]!.headers['content-length']).toBe(String(Buffer.byteLength('{"q":"é"}')));
  });
});

describe('HttpClient: rate limiter integration', () => {
  it('acquires a token per hop, keyed by host', async () => {
    const hosts: string[] = [];
    const { http } = client(
      {
        'api.github.com/a': { status: 302, headers: { location: 'https://api.lever.co/b' } },
        'api.lever.co/b': { body: '{}' },
      },
      {
        rateLimiter: {
          acquire: (h) => {
            hosts.push(h);
            return Promise.resolve();
          },
          tryAcquire: () => true,
        },
      },
    );
    await http.getJson(`${GH}/a`);
    expect(hosts).toEqual(['api.github.com', 'api.lever.co']);
  });
});

describe('HttpClient over a real local HTTPS server', () => {
  const fixtures = join(import.meta.dirname, '..', '..', 'fixtures', 'net');
  let server: Server;
  let port: number;
  let http: RozgarHttpClient;
  let seen: { host: string | undefined; url: string | undefined; ua: string | undefined }[] = [];

  beforeAll(async () => {
    server = createServer(
      { key: readFileSync(join(fixtures, 'server.key')), cert: readFileSync(join(fixtures, 'server.crt')) },
      (req, res) => {
        seen.push({ host: req.headers.host, url: req.url, ua: req.headers['user-agent'] });
        if (req.url === '/big') {
          res.writeHead(200);
          for (let i = 0; i < 100; i++) res.write('x'.repeat(10_000));
          res.end();
          return;
        }
        if (req.url === '/hang') return; // never answers
        res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"v1"' });
        res.end(JSON.stringify({ path: req.url }));
      },
    );
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
    const base = createNodeTransport({ ca: readFileSync(join(fixtures, 'ca.crt')) });
    http = createHttpClient({
      version: '9.9.9',
      // DNS says api.github.com is a public IP; the transport is pointed at the local port.
      resolver: fakeResolver({ 'api.github.com': '127.0.0.1', 'boards-api.greenhouse.io': '127.0.0.1' }),
      // Tests only: widen the address policy to loopback so the local server is reachable.
      isAllowedAddress: (a) => a === '127.0.0.1',
      transport: (req) => {
        const url = new URL(req.url);
        url.port = String(port);
        return base({ ...req, url });
      },
      maxResponseBytes: 50_000,
      timeoutMs: 1000,
    });
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('connects to the checked IP with TLS verified for the host name', async () => {
    seen = [];
    const res = await http.getJson('https://api.github.com/users/octocat?x=1');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ path: '/users/octocat?x=1' });
    expect(res.headers['etag']).toBe('"v1"');
    expect(seen[0]!.ua).toBe('Rozgar/9.9.9');
    expect(seen[0]!.host).toMatch(/^api\.github\.com/);
  });

  it('fails TLS when the certificate is not trusted (default trust store)', async () => {
    const untrusted = createHttpClient({
      version: '0',
      resolver: fakeResolver({ 'api.github.com': '127.0.0.1' }),
      isAllowedAddress: () => true,
      transport: (req) => {
        const url = new URL(req.url);
        url.port = String(port);
        return createNodeTransport()({ ...req, url });
      },
    });
    expect((await rejection(untrusted.getJson('https://api.github.com/x'))).code).toBe('NETWORK');
  });

  it('enforces the size cap on a real stream', async () => {
    expect((await rejection(http.getText('https://api.github.com/big'))).code).toBe('TOO_LARGE');
  });

  it('times out on a server that never answers', async () => {
    expect((await rejection(http.getText('https://api.github.com/hang'))).code).toBe('TIMEOUT');
  });

  it('the default address policy refuses the loopback server', async () => {
    const strict = createHttpClient({
      version: '0',
      resolver: fakeResolver({ 'api.github.com': '127.0.0.1' }),
    });
    expect((await rejection(strict.getJson('https://api.github.com/x'))).code).toBe('BLOCKED_ADDRESS');
  });
});
