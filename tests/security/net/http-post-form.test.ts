/**
 * `HttpClient.postForm` (B2-03): `application/x-www-form-urlencoded` POST with the same guarantees as
 * `postJson`: allowlist, https/port/credential checks, DNS address check, request/response caps,
 * redirect rules (303 → GET without body, no cross-host 307/308 body resend, credential headers
 * dropped across hosts), and no URL or body in error messages.
 */
import { describe, expect, it } from 'vitest';
import { HttpClientError, createHttpClient, createLoopbackHttpClient, type HttpClientOptions } from '../../../src/main/net';
import { PUBLIC_IP, fakeResolver, fakeTransport, type FakeRoute } from '../../helpers/fake-transport';

const GH = 'https://api.github.com';
const SECRET = 'GOCSPX-formSecretCanary_0001';

function client(routes: Record<string, FakeRoute | object>, extra: Partial<HttpClientOptions> = {}) {
  const t = fakeTransport(routes);
  const resolver = fakeResolver({ 'api.github.com': PUBLIC_IP, 'api.lever.co': '34.120.1.1', 'evil.example.com': '10.0.0.1' });
  const http = createHttpClient({ version: '0.1.0', resolver, transport: t.transport, ...extra });
  return { http, ...t };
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

describe('postForm', () => {
  it('encodes fields as x-www-form-urlencoded (UTF-8, + for space) and parses a JSON answer', async () => {
    const { http, requests } = client({ 'api.github.com/t': { body: '{"ok":true}' } });
    const res = await http.postForm(`${GH}/t`, { grant_type: 'authorization_code', code: '4/a b&c=d', name: 'Zoë', empty: '' });
    expect(res).toMatchObject({ status: 200, body: { ok: true } });
    const req = requests[0]!;
    expect(req.method).toBe('POST');
    expect(req.headers['content-type']).toBe('application/x-www-form-urlencoded');
    const text = req.body!.toString('utf8');
    expect(text).toBe('grant_type=authorization_code&code=4%2Fa+b%26c%3Dd&name=Zo%C3%AB&empty=');
    expect(req.headers['content-length']).toBe(String(Buffer.byteLength(text)));
    expect(Object.fromEntries(new URLSearchParams(text))).toEqual({ grant_type: 'authorization_code', code: '4/a b&c=d', name: 'Zoë', empty: '' });
    expect(req.headers['user-agent']).toBe('Rozgar/0.1.0');
  });

  it('a caller cannot change the content type', async () => {
    const { http, requests } = client({ 'api.github.com/t': { body: '{}' } });
    await http.postForm(`${GH}/t`, { a: '1' }, { headers: { 'Content-Type': 'application/json' } });
    expect(requests[0]!.headers['content-type']).toBe('application/x-www-form-urlencoded');
  });

  it.each([
    ['an array', ['a']],
    ['a number value', { a: 1 }],
    ['a nested object', { a: { b: 'c' } }],
    ['null', null],
    ['a class instance', new URLSearchParams('a=1')],
  ])('refuses %s as fields, before any request', async (_label, fields) => {
    const { http, requests } = client({ 'api.github.com/t': { body: '{}' } });
    expect((await rejection(http.postForm(`${GH}/t`, fields as unknown as Record<string, string>))).code).toBe('BLOCKED_URL');
    expect(requests).toHaveLength(0);
  });

  it('a __proto__ key is sent as an ordinary field and pollutes nothing', async () => {
    const { http, requests } = client({ 'api.github.com/t': { body: '{}' } });
    const fields = JSON.parse('{"__proto__":"x","a":"1"}') as Record<string, string>;
    await http.postForm(`${GH}/t`, fields);
    expect(requests[0]!.body!.toString()).toBe('__proto__=x&a=1');
    expect(({} as Record<string, unknown>)['x']).toBeUndefined();
  });

  it('enforces the same URL policy as postJson', async () => {
    const { http, requests } = client({});
    for (const url of ['http://api.github.com/t', 'https://u:p@api.github.com/t', 'https://api.github.com:8443/t', 'https://example.org/t', 'https://140.82.112.5/t']) {
      const err = await rejection(http.postForm(url, { secret: SECRET }));
      expect(['BLOCKED_URL', 'BLOCKED_HOST']).toContain(err.code);
      expect(err.message).not.toContain(SECRET);
    }
    expect(requests).toHaveLength(0);
  });

  it('refuses a host that resolves to a private address', async () => {
    const { http, requests } = client({}, { allowedHosts: ['evil.example.com'] });
    expect((await rejection(http.postForm('https://evil.example.com/t', { a: '1' }))).code).toBe('BLOCKED_ADDRESS');
    expect(requests).toHaveLength(0);
  });

  it('caps the request size', async () => {
    const { http, requests } = client({ 'api.github.com/t': { body: '{}' } }, { maxRequestBytes: 100 });
    expect((await rejection(http.postForm(`${GH}/t`, { a: 'x'.repeat(200) }))).code).toBe('TOO_LARGE');
    expect(requests).toHaveLength(0);
  });

  it('caps the response size', async () => {
    const { http } = client({ 'api.github.com/t': { body: 'x'.repeat(500) } }, { maxResponseBytes: 100 });
    expect((await rejection(http.postForm(`${GH}/t`, { a: '1' }))).code).toBe('TOO_LARGE');
  });

  it('303 turns into a GET without the form body', async () => {
    const { http, requests } = client({
      'api.github.com/p': { status: 303, headers: { location: '/r' } },
      'api.github.com/r': { body: '{}' },
    });
    await http.postForm(`${GH}/p`, { secret: SECRET });
    expect(requests[1]!.method).toBe('GET');
    expect(requests[1]!.body).toBeUndefined();
    expect(requests[1]!.headers['content-type']).toBeUndefined();
  });

  it('same-host 307 re-sends the form; cross-host 307/308 is refused without re-sending it', async () => {
    const same = client({ 'api.github.com/p': { status: 307, headers: { location: '/r' } }, 'api.github.com/r': { body: '{}' } });
    await same.http.postForm(`${GH}/p`, { a: '1' });
    expect(same.requests[1]!.body!.toString()).toBe('a=1');
    expect(same.requests[1]!.headers['content-type']).toBe('application/x-www-form-urlencoded');
    for (const status of [307, 308]) {
      const { http, requests } = client({
        'api.github.com/p': { status, headers: { location: 'https://api.lever.co/r' } },
        'api.lever.co/r': { body: '{}' },
      });
      const err = await rejection(http.postForm(`${GH}/p`, { client_secret: SECRET }));
      expect(err.code).toBe('BLOCKED_URL');
      expect(err.message).not.toContain(SECRET);
      expect(requests.map((r) => r.url.hostname)).toEqual(['api.github.com']);
    }
  });

  it('a cross-host 302 drops credential headers and the body', async () => {
    const { http, requests } = client({
      'api.github.com/p': { status: 302, headers: { location: 'https://api.lever.co/r' } },
      'api.lever.co/r': { body: '{}' },
    });
    await http.postForm(`${GH}/p`, { a: '1' }, { headers: { authorization: `Bearer ${SECRET}` } });
    expect(requests[1]!.url.hostname).toBe('api.lever.co');
    expect(requests[1]!.method).toBe('GET');
    expect(requests[1]!.body).toBeUndefined();
    expect(requests[1]!.headers['authorization']).toBeUndefined();
  });

  it('the loopback (Ollama) client implements postForm under its own origin rule', async () => {
    const t = fakeTransport({ '127.0.0.1/api': { body: '{"ok":1}' } });
    const local = createLoopbackHttpClient({ baseUrl: 'http://127.0.0.1:11434', version: '0', transport: t.transport });
    expect((await local.postForm('http://127.0.0.1:11434/api', { a: 'b c' })).body).toEqual({ ok: 1 });
    expect(t.requests[0]!.body!.toString()).toBe('a=b+c');
    expect(t.requests[0]!.headers['content-type']).toBe('application/x-www-form-urlencoded');
    await expect(local.postForm('http://127.0.0.1:9999/api', { a: '1' })).rejects.toThrow(HttpClientError);
  });
});
