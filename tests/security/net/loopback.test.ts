/** M1-1 Ollama exception (SECURITY §4.9): plain http only to the configured 127.0.0.1 port. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HttpClientError, createLoopbackHttpClient } from '../../../src/main/net';
import { fakeTransport } from '../../helpers/fake-transport';

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(HttpClientError);
    return (err as HttpClientError).code;
  }
  return 'resolved';
}

describe('loopback client: configuration', () => {
  it.each([
    'http://localhost:11434',
    'https://127.0.0.1:11434',
    'http://127.0.0.2:11434',
    'http://0.0.0.0:11434',
    'http://[::1]:11434',
    'http://127.0.0.1',
    'http://127.0.0.1:11434/api',
    'http://user@127.0.0.1:11434',
    'http://127.0.0.1:99999',
    'http://example.com:11434',
  ])('refuses base URL %s', (baseUrl) => {
    expect(() => createLoopbackHttpClient({ baseUrl, version: '0' })).toThrow(HttpClientError);
  });
});

describe('loopback client: requests', () => {
  const t = fakeTransport({ '127.0.0.1/api/tags': { body: '{"models":[]}' } });
  const client = createLoopbackHttpClient({ baseUrl: 'http://127.0.0.1:11434/', version: '0.1.0', transport: t.transport });

  it.each([
    'http://127.0.0.1:11435/api/tags',
    'http://localhost:11434/api/tags',
    'https://127.0.0.1:11434/api/tags',
    'http://10.0.0.1:11434/api/tags',
    'https://api.anthropic.com/v1/messages',
    'http://u:p@127.0.0.1:11434/api/tags',
    'garbage',
  ])('refuses %s', async (url) => {
    const before = t.requests.length;
    expect(await code(client.getJson(url))).toBe('BLOCKED_URL');
    expect(t.requests.length).toBe(before);
  });

  it('allows the configured origin and connects to 127.0.0.1 without DNS', async () => {
    const res = await client.getJson('http://127.0.0.1:11434/api/tags');
    expect(res.body).toEqual({ models: [] });
    const req = t.requests.at(-1)!;
    expect(req.address).toBe('127.0.0.1');
    expect(req.headers['user-agent']).toBe('Rozgar/0.1.0');
  });

  it('never follows redirects', async () => {
    const r = fakeTransport({
      '127.0.0.1/api/generate': { status: 302, headers: { location: 'https://evil.example.com/' } },
    });
    const c = createLoopbackHttpClient({ baseUrl: 'http://127.0.0.1:11434', version: '0', transport: r.transport });
    const res = await c.postJson('http://127.0.0.1:11434/api/generate', { prompt: 'x' });
    expect(res.status).toBe(302);
    expect(r.requests).toHaveLength(1);
  });

  it('caps the response size and times out', async () => {
    const r = fakeTransport({
      '127.0.0.1/big': { body: 'x'.repeat(5000) },
      '127.0.0.1/slow': { delayMs: 1000, body: '{}' },
    });
    const c = createLoopbackHttpClient({
      baseUrl: 'http://127.0.0.1:11434',
      version: '0',
      transport: r.transport,
      maxResponseBytes: 1000,
      timeoutMs: 30,
    });
    expect(await code(c.getText('http://127.0.0.1:11434/big'))).toBe('TOO_LARGE');
    expect(await code(c.getText('http://127.0.0.1:11434/slow'))).toBe('TIMEOUT');
  });
});

describe('loopback client against a real local server', () => {
  let server: Server;
  let port: number;
  beforeAll(async () => {
    server = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ method: req.method, url: req.url }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('round-trips JSON', async () => {
    const c = createLoopbackHttpClient({ baseUrl: `http://127.0.0.1:${port}`, version: '0' });
    expect((await c.postJson(`http://127.0.0.1:${port}/api/chat`, { a: 1 })).body).toEqual({
      method: 'POST',
      url: '/api/chat',
    });
  });

  it('a closed port is NETWORK', async () => {
    const c = createLoopbackHttpClient({ baseUrl: 'http://127.0.0.1:9', version: '0', timeoutMs: 2000 });
    expect(await code(c.getJson('http://127.0.0.1:9/api/tags'))).toBe('NETWORK');
  });
});
