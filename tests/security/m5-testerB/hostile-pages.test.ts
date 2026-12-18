/**
 * M5 Tester B — hostile careers pages: extraction stays linear on pathological HTML, script/style
 * never reach alert lines, alert lines are plain text, and `openPage` opens only the stored URL.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerWatchlistAlertHandlers } from '../../../src/main/watchlist/alerts-handlers';
import { cleanLine, extractPage } from '../../../src/main/watcher/extract';
import { createTechMatcher } from '../../../src/main/watcher/keywords';
import { techLines } from '../../../src/main/watcher/diff';
import type { IpcHandlers } from '../../../src/main/ipc/router';
import { createIpcRouter, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { expectWithinBudget } from '../../helpers/perf';
import { careersHtml, watcherEnv, type WatcherEnv } from '../../unit/m5-3/watcher-env';

const MB2 = 2 * 1024 * 1024;
const URL0 = 'https://acme.example.com/careers';

describe('extraction stays linear on hostile HTML (2 MB inputs)', () => {
  const cases: Array<[string, string]> = [
    ['100k+ nested divs', '<div>'.repeat(MB2 / 5)],
    ['nested nav (dropped, depth-counted)', '<nav>'.repeat(MB2 / 5)],
    ['nested cookie banners', '<div class=cookie>'.repeat(MB2 / 18)],
    ['unterminated comment', `<!--${'a'.repeat(MB2)}`],
    ['many open comments', '<!--'.repeat(MB2 / 4)],
    ['bare < runs', '<'.repeat(MB2)],
    ['<! runs', '<!'.repeat(MB2 / 2)],
    ['unterminated start tags', '<a '.repeat(MB2 / 3)],
    ['one huge attribute', `<a href="${'x'.repeat(MB2 - 20)}">x</a>`],
    ['unclosed scripts', '<script>'.repeat(MB2 / 8)],
    ['fake script closers', `<script>${'</scripta'.repeat(MB2 / 9)}`],
    ['failing quoted src attributes', (' src="' + 'a'.repeat(4100)).repeat(Math.floor(MB2 / 4106))],
    ['attribute spam', ` href='x" src="`.repeat(MB2 / 15)],
    ['entity runs', '&amp;'.repeat(MB2 / 5)],
    ['board hints', '<a href="https://boards.greenhouse.io/x">'.repeat(MB2 / 40)],
    ['huge class lists', ('<div class="' + 'a '.repeat(2000) + '">').repeat(MB2 / 4020)],
    ['relative-date paragraphs', ('<p>' + '3 days ago '.repeat(140) + '</p>').repeat(MB2 / 1550)],
    ['tags inside an unterminated attribute', `<div title="${'<b>'.repeat(MB2 / 3 - 10)}`],
  ];
  for (const [label, html] of cases) {
    it(label, () => {
      expectWithinBudget(() => extractPage(html, URL0), 1500, label);
    });
  }

  it('input past the 2 MB cap is ignored', () => {
    const html = `${'<p>x</p>'.repeat(MB2 / 8)}<p>Hidden Senior Developer</p>`;
    expect(extractPage(html, URL0).lines).not.toContain('Hidden Senior Developer');
  });

  it('an entity bomb stays a short literal line (single decoding pass, no expansion)', () => {
    const { lines } = extractPage('<p>&amp;lt;script&amp;gt; Senior Engineer</p><p>&#x3C;img src=x onerror=alert(1)&#x3E; Developer</p>', URL0);
    expect(lines).toContain('&lt;script&gt; Senior Engineer');
    // Decoded markup is text, nothing more; the renderer prints it as text.
    expect(lines).toContain('<img src=x onerror=alert(1)> Developer');
  });
});

describe('script / style / hidden content never becomes alert lines', () => {
  it('script, style, template, noscript, svg, iframe and JSON-LD content are dropped', () => {
    const html = `<html><head><title>Software Engineer title</title></head><body>
      <script>var role = "Script Software Engineer";</script>
      <script type="application/ld+json">{"title":"JSON Software Engineer"}</script>
      <SCRIPT  >Upper Software Engineer</SCRIPT >
      <style>.x:after{content:"Style Software Engineer"}</style>
      <template><p>Template Software Engineer</p></template>
      <noscript>Noscript Software Engineer</noscript>
      <svg><text>SVG Software Engineer</text><style>x</style></svg>
      <iframe src="/x">Iframe Software Engineer</iframe>
      <p>Visible Software Engineer</p></body></html>`;
    const { lines } = extractPage(html, URL0);
    expect(lines).toEqual(['Visible Software Engineer']);
  });

  // B5-B04: raw-text elements are only recognised when the start tag matches `<name [^<>]*>`. A quoted
  // attribute holding `<` (`<script data-x="<">`, `<iframe srcdoc="<p>">`) makes the tag unrecognised,
  // and a trailing `/` (`<script/>`) is taken as self-closing, though in HTML script/style are never
  // void. Either way the element's body (code, CSS, srcdoc markup) becomes page lines and can alert.
  for (const [label, html] of [
    ['<script/>', '<script/>var Leaked = "Script Software Engineer";</script>'],
    ['<style/>', '<style/>.Leaked-Software-Engineer{}</style>'],
    ['<script data-x="<">', '<script data-x="<">var Leaked = "Script Software Engineer";</script>'],
    ['<iframe srcdoc="<p>…">', '<iframe srcdoc="<p>Leaked Software Engineer</p>"></iframe>'],
  ] as const) {
    it(`B5-B04: ${label} content does not leak into lines`, () => {
      const { lines } = extractPage(`<p>Visible Software Engineer</p>${html}`, URL0);
      expect(lines).toEqual(['Visible Software Engineer']);
    });
  }
});

describe('alert text is inert', () => {
  it('zero-width characters and control characters are removed from lines', () => {
    expect(cleanLine('Sen​ior\u0007 Dev‍elo﻿per')).toBe('Sen ior Dev elo per'.replace(/ /g, ' '));
  });

  // B5-B05: bidi controls (RLO/LRO/RLE/LRE/PDF, isolates, LRM/RLM, ALM) survive `cleanLine`, so a page
  // can show an alert line whose visible order differs from its text ("Senior ‮reenignE‬").
  it('B5-B05: bidi override / isolate / mark characters are stripped from alert lines', () => {
    const line = cleanLine('Senior ‮reenigne‬ Developer ⁦x⁩ ‏؜');
    expect(line).not.toMatch(/[‪-‮⁦-⁩‎‏؜]/);
  });

  it('very long lines are dropped and alert lines are capped at 200 chars', () => {
    const long = `Senior Software Engineer ${'x'.repeat(5000)}`;
    const { lines } = extractPage(`<p>${long}</p><p>Backend Developer</p>`, URL0);
    expect(lines).toEqual(['Backend Developer']);
    expect(lines.every((l) => l.length <= 200)).toBe(true);
  });

  it('a line crafted as a phishing link is kept as text only (no URL is ever taken from it)', () => {
    const { lines } = extractPage('<p><a href="https://evil.example/login">Senior Developer – click https://evil.example/login to apply</a></p>', URL0);
    expect(techLines(lines, createTechMatcher([]))).toEqual(['Senior Developer – click https://evil.example/login to apply']);
  });

  it('the watchlist renderer never renders alert or link text as HTML', () => {
    const dir = join(process.cwd(), 'src/renderer/src/screens/watchlist');
    for (const f of readdirSync(dir).filter((n) => /\.tsx?$/.test(n))) {
      const src = readFileSync(join(dir, f), 'utf8');
      expect(src, f).not.toMatch(/dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML/);
      // Links never come from data: no href / src bound to a variable, no window.open.
      expect(src, f).not.toMatch(/href=\{|src=\{|window\.open|location\.href/);
    }
  });
});

describe('openPage only ever opens the stored URL', () => {
  let env: WatcherEnv;
  beforeEach(async () => {
    env = await watcherEnv();
  });
  afterEach(() => env.cleanup());

  function setup(stored: Record<number, string | null>) {
    const opened: string[] = [];
    const handlers: IpcHandlers = {};
    registerWatchlistAlertHandlers(handlers, {
      alerts: env.watch.alerts,
      watcher: { start: () => ({ started: false }) },
      store: { careersUrl: (id) => stored[id] ?? null },
      openExternal: (url) => {
        opened.push(url);
        return Promise.resolve({ opened: true });
      },
    });
    const router = createIpcRouter({ handlers, isTrustedSender: () => true, onInternalError: () => undefined });
    return { opened, dispatch: (ch: string, input?: unknown) => router.dispatch(ch, { sender: null } as unknown as IpcSenderEvent, input) };
  }

  it('javascript:, file:, data:, blob: and junk stored values open nothing', async () => {
    const { opened, dispatch } = setup({ 1: 'javascript:alert(1)', 2: 'file:///etc/passwd', 3: 'data:text/html,<script>x</script>', 4: 'blob:https://a/x', 5: 'not a url', 6: null });
    for (const id of [1, 2, 3, 4, 5, 6]) expect(await dispatch('watchlist.openPage', { companyId: id })).toMatchObject({ ok: false });
    expect(opened).toEqual([]);
  });

  it('opens the stored https link (http upgraded, fragment dropped), and takes no URL from the renderer', async () => {
    const { opened, dispatch } = setup({ 1: 'http://acme.example.com/careers?x=1#frag' });
    expect(await dispatch('watchlist.openPage', { companyId: 1, url: 'https://evil.example/' })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    expect(await dispatch('watchlist.openPage', { companyId: 1 })).toMatchObject({ ok: true });
    expect(opened).toEqual(['https://acme.example.com/careers?x=1']);
  });

  it('a page full of links never changes what openPage opens', async () => {
    const id = env.addPage('Acme', 'https://acme.example.com/careers');
    env.pages.html('https://acme.example.com/careers', careersHtml(['Backend Developer']));
    await env.watcher().run('manual');
    env.advance(48 * 3_600_000);
    env.pages.html('https://acme.example.com/careers', careersHtml(['Backend Developer', '<a href="https://evil.example/">Senior Engineer</a>']));
    await env.watcher().run('manual');
    const alerts = env.watch.alerts.list({ includeDismissed: true, limit: 10 });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.url).toBe('https://acme.example.com/careers');
    const { opened, dispatch } = setup({ [id]: env.store.careersUrl(id) });
    await dispatch('watchlist.openPage', { companyId: id });
    expect(opened).toEqual(['https://acme.example.com/careers']);
  });
});
