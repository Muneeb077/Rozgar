/**
 * M5-3 acceptance (integration): a watcher run over 30 synthetic careers pages with a mock
 * HttpClient (no network) and a real encrypted DB: redirects (same host, www twin, elsewhere, to an
 * ATS, to a private address, to http), 304, 404, 500, timeout, too large, non-HTML, robots.txt
 * disallow, an http link without https, a 429 with Retry-After, a JavaScript shell, an embedded
 * board; no request ever for disabled, board-mode or archived companies; politeness (per host one
 * at a time, 2 s apart; at most 6 in flight); the time / page budget and continue-next-run.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HttpClientError } from '../../../src/main/net/errors';
import { careersHtml, watcherEnv, type WatcherEnv } from '../../unit/m5-3/watcher-env';
import { page } from '../../unit/m5-3/helpers';

let env: WatcherEnv;
beforeEach(async () => {
  env = await watcherEnv();
});
afterEach(() => env.cleanup());

const u = (n: number, path = '/careers') => `https://p${String(n).padStart(2, '0')}.example.com${path}`;
const HTML = { 'content-type': 'text/html' };

function seedThirty(): Record<string, number> {
  const ids: Record<string, number> = {};
  for (let n = 1; n <= 10; n++) {
    ids[`ok${n}`] = env.addPage(`Normal ${n}`, u(n));
    env.pages.html(u(n), careersHtml(['Payroll Clerk', `Role ${n}`]));
  }
  // Redirects.
  ids.sameHost = env.addPage('Same host', u(11));
  env.pages.set(u(11), { status: 301, headers: { location: '/careers/' } });
  env.pages.html(u(11, '/careers/'), careersHtml(['Same host role']));
  ids.twin = env.addPage('Twin', u(12));
  env.pages.set(u(12), { status: 302, headers: { location: 'https://www.p12.example.com/careers' } });
  env.pages.html('https://www.p12.example.com/careers', careersHtml(['Twin role']));
  ids.elsewhere = env.addPage('Elsewhere', u(13));
  env.pages.set(u(13), { status: 301, headers: { location: 'https://other-host.example.net/jobs?session=secret' } });
  env.pages.html('https://other-host.example.net/jobs?session=secret', careersHtml(['must never be fetched']));
  ids.toAts = env.addPage('To ATS', u(14));
  env.pages.set(u(14), { status: 301, headers: { location: 'https://jobs.lever.co/p14co' } });
  ids.private = env.addPage('Private', u(23));
  env.pages.set(u(23), { status: 302, headers: { location: 'https://127.0.0.1/admin' } });
  ids.toHttp = env.addPage('To http', u(30));
  env.pages.set(u(30), { status: 301, headers: { location: 'http://p30.example.com/careers' } });
  // Answers.
  ids.notModified = env.addPage('Not modified', u(15));
  env.pages.html(u(15), careersHtml(['Etag role']), { etag: '"e15"' });
  ids.notFound = env.addPage('Not found', u(16));
  ids.serverError = env.addPage('Server error', u(17));
  env.pages.set(u(17), { status: 500 });
  ids.timeout = env.addPage('Timeout', u(18));
  env.pages.set(u(18), new HttpClientError('TIMEOUT', 'Request to p18.example.com timed out', 'p18.example.com'));
  ids.tooLarge = env.addPage('Too large', u(19));
  env.pages.set(u(19), new HttpClientError('TOO_LARGE', 'Response from p19.example.com exceeds 2097152 bytes', 'p19.example.com'));
  ids.notHtml = env.addPage('Not HTML', u(20));
  env.pages.set(u(20), { status: 200, headers: { 'content-type': 'application/json' }, body: '{"jobs":[]}' });
  ids.robots = env.addPage('Robots', u(21));
  env.pages.set(u(21, '/robots.txt'), { status: 200, headers: { 'content-type': 'text/plain' }, body: 'User-agent: *\nDisallow: /careers\n' });
  env.pages.html(u(21), careersHtml(['must never be fetched']));
  ids.noHttps = env.addPage('No https', 'http://p22.example.com/careers');
  env.pages.set('https://p22.example.com/careers', new HttpClientError('NETWORK', 'Request to p22.example.com failed', 'p22.example.com'));
  let p24calls = 0;
  ids.retryAfter = env.addPage('Retry after', u(24));
  env.pages.set(u(24), () => (++p24calls === 1 ? { status: 429, headers: { 'retry-after': '5' } } : { status: 200, headers: HTML, body: careersHtml(['Patient role']) }));
  // Never requested.
  ids.disabled = env.addPage('Disabled', u(25), { enabled: false });
  ids.board = env.addPage('Board', u(26), { watchMode: 'board', atsType: 'greenhouse', boardSlug: 'p26co' });
  ids.archived = env.addPage('Archived', u(27), { archived: true });
  // Content kinds.
  ids.shell = env.addPage('Shell', u(28));
  env.pages.html(u(28), page('js-shell.html'));
  ids.embed = env.addPage('Embed', u(29));
  env.pages.html(u(29), page('greenhouse-embed.html'));
  return ids;
}

const status = (id: number) => {
  const c = env.repos.companies.get(id)!;
  return [c.watchStatus, c.watchStatusReason];
};

describe('a run over 30 synthetic pages', () => {
  it('handles every case and never requests what it must not', async () => {
    const ids = seedThirty();
    const s = (await env.watcher().run('schedule'))!;
    expect(s.stoppedBy).toBe('done');

    // Normal pages: baselines, ok.
    for (let n = 1; n <= 10; n++) expect(status(ids[`ok${n}`]!)).toEqual(['ok', null]);
    // Redirects inside the site are followed.
    expect(env.watch.pages.get(ids.sameHost!)!.lines).toContain('Same host role');
    expect(status(ids.sameHost!)).toEqual(['ok', null]);
    expect(env.watch.pages.get(ids.twin!)!.lines).toContain('Twin role');
    // Elsewhere: stop, needs review, the other host is never fetched.
    expect(status(ids.elsewhere!)).toEqual(['needs_review', 'redirects_elsewhere']);
    expect(status(ids.toAts!)).toEqual(['needs_review', 'redirects_elsewhere']);
    expect(env.watch.pages.get(ids.toAts!)).toMatchObject({ suggestedAts: 'lever', suggestedSlug: 'p14co' });
    expect(status(ids.private!)).toEqual(['needs_review', 'redirects_elsewhere']);
    expect(status(ids.toHttp!)).toEqual(['needs_review', 'no_https']);
    const hosts = new Set(env.pages.requests.map((r) => new URL(r.url).hostname));
    for (const h of ['other-host.example.net', 'jobs.lever.co', '127.0.0.1']) expect(hosts.has(h), h).toBe(false);
    expect(env.pages.requests.some((r) => r.url.startsWith('http:'))).toBe(false);
    // Answers.
    expect(status(ids.notFound!)).toEqual(['ok', null]);
    expect(env.watch.pages.get(ids.notFound!)).toMatchObject({ lastStatus: 404, consecutiveFailures: 1 });
    expect(env.watch.pages.get(ids.serverError!)).toMatchObject({ lastStatus: 500, consecutiveFailures: 1 });
    expect(env.watch.pages.get(ids.timeout!)).toMatchObject({ lastStatus: null, consecutiveFailures: 1 });
    expect(status(ids.tooLarge!)).toEqual(['needs_review', 'too_large']);
    expect(status(ids.notHtml!)).toEqual(['needs_review', 'not_html']);
    expect(status(ids.robots!)).toEqual(['needs_review', 'robots_disallowed']);
    expect(env.pages.requests.filter((r) => r.url === u(21))).toEqual([]);
    expect(env.watch.robots.get('p21.example.com')).not.toBeNull();
    expect(status(ids.noHttps!)).toEqual(['needs_review', 'no_https']);
    expect(env.watch.pages.get(ids.retryAfter!)!.lines).toContain('Patient role');
    const p24 = env.pages.requests.filter((r) => r.url === u(24));
    expect(p24).toHaveLength(2);
    expect(p24[1]!.at - p24[0]!.at).toBeGreaterThanOrEqual(5000);
    expect(status(ids.shell!)).toEqual(['needs_review', 'needs_javascript']);
    expect(env.watch.pages.get(ids.embed!)).toMatchObject({ suggestedAts: 'greenhouse', suggestedSlug: 'mapleanalytics' });
    // Never requested, never stored.
    for (const n of [25, 26, 27]) expect(env.pages.requests.filter((r) => r.url.includes(`p${n}.`))).toEqual([]);
    for (const k of ['disabled', 'board', 'archived']) expect(env.watch.pages.get(ids[k]!)).toBeNull();
    // Each request allowed only its page's host and twin.
    for (const r of env.pages.requests) {
      const h = new URL(r.url).hostname;
      const apex = h.replace(/^www\./, '');
      expect(r.allowed?.sort()).toEqual([apex, `www.${apex}`].sort());
    }

    // Second run: 304 for the etag page, alerts for changes, no alert for first-time baselines.
    env.advance(24 * 3_600_000);
    env.pages.set(u(15), { status: 304 });
    env.pages.html(u(1), careersHtml(['Payroll Clerk', 'Role 1', 'Senior Software Engineer']));
    const s2 = (await env.watcher().run('schedule'))!;
    expect(env.pages.requests.filter((r) => r.url === u(15)).at(-1)!.headers['if-none-match']).toBe('"e15"');
    expect(env.watch.pages.get(ids.notModified!)).toMatchObject({ lastStatus: 304, consecutiveFailures: 0 });
    expect(s2.alerted).toBe(1);
    expect(env.watch.alerts.list({ limit: 10 }).map((a) => [a.companyName, a.lines])).toEqual([['Normal 1', ['Senior Software Engineer']]]);
    expect(env.notices).toHaveLength(1);
    // The 404 / 500 / timeout pages count up.
    expect(env.watch.pages.get(ids.notFound!)!.consecutiveFailures).toBe(2);
  });
});

describe('politeness', () => {
  it('one request at a time per host, ≥ 2 s apart; at most 6 in flight', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const perHost = new Map<string, number>();
    const slow = (body: string) => async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 3));
      inFlight--;
      return { status: 200, headers: HTML, body };
    };
    // Four companies share one host; 16 others have their own.
    for (let i = 0; i < 4; i++) {
      env.addPage(`Shared ${i}`, `https://shared.example.com/c${i}`);
      env.pages.set(`https://shared.example.com/c${i}`, slow(careersHtml([`Shared ${i}`])));
    }
    for (let n = 1; n <= 16; n++) {
      env.addPage(`Own ${n}`, u(n));
      env.pages.set(u(n), slow(careersHtml([`Own ${n}`])));
    }
    await env.watcher().run('manual');
    expect(maxInFlight).toBeLessThanOrEqual(6);
    expect(maxInFlight).toBeGreaterThan(1);
    const shared = env.pages.requests.filter((r) => r.url.startsWith('https://shared.example.com/')).map((r) => r.at);
    expect(shared.length).toBe(5); // robots.txt once (cached), then four pages
    for (let i = 1; i < shared.length; i++) expect(shared[i]! - shared[i - 1]!).toBeGreaterThanOrEqual(2000);
    for (const r of env.pages.requests) perHost.set(new URL(r.url).hostname, (perHost.get(new URL(r.url).hostname) ?? 0) + 1);
    expect(perHost.get('shared.example.com')).toBe(5);
  });

  it('a long Retry-After skips the host for this run and leaves the page due', async () => {
    const id = env.addPage('Busy', u(1));
    env.pages.set(u(1), { status: 503, headers: { 'retry-after': '7200' } });
    const s = (await env.watcher().run('manual'))!;
    expect(s.deferred).toBe(1);
    expect(env.watch.pages.get(id)).toBeNull();
    expect(env.repos.companies.get(id)!.watchStatus).toBe('ok');
  });
});

describe('budget', () => {
  it('stops at the page budget; the next run continues with the pages not reached', async () => {
    for (let n = 1; n <= 12; n++) {
      env.addPage(`Co ${n}`, u(n));
      env.pages.html(u(n), careersHtml([`Role ${n}`]));
    }
    const w = () => env.watcher({ limits: { maxPages: 5 } });
    await w().run('schedule');
    const firstHosts = new Set(env.pages.pageRequests().map((r) => new URL(r.url).hostname));
    expect(firstHosts.size).toBe(5);
    env.advance(60_000);
    await w().run('schedule');
    const second = env.pages.pageRequests().slice(5).map((r) => new URL(r.url).hostname);
    expect(second).toHaveLength(5);
    for (const h of second) expect(firstHosts.has(h)).toBe(false);
    env.advance(60_000);
    await w().run('schedule');
    // 2 never-checked first, then the 3 oldest.
    const third = env.pages.pageRequests().slice(10).map((r) => new URL(r.url).hostname);
    expect(third.sort()).toEqual(['p01.example.com', 'p02.example.com', 'p03.example.com', 'p11.example.com', 'p12.example.com']);
  });

  it('stops at the time budget and reports the pages left', async () => {
    for (let n = 1; n <= 10; n++) {
      env.addPage(`Co ${n}`, u(n));
      // Each answer takes 10 fake minutes.
      env.pages.set(u(n), () => {
        env.advance(10 * 60_000);
        return { status: 200, headers: HTML, body: careersHtml([`Role ${n}`]) };
      });
    }
    const s = (await env.watcher({ limits: { maxRunMs: 30 * 60_000, concurrency: 1 } }).run('schedule'))!;
    expect(s.stoppedBy).toBe('budget');
    expect(s.checked).toBe(3);
    expect(s.deferred).toBe(7);
    const s2 = (await env.watcher({ limits: { maxRunMs: 30 * 60_000, concurrency: 1 } }).run('schedule'))!;
    expect(s2.checked).toBe(3);
    expect(s2.baselines).toBe(3);
  });
});
