/**
 * M1 tester B — HttpClient / loopback client SSRF probes (SECURITY §4.9).
 */
import { describe, expect, it } from 'vitest';
import { createHttpClient } from '../../../src/main/net/http';
import { createLoopbackHttpClient } from '../../../src/main/net/loopback';
import { isHttpClientError } from '../../../src/main/net/errors';
import { PUBLIC_IP, fakeResolver, fakeTransport } from '../../helpers/fake-transport';

const err = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);

describe('resolved-address policy', () => {
  const NON_PUBLIC = [
    '127.0.0.1', '127.255.255.254', '0.0.0.0', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1',
    '198.18.0.1', '224.0.0.1', '255.255.255.255', '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1', '::127.0.0.1',
    '64:ff9b::7f00:1', '64:ff9b::a9fe:a9fe', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '2001:db8::1',
  ];
  it.each(NON_PUBLIC)('refuses a host that resolves to %s and never connects', async (address) => {
    const ft = fakeTransport({});
    const http = createHttpClient({ version: 't', transport: ft.transport, resolver: fakeResolver({ 'api.github.com': address }) });
    const e = await err(http.getJson('https://api.github.com/x'));
    expect(isHttpClientError(e, 'BLOCKED_ADDRESS')).toBe(true);
    expect(ft.requests).toHaveLength(0);
  });

  it('a mixed answer (public + private) is refused as a whole', async () => {
    const ft = fakeTransport({});
    const http = createHttpClient({ version: 't', transport: ft.transport, resolver: fakeResolver({ 'api.github.com': [PUBLIC_IP, '10.0.0.1'] }) });
    expect(isHttpClientError(await err(http.getJson('https://api.github.com/x')), 'BLOCKED_ADDRESS')).toBe(true);
  });
});

describe('URL and redirect policy', () => {
  const http = (routes: Parameters<typeof fakeTransport>[0] = {}) => {
    const ft = fakeTransport(routes);
    return {
      ft,
      c: createHttpClient({ version: 't', transport: ft.transport, resolver: fakeResolver({ 'api.github.com': PUBLIC_IP, 'api.lever.co': PUBLIC_IP }) }),
    };
  };
  const BAD_URLS = [
    'http://api.github.com/', 'https://api.github.com:8443/', 'https://user:pw@api.github.com/', 'https://api.github.com./',
    'https://API.GITHUB.COM.evil.com/', 'https://127.0.0.1/', 'https://[::1]/', 'https://2130706433/', 'https://0x7f.1/',
    'file:///etc/passwd', 'https://api.github.com%2f@evil.com/', 'https://evil.com#@api.github.com/', 'https://evil.com\\@api.github.com/',
    'https://xn--pi-github-ffb.com/', 'ftp://api.github.com/',
  ];
  it.each(BAD_URLS)('refuses %s before any I/O', async (u) => {
    const { ft, c } = http();
    const e = await err(c.getText(u));
    expect(isHttpClientError(e)).toBe(true);
    expect(ft.requests).toHaveLength(0);
  });

  const BAD_LOCATIONS = ['http://api.lever.co/x', 'https://127.0.0.1/', 'https://evil.example.com/', '//evil.example.com/x', 'https://api.lever.co:444/', 'javascript:alert(1)', 'https://u:p@api.lever.co/'];
  it.each(BAD_LOCATIONS)('refuses a redirect to %s', async (location) => {
    const { ft, c } = http({ 'api.github.com/a': { status: 302, headers: { location } } });
    const e = await err(c.getText('https://api.github.com/a'));
    expect(isHttpClientError(e)).toBe(true);
    expect(ft.requests).toHaveLength(1);
  });

  it('header injection: CR/LF/NUL in values and bad names are refused; reserved headers cannot be overridden', async () => {
    const { ft, c } = http({ 'api.github.com/a': { status: 200 } });
    for (const headers of <Record<string, string>[]>[{ a: 'x\r\nhost: evil' }, { a: 'x\n' }, { a: 'x\u0000' }, { 'a b': 'x' }, { 'a:b': 'x' }, { 'é': 'x' }]) {
      expect(isHttpClientError(await err(c.getText('https://api.github.com/a', { headers })))).toBe(true);
    }
    await c.getText('https://api.github.com/a', { headers: { Host: 'evil.com', 'User-Agent': 'Me/1 john@example.com', 'Accept-Encoding': 'identity', 'Transfer-Encoding': 'chunked' } });
    const h = ft.requests.at(-1)!.headers;
    expect(h['host']).toBeUndefined();
    expect(h['user-agent']).toBe('Rozgar/t');
    expect(h['transfer-encoding']).toBeUndefined();
  });

  it('withAllowedHosts refuses local, single-label and IP hosts', () => {
    const { c } = http();
    for (const h of ['localhost', 'printer.local', 'intranet', '127.0.0.1', '[::1]', '10.0.0.1', 'foo.internal', '0x7f000001', 'router.lan', 'a/b']) {
      expect(() => c.withAllowedHosts([h]), h).toThrow();
    }
  });

  it("B1-B09: withAllowedHosts only accepts bare host names (no userinfo, path, query, fragment, port)", () => {
    const { c } = http();
    // Each of these would pass a naive `endsWith(".github.io")` check in a caller, yet allows evil.com.
    for (const h of ["me@evil.com", "evil.com#me.github.io", "evil.com/me.github.io", "evil.com?.github.io", "evil.com\\me.github.io", "evil.com:443"]) {
      expect(() => c.withAllowedHosts([h]), h).toThrow();
    }
  });
});

describe('Ollama loopback client', () => {
  const base = 'http://127.0.0.1:11434';
  it.each(['http://localhost:11434', 'http://127.0.0.2:11434', 'http://[::1]:11434', 'https://127.0.0.1:11434', 'http://127.0.0.1', 'http://0.0.0.0:11434', 'http://u:p@127.0.0.1:11434'])(
    'refuses base URL %s',
    (b) => {
      expect(() => createLoopbackHttpClient({ baseUrl: b, version: 't' })).toThrow();
    },
  );
  it('refuses other origins per request and returns a 3xx as-is (no follow)', async () => {
    const ft = fakeTransport({ '127.0.0.1/api/chat': { status: 307, headers: { location: 'https://evil.example.com/' } } });
    const c = createLoopbackHttpClient({ baseUrl: base, version: 't', transport: ft.transport });
    for (const u of ['http://127.0.0.1:11435/api/chat', 'http://localhost:11434/api/chat', 'https://api.anthropic.com/v1/messages']) {
      expect(isHttpClientError(await err(c.postJson(u, {})))).toBe(true);
    }
    const r = await c.postJson(`${base}/api/chat`, {});
    expect(r.status).toBe(307);
    expect(ft.requests).toHaveLength(1);
    expect(ft.requests[0]!.address).toBe('127.0.0.1');
  });
});
