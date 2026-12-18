/**
 * M5-3 security (SECURITY §4.9, §4.4): the careers-page watcher over the REAL hardened HttpClient
 * (`createWatcherHttpClient`) with a fake transport and resolver (no network):
 * - a careers URL that resolves to a private address is blocked before any connection;
 * - a redirect to localhost or a private IP is refused (never requested);
 * - a host allowed for one request is not reachable from another request or another client;
 * - a body over 2 MB is cut off (`too_large`);
 * - page HTML never executes, and extraction is linear-time on hostile nesting (100k nested tags).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Readable } from 'node:stream';
import { createHttpClient, createRateLimiter, HttpClientError } from '../../../src/main/net';
import { createWatcherHttpClient } from '../../../src/main/watcher/client';
import { extractPage, visibleText } from '../../../src/main/watcher/extract';
import { MAX_PAGE_BYTES } from '../../../src/main/watcher/fetch';
import { fakeResolver, fakeTransport, PUBLIC_IP, type FakeRoute } from '../../helpers/fake-transport';
import { expectWithinBudget } from '../../helpers/perf';
import { careersHtml, watcherEnv, type WatcherEnv } from '../../unit/m5-3/watcher-env';

let env: WatcherEnv;
beforeEach(async () => {
  env = await watcherEnv();
});
afterEach(() => env.cleanup());

const HTML = { 'content-type': 'text/html' };

function realClient(routes: Record<string, FakeRoute | { status?: number; headers?: Record<string, string>; body?: string }>, dns: Record<string, string | string[]>) {
  const ft = fakeTransport(routes);
  const resolver = fakeResolver(dns);
  // The watcher's own gate spaces requests on the fake clock; the client's limiter would wait in real time.
  const rateLimiter = createRateLimiter({ defaults: { capacity: 100, refillPerSecond: 100 } });
  const http = createWatcherHttpClient({ version: '0.0.0-test', transport: ft.transport, resolver, rateLimiter });
  return { http, ft, resolver };
}

const status = (id: number) => {
  const c = env.repos.companies.get(id)!;
  return [c.watchStatus, c.watchStatusReason];
};

describe('private addresses', () => {
  it('a careers host that resolves to a private address is blocked before any connection', async () => {
    const id = env.addPage('Internal', 'https://intranet.example.com/careers');
    const { http, ft } = realClient({ 'intranet.example.com/careers': { status: 200, headers: HTML, body: careersHtml(['x']) } }, { 'intranet.example.com': '10.0.0.5' });
    await env.watcher({ http }).run('manual');
    expect(ft.requests).toEqual([]);
    expect(env.watch.pages.get(id)).toMatchObject({ lastStatus: null, consecutiveFailures: 1, lines: null });
  });

  it('a mixed public/private DNS answer is blocked too', async () => {
    env.addPage('Rebind', 'https://rebind.example.com/careers');
    const { http, ft } = realClient({}, { 'rebind.example.com': [PUBLIC_IP, '127.0.0.1'] });
    await env.watcher({ http }).run('manual');
    expect(ft.requests).toEqual([]);
  });

  for (const target of ['https://localhost/admin', 'https://127.0.0.1/', 'https://10.1.2.3/x', 'https://[::1]/', 'https://169.254.169.254/latest/meta-data/', 'http://192.168.1.1/']) {
    it(`a redirect to ${target} is refused and never requested`, async () => {
      const id = env.addPage('Redirector', 'https://redir.example.com/careers');
      const { http, ft, resolver } = realClient(
        { 'redir.example.com/careers': { status: 302, headers: { location: target } } },
        { 'redir.example.com': PUBLIC_IP, localhost: '127.0.0.1' },
      );
      await env.watcher({ http }).run('manual');
      expect(ft.requests.map((r) => r.url.hostname)).toEqual(['redir.example.com', 'redir.example.com']); // robots.txt + page
      expect(ft.requests.every((r) => r.address === PUBLIC_IP)).toBe(true);
      expect(resolver.calls.every((h) => h === 'redir.example.com')).toBe(true);
      expect(status(id)[0]).toBe('needs_review');
    });
  }

  it('the www twin that resolves to a private address is blocked', async () => {
    const id = env.addPage('Twin', 'https://twin.example.com/careers');
    const { http, ft } = realClient(
      { 'twin.example.com/careers': { status: 301, headers: { location: 'https://www.twin.example.com/careers' } } },
      { 'twin.example.com': PUBLIC_IP, 'www.twin.example.com': '192.168.0.10' },
    );
    await env.watcher({ http }).run('manual');
    expect(ft.requests.every((r) => r.url.hostname === 'twin.example.com')).toBe(true);
    expect(env.watch.pages.get(id)!.lines).toBeNull();
  });

  it('a client that follows redirects itself also refuses them (BLOCKED_HOST -> redirects_elsewhere)', async () => {
    const id = env.addPage('Follower', 'https://follow.example.com/careers');
    const ft = fakeTransport({ 'follow.example.com/careers': { status: 302, headers: { location: 'https://127.0.0.1/' } } });
    const http = createHttpClient({ version: '0', allowedHosts: [], transport: ft.transport, resolver: fakeResolver({ 'follow.example.com': PUBLIC_IP }) });
    await env.watcher({ http }).run('manual');
    expect(ft.requests.map((r) => r.url.hostname)).toEqual(['follow.example.com', 'follow.example.com']);
    expect(status(id)).toEqual(['needs_review', 'redirects_elsewhere']);
  });
});

describe('per-request host allowance', () => {
  it('a host allowed for one request is not reachable from another request or another client', async () => {
    env.addPage('A', 'https://a-co.example.com/careers');
    env.addPage('B', 'https://b-co.example.com/careers');
    const seen: string[] = [];
    const route = (body: string): FakeRoute => (req) => {
      seen.push(req.url.hostname);
      return { status: 200, headers: HTML, body };
    };
    const { http } = realClient(
      { 'a-co.example.com/careers': route(careersHtml(['A'])), 'b-co.example.com/careers': route(careersHtml(['B'])) },
      { 'a-co.example.com': PUBLIC_IP, 'b-co.example.com': PUBLIC_IP },
    );
    await env.watcher({ http }).run('manual');
    expect(seen.sort()).toEqual(['a-co.example.com', 'b-co.example.com']);

    // The watcher's base client still allows nothing.
    expect(http.allowedHosts()).toEqual([]);
    await expect(http.getText('https://a-co.example.com/careers')).rejects.toMatchObject({ code: 'BLOCKED_HOST' });
    // B's per-request client cannot reach A.
    await expect(http.withAllowedHosts(['b-co.example.com', 'www.b-co.example.com']).getText('https://a-co.example.com/careers')).rejects.toMatchObject({
      code: 'BLOCKED_HOST',
    });
    // Nor can the app's default client, or a fresh watcher client.
    await expect(createHttpClient({ version: '0' }).getText('https://a-co.example.com/careers')).rejects.toBeInstanceOf(HttpClientError);
    await expect(createWatcherHttpClient({ version: '0' }).getText('https://a-co.example.com/careers')).rejects.toMatchObject({ code: 'BLOCKED_HOST' });
  });

  it('the watcher client never reaches the default API hosts', async () => {
    const http = createWatcherHttpClient({ version: '0' });
    for (const h of ['api.anthropic.com', 'gmail.googleapis.com', 'boards-api.greenhouse.io']) {
      await expect(http.getText(`https://${h}/`)).rejects.toMatchObject({ code: 'BLOCKED_HOST' });
    }
  });
});

describe('size cap', () => {
  it('a body over 2 MB is cut off: too_large, nothing stored', async () => {
    const id = env.addPage('Huge', 'https://huge.example.com/careers');
    let sent = 0;
    const endless = (): Readable =>
      new Readable({
        read() {
          if (sent > 8 * MAX_PAGE_BYTES) return this.push(null);
          sent += 64 * 1024;
          this.push(Buffer.alloc(64 * 1024, 0x61));
        },
      });
    const { http } = realClient({ 'huge.example.com/careers': () => ({ status: 200, headers: HTML, body: endless() }) }, { 'huge.example.com': PUBLIC_IP });
    await env.watcher({ http }).run('manual');
    expect(status(id)).toEqual(['needs_review', 'too_large']);
    expect(sent).toBeLessThan(MAX_PAGE_BYTES + 256 * 1024);
    expect(env.watch.pages.get(id)!.lines).toBeNull();
  });

  it('a declared Content-Length over 2 MB is refused before reading', async () => {
    const id = env.addPage('Declared', 'https://declared.example.com/careers');
    const { http } = realClient(
      { 'declared.example.com/careers': { status: 200, headers: { ...HTML, 'content-length': String(MAX_PAGE_BYTES + 1) }, body: 'x' } },
      { 'declared.example.com': PUBLIC_IP },
    );
    await env.watcher({ http }).run('manual');
    expect(status(id)).toEqual(['needs_review', 'too_large']);
  });
});

describe('hostile HTML', () => {
  it('scripts and handlers never execute and never reach the stored text', () => {
    const g = globalThis as Record<string, unknown>;
    delete g['__m53_pwned'];
    const html = `<html><body><h1>Careers</h1>
      <script>globalThis.__m53_pwned = true</script>
      <img src=x onerror="globalThis.__m53_pwned = true">
      <svg onload="globalThis.__m53_pwned = true"><text>svg text</text></svg>
      <iframe srcdoc="<script>globalThis.__m53_pwned=true</script>"></iframe>
      <a href="javascript:globalThis.__m53_pwned=true">Senior Developer</a>
      <p>&lt;script&gt;alert(1)&lt;/script&gt; Engineer</p>
      <scr<script>x</script>ipt>alert(2)</script></body></html>`;
    const { lines } = extractPage(html, 'https://evil.example.com/');
    expect(g['__m53_pwned']).toBeUndefined();
    const all = lines.join('\n');
    expect(all).not.toMatch(/__m53_pwned|svg text|onerror/);
    expect(lines).toContain('Senior Developer');
    // Decoded entities stay plain text (the renderer never renders alert lines as HTML).
    expect(lines).toContain('<script>alert(1)</script> Engineer');
  });

  it('extraction is linear-time on 100k nested tags', () => {
    const n = 100_000;
    const cases = {
      nestedDivs: `${'<div class="a">'.repeat(n)}Software Developer${'</div>'.repeat(n)}`,
      nestedNav: `${'<nav>'.repeat(n)}hidden${'</nav>'.repeat(n)}<p>after</p>`,
      nestedCookie: `${'<div class="cookie">'.repeat(n)}x${'</div>'.repeat(n)}`,
      unclosedTags: '<div '.repeat(n) + 'text',
      strayLt: '<'.repeat(n * 5) + '>'.repeat(n * 5),
      manyAttrs: `<a ${'href="https://example.com/x" '.repeat(n)}>link</a>`,
      unclosedComments: '<!--'.repeat(n),
      unclosedScripts: '<script>'.repeat(n),
      openAnchors: '<a>'.repeat(n) + 'x',
    };
    for (const [label, html] of Object.entries(cases)) {
      expectWithinBudget(() => extractPage(html, 'https://e.example.com/'), 1500, label);
    }
    expect(visibleText(cases.nestedNav).text).toContain('after');
  });

  it('a 2 MB page of hostile attributes is processed quickly', () => {
    const html = `<p ${'class="cookie" '.repeat(120_000)}>x</p>`.slice(0, MAX_PAGE_BYTES);
    expectWithinBudget(() => extractPage(html, 'https://e.example.com/'), 1500, 'attrs');
  });
});
