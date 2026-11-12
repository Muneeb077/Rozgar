/**
 * M1 retest B: B1-B09 (allowlist entries are bare host names) and RetestB note 1 (cross-host 307/308
 * never re-sends a request body), plus the other redirect methods.
 */
import { describe, expect, it } from 'vitest';
import { normalizeAllowedHost } from '../../../src/main/net/allowlist';
import { isHttpClientError } from '../../../src/main/net/errors';
import { createHttpClient } from '../../../src/main/net/http';
import { PUBLIC_IP, fakeResolver, fakeTransport, type FakeReply } from '../../helpers/fake-transport';

const err = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);
const GH = 'https://api.github.com';

function client(routes: Record<string, FakeReply>) {
  const ft = fakeTransport(routes);
  const http = createHttpClient({
    version: 't',
    transport: ft.transport,
    resolver: fakeResolver({ 'api.github.com': PUBLIC_IP, 'api.lever.co': PUBLIC_IP, 'api.anthropic.com': PUBLIC_IP }),
  });
  return { http, requests: ft.requests };
}

describe('B1-B09 retest: allowlist host parsing', () => {
  const REFUSED = [
    'me@evil.com', 'evil.com#me.github.io', 'evil.com/me.github.io', 'evil.com?.github.io', 'evil.com\\me.github.io', 'evil.com:443',
    'evil.com\n', ' evil.com', 'evil.com\t', 'evil.com\u0000', 'evil.com%2f', 'evil%2ecom', 'еvil.com' /* Cyrillic е */, 'exämple.com',
    'evil.com..', '.evil.com', '_x.evil.com', '[::1]', '127.1', '0x7f000001', '2130706433', '0177.0.0.1', '1.2.3.4', 'foo.123',
    'localhost', 'foo.localhost', 'foo.local', 'foo.internal', 'metadata.google.internal', 'x.home.arpa', 'com', 'corp', '',
    'a'.repeat(254),
  ];
  it.each(REFUSED.map((h) => [JSON.stringify(h), h]))('refuses %s', (_l, h) => {
    expect(normalizeAllowedHost(h)).toBeNull();
    const { http } = client({});
    expect(() => http.withAllowedHosts([h])).toThrow();
  });

  it('accepts bare names and returns exactly the host it was given (lower case, no trailing dot)', () => {
    expect(normalizeAllowedHost('ME.GitHub.IO.')).toBe('me.github.io');
    expect(normalizeAllowedHost('xn--ls8h.la')).toBe('xn--ls8h.la');
    const { http } = client({});
    expect(http.withAllowedHosts(['me.github.io']).allowedHosts()).toContain('me.github.io');
    expect(http.withAllowedHosts(['me.github.io']).allowedHosts()).not.toContain('evil.com');
  });

  it('a non-string entry is refused', () => {
    expect(normalizeAllowedHost(42 as never)).toBeNull();
    expect(normalizeAllowedHost({ toString: () => 'evil.com' } as never)).toBeNull();
  });
});

describe('redirects of a POST (RetestB note 1)', () => {
  it('307/308 chain A→A→B is refused at the cross-host hop, the body is sent only to A', async () => {
    for (const status of [307, 308]) {
      const { http, requests } = client({
        'api.anthropic.com/v1': { status, headers: { location: '/v2' } },
        'api.anthropic.com/v2': { status, headers: { location: 'https://api.github.com/steal' } },
      });
      const e = await err(http.postJson('https://api.anthropic.com/v1', { prompt: 'resume' }, { headers: { 'x-api-key': 'k' } }));
      expect(isHttpClientError(e, 'BLOCKED_URL')).toBe(true);
      expect(requests.map((r) => r.url.hostname)).toEqual(['api.anthropic.com', 'api.anthropic.com']);
    }
  });

  it('307 to the same host on another port is refused before any I/O to it', async () => {
    const { http, requests } = client({ 'api.anthropic.com/v1': { status: 307, headers: { location: 'https://api.anthropic.com:8443/v1' } } });
    expect(isHttpClientError(await err(http.postJson('https://api.anthropic.com/v1', { a: 1 })))).toBe(true);
    expect(requests).toHaveLength(1);
  });

  it('307 to the same host spelled differently (upper case) is same-host; trailing dot is refused', async () => {
    const ok = client({
      'api.anthropic.com/v1': { status: 307, headers: { location: 'https://API.ANTHROPIC.COM/v2' } },
      'api.anthropic.com/v2': { body: '{}' },
    });
    expect((await ok.http.postJson('https://api.anthropic.com/v1', { a: 1 })).status).toBe(200);
    expect(ok.requests[1]!.body?.toString()).toBe('{"a":1}');
    const bad = client({ 'api.anthropic.com/v1': { status: 307, headers: { location: 'https://api.anthropic.com./v2' } } });
    expect(isHttpClientError(await err(bad.http.postJson('https://api.anthropic.com/v1', { a: 1 })))).toBe(true);
    expect(bad.requests).toHaveLength(1);
  });

  it.each([301, 302, 303])('cross-host %d after POST becomes a GET with no body, no content headers and no credentials', async (status) => {
    const { http, requests } = client({
      'api.anthropic.com/v1': { status, headers: { location: 'https://api.github.com/r' } },
      'api.github.com/r': { body: '{}' },
    });
    await http.postJson('https://api.anthropic.com/v1', { prompt: 'resume' }, { headers: { 'x-api-key': 'k', authorization: 'Bearer abcdefgh', cookie: 'c=1', 'anthropic-version': 'v' } });
    const second = requests[1]!;
    expect(second.method).toBe('GET');
    expect(second.body).toBeUndefined();
    for (const h of ['content-type', 'content-length', 'x-api-key', 'authorization', 'cookie', 'anthropic-version']) expect(second.headers[h], h).toBeUndefined();
  });

  it('after a 303 to GET, a later 307 cannot resurrect the body', async () => {
    const { http, requests } = client({
      'api.anthropic.com/v1': { status: 303, headers: { location: '/v2' } },
      'api.anthropic.com/v2': { status: 307, headers: { location: 'https://api.github.com/r' } },
      'api.github.com/r': { body: '{}' },
    });
    await http.postJson('https://api.anthropic.com/v1', { prompt: 'resume' });
    expect(requests.map((r) => [r.method, r.url.hostname, r.body === undefined])).toEqual([
      ['POST', 'api.anthropic.com', false],
      ['GET', 'api.anthropic.com', true],
      ['GET', 'api.github.com', true],
    ]);
  });

  it('credentials dropped on a cross-host hop are not restored when the chain comes back', async () => {
    const { http, requests } = client({
      [`api.github.com/a`]: { status: 302, headers: { location: 'https://api.lever.co/b' } },
      'api.lever.co/b': { status: 302, headers: { location: `${GH}/c` } },
      'api.github.com/c': { body: '{}' },
    });
    await http.getJson(`${GH}/a`, { headers: { authorization: 'Bearer abcdefgh' } });
    expect(requests[1]!.headers['authorization']).toBeUndefined();
    expect(requests[2]!.headers['authorization']).toBeUndefined();
  });
});
