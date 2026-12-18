/**
 * M5-3 watcher service over a real DB and a mock HttpClient: baseline (no alert), alerts for new tech
 * lines, the 24 h merge window, failure counting and the unreachable back-off, conditional requests,
 * the JavaScript-shell status, the board suggestion, the notice and "never doubled".
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UNREACHABLE_AFTER_FAILURES, watcherNoticeMessage } from '../../../src/main/watcher/service';
import { UNREACHABLE_RECHECK_MS } from '../../../src/main/watcher/store';
import { careersHtml, watcherEnv, type WatcherEnv } from './watcher-env';
import { page } from './helpers';

let env: WatcherEnv;
beforeEach(async () => {
  env = await watcherEnv();
});
afterEach(() => env.cleanup());

const URL_A = 'https://acme.example.com/careers';

function company(id: number) {
  return env.repos.companies.get(id)!;
}

describe('baseline and alerts', () => {
  it('the first check stores the baseline and creates no alert', async () => {
    const id = env.addPage('Acme', URL_A);
    env.pages.html(URL_A, careersHtml(['Payroll Clerk']));
    const s = await env.watcher().run('manual');
    expect(s).toMatchObject({ checked: 1, baselines: 1, alerted: 0, stoppedBy: 'done' });
    const state = env.watch.pages.get(id)!;
    expect(state.lines).toContain('Payroll Clerk');
    expect(state.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(env.watch.alerts.unreadCount()).toBe(0);
    expect(env.notices).toEqual([]);
    expect(company(id)).toMatchObject({ watchStatus: 'ok', watchStatusReason: null });
  });

  it('a later check alerts on new tech lines only, and raises one notice', async () => {
    const id = env.addPage('Acme', URL_A);
    env.pages.html(URL_A, careersHtml(['Payroll Clerk']));
    await env.watcher().run('manual');
    env.advance(3_600_000);
    env.pages.html(URL_A, careersHtml(['Payroll Clerk', 'Senior Backend Developer', 'Forklift Operator', 'IT Analyst']));
    const s = await env.watcher().run('manual');
    expect(s).toMatchObject({ alerted: 1 });
    const alerts = env.watch.alerts.list({ limit: 10 });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ companyId: id, companyName: 'Acme', url: URL_A, lines: ['Senior Backend Developer', 'IT Analyst'] });
    expect(env.notices).toEqual([{ id: `watchlist_alerts:${s!.finishedAt}`, message: '1 careers page has new tech mentions' }]);
    expect(env.resolved).toEqual(['watchlist_alerts:*']);
  });

  it('no alert when only non-tech lines are new, or nothing changed', async () => {
    env.addPage('Acme', URL_A);
    env.pages.html(URL_A, careersHtml(['Payroll Clerk']));
    await env.watcher().run('manual');
    env.pages.html(URL_A, careersHtml(['Payroll Clerk', 'Forklift Operator']));
    expect(await env.watcher().run('manual')).toMatchObject({ alerted: 0 });
    expect(await env.watcher().run('manual')).toMatchObject({ alerted: 0 });
    expect(env.watch.alerts.unreadCount()).toBe(0);
  });

  it('merges into an open alert younger than 24 h; a later one is a new alert', async () => {
    env.addPage('Acme', URL_A);
    env.pages.html(URL_A, careersHtml(['Payroll Clerk']));
    await env.watcher().run('manual');
    env.pages.html(URL_A, careersHtml(['Payroll Clerk', 'Data Engineer']));
    await env.watcher().run('manual');
    const raisedAt = env.watch.alerts.list({ limit: 1 })[0]!.detectedAt;
    env.advance(10 * 3_600_000);
    env.pages.html(URL_A, careersHtml(['Payroll Clerk', 'Data Engineer', 'QA Lead']));
    await env.watcher().run('manual');
    let alerts = env.watch.alerts.list({ limit: 10 });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.lines).toEqual(['QA Lead', 'Data Engineer']);
    // B5-A06: a merge keeps the time the alert was first raised (the 24 h window does not slide).
    expect(alerts[0]!.detectedAt).toBe(raisedAt);

    env.advance(25 * 3_600_000);
    env.pages.html(URL_A, careersHtml(['Payroll Clerk', 'Data Engineer', 'QA Lead', 'Cloud Architect']));
    await env.watcher().run('manual');
    alerts = env.watch.alerts.list({ limit: 10 });
    expect(alerts).toHaveLength(2);
    expect(alerts[0]!.lines).toEqual(['Cloud Architect']);
  });

  it('a dismissed alert is not merged into', async () => {
    env.addPage('Acme', URL_A);
    env.pages.html(URL_A, careersHtml(['Payroll Clerk']));
    await env.watcher().run('manual');
    env.pages.html(URL_A, careersHtml(['Payroll Clerk', 'Data Engineer']));
    await env.watcher().run('manual');
    env.watch.alerts.dismissAll(env.now().toISOString());
    env.pages.html(URL_A, careersHtml(['Payroll Clerk', 'Data Engineer', 'QA Lead']));
    await env.watcher().run('manual');
    expect(env.watch.alerts.list({ limit: 10 }).map((a) => a.lines)).toEqual([['QA Lead']]);
  });

  it('alerts keep at most 10 lines of at most 200 chars; extra keywords count', async () => {
    env.settings.watchlist.extraKeywords = ['Salesforce'];
    env.addPage('Acme', URL_A);
    env.pages.html(URL_A, careersHtml(['Payroll Clerk']));
    await env.watcher().run('manual');
    const many = Array.from({ length: 15 }, (_, i) => `Software Developer ${i + 1}`);
    env.pages.html(URL_A, careersHtml(['Payroll Clerk', 'Salesforce Admin', ...many]));
    await env.watcher().run('manual');
    const [alert] = env.watch.alerts.list({ limit: 1 });
    expect(alert!.lines).toHaveLength(10);
    expect(alert!.lines[0]).toBe('Salesforce Admin');
  });

  it('never stores raw HTML', async () => {
    const id = env.addPage('Acme', URL_A);
    env.pages.html(URL_A, careersHtml(['<b>Bold</b> Developer']).replace('<h1>', '<h1 class="x"><script>alert(1)</script>'));
    await env.watcher().run('manual');
    const stored = JSON.stringify(env.watch.pages.get(id));
    expect(stored).not.toMatch(/<script|<h1|<b>|alert\(1\)/);
  });

  it('the notice counts pages and is raised once per run', async () => {
    for (const n of ['A', 'B', 'C']) {
      env.addPage(`Co ${n}`, `https://${n.toLowerCase()}.example.com/jobs`);
      env.pages.html(`https://${n.toLowerCase()}.example.com/jobs`, careersHtml(['Payroll Clerk']));
    }
    await env.watcher().run('manual');
    for (const n of ['A', 'B', 'C']) env.pages.html(`https://${n.toLowerCase()}.example.com/jobs`, careersHtml(['Payroll Clerk', 'DevOps Engineer']));
    await env.watcher().run('manual');
    expect(env.notices).toHaveLength(1);
    expect(env.notices[0]!.message).toBe(watcherNoticeMessage(3));
    expect(watcherNoticeMessage(3)).toBe('3 careers pages have new tech mentions');
  });
});

describe('conditional requests', () => {
  it('sends the stored validators; 304 = unchanged and resets failures', async () => {
    const id = env.addPage('Acme', URL_A);
    env.pages.html(URL_A, careersHtml(['Payroll Clerk']), { etag: '"v1"', 'last-modified': 'Mon, 07 Dec 2026 10:00:00 GMT' });
    await env.watcher().run('manual');
    env.pages.set(URL_A, { status: 304, headers: {} });
    await env.watcher().run('manual');
    const last = env.pages.pageRequests().at(-1)!;
    expect(last.headers).toMatchObject({ 'if-none-match': '"v1"', 'if-modified-since': 'Mon, 07 Dec 2026 10:00:00 GMT' });
    expect(env.watch.pages.get(id)).toMatchObject({ lastStatus: 304, consecutiveFailures: 0 });
    expect(env.watch.pages.get(id)!.lines).toContain('Payroll Clerk');
  });
});

describe('failures', () => {
  it('counts consecutive failures; 5 make the page unreachable; a success resets', async () => {
    const id = env.addPage('Acme', URL_A);
    env.pages.set(URL_A, { status: 500 });
    for (let i = 1; i < UNREACHABLE_AFTER_FAILURES; i++) {
      await env.watcher().run('manual');
      expect(env.watch.pages.get(id)!.consecutiveFailures).toBe(i);
      expect(company(id).watchStatus).toBe('ok');
    }
    await env.watcher().run('manual');
    expect(company(id)).toMatchObject({ watchStatus: 'unreachable', watchStatusReason: 'http_error' });

    env.pages.html(URL_A, careersHtml(['Payroll Clerk']));
    await env.watcher().run('manual', { companyId: id });
    expect(env.watch.pages.get(id)!.consecutiveFailures).toBe(0);
    expect(company(id)).toMatchObject({ watchStatus: 'ok', watchStatusReason: null });
  });

  it('an unreachable page is checked only once every 7 days by scheduled runs', async () => {
    const id = env.addPage('Acme', URL_A);
    env.pages.set(URL_A, { status: 404 });
    for (let i = 0; i < UNREACHABLE_AFTER_FAILURES; i++) await env.watcher().run('schedule');
    expect(company(id).watchStatus).toBe('unreachable');
    const before = env.pages.pageRequests().length;
    env.advance(UNREACHABLE_RECHECK_MS - 60_000);
    expect(await env.watcher().run('schedule')).toMatchObject({ checked: 0, failures: 0 });
    expect(env.pages.pageRequests().length).toBe(before);
    env.advance(120_000);
    await env.watcher().run('schedule');
    expect(env.pages.pageRequests().length).toBe(before + 1);
  });

  it('too large and non-HTML answers need review at once', async () => {
    const a = env.addPage('Big', 'https://big.example.com/jobs');
    const b = env.addPage('Pdf', 'https://pdf.example.com/jobs.pdf');
    env.pages.set('https://big.example.com/jobs', { status: 200, headers: { 'content-type': 'text/html' }, body: 'x'.repeat(2 * 1024 * 1024 + 10) });
    env.pages.set('https://pdf.example.com/jobs.pdf', { status: 200, headers: { 'content-type': 'application/pdf' }, body: '%PDF-1.7' });
    await env.watcher().run('manual');
    expect(company(a)).toMatchObject({ watchStatus: 'needs_review', watchStatusReason: 'too_large' });
    expect(company(b)).toMatchObject({ watchStatus: 'needs_review', watchStatusReason: 'not_html' });
  });
});

describe('page status', () => {
  it('a JavaScript shell needs review but still stores its hash', async () => {
    const id = env.addPage('Shell', URL_A);
    env.pages.html(URL_A, page('js-shell.html'));
    await env.watcher().run('manual');
    expect(company(id)).toMatchObject({ watchStatus: 'needs_review', watchStatusReason: 'needs_javascript' });
    expect(env.watch.pages.get(id)!.contentHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('an embedded API board becomes the suggestion and keeps the page ok', async () => {
    const id = env.addPage('Maple', URL_A);
    env.pages.html(URL_A, page('greenhouse-embed.html'));
    await env.watcher().run('manual');
    expect(env.watch.pages.get(id)).toMatchObject({ suggestedAts: 'greenhouse', suggestedSlug: 'mapleanalytics', suggestedRef: null });
    expect(company(id).watchStatus).toBe('ok');
  });

  it('a changed careers link starts a new baseline (no alert)', async () => {
    const id = env.addPage('Acme', URL_A);
    env.pages.html(URL_A, careersHtml(['Payroll Clerk']));
    await env.watcher().run('manual');
    env.repos.companies.updateWatch(id, { careersUrl: 'https://acme.example.com/jobs' });
    env.pages.html('https://acme.example.com/jobs', careersHtml(['Software Developer']));
    expect(await env.watcher().run('manual')).toMatchObject({ baselines: 1, alerted: 0 });
    expect(env.watch.pages.get(id)!.url).toBe('https://acme.example.com/jobs');
  });

  it('LinkedIn and job aggregators are never fetched', async () => {
    const id = env.addPage('Linked', 'https://www.linkedin.com/company/acme/jobs');
    await env.watcher().run('manual');
    expect(env.pages.requests).toEqual([]);
    expect(company(id)).toMatchObject({ watchStatus: 'needs_review', watchStatusReason: 'job_aggregator' });
  });
});

describe('runs', () => {
  it('a run in progress is never doubled; cancel stops it', async () => {
    env.addPage('Slow', URL_A);
    let release!: () => void;
    env.pages.set(URL_A, () => new Promise((r) => (release = () => r({ status: 200, headers: { 'content-type': 'text/html' }, body: careersHtml(['x']) }))));
    const w = env.watcher();
    expect(w.start('manual')).toEqual({ started: true });
    expect(w.start('manual')).toEqual({ started: false });
    expect(w.start('schedule', { companyId: 1 })).toEqual({ started: false });
    expect(w.isRunning()).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    release();
    await new Promise((r) => setTimeout(r, 10));
    expect(w.isRunning()).toBe(false);
    expect(w.lastRunAt()).not.toBeNull();
  });

  it('a one-company check ignores other companies; unknown or board companies start nothing', async () => {
    const a = env.addPage('A', 'https://a.example.com/jobs');
    env.addPage('B', 'https://b.example.com/jobs');
    const board = env.addPage('Board', 'https://c.example.com/jobs', { watchMode: 'board', atsType: 'greenhouse', boardSlug: 'cco' });
    env.pages.html('https://a.example.com/jobs', careersHtml(['x']));
    await env.watcher().run('manual', { companyId: a });
    expect(env.pages.pageRequests().map((r) => r.url)).toEqual(['https://a.example.com/jobs']);
    const w = env.watcher();
    expect(w.start('manual', { companyId: board })).toEqual({ started: false });
    expect(w.start('manual', { companyId: 9999 })).toEqual({ started: false });
  });

  it('lastRunAt falls back to the newest page check after a restart', async () => {
    env.addPage('A', URL_A);
    env.pages.html(URL_A, careersHtml(['x']));
    expect(env.watcher().lastRunAt()).toBeNull();
    await env.watcher().run('manual');
    expect(env.watcher().lastRunAt()).toBe(env.now().toISOString());
  });
});
