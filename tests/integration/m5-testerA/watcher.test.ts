/**
 * Tester A (M5, round 1): the careers-page watcher against a mock HttpClient (no network) and a real
 * encrypted DB, plus how it interacts with the watchlist service (`update`, `acceptSuggestion`) and the
 * settings store (interval, on/off). Known bugs are `it.fails` with their ledger id.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSettingsStore } from '../../../src/main/settings/store';
import { createWatcherScheduler } from '../../../src/main/watcher/schedule';
import { UNREACHABLE_AFTER_FAILURES } from '../../../src/main/watcher/service';
import { createWatchlistService } from '../../../src/main/watchlist/service';
import type { SchedulerClock } from '../../../src/main/scheduler/scheduler';
import { careersHtml, START, watcherEnv, type WatcherEnv } from '../../unit/m5-3/watcher-env';

let env: WatcherEnv;
beforeEach(async () => {
  env = await watcherEnv();
});
afterEach(() => env.cleanup());

const H = 3_600_000;
const URL_A = 'https://careers.alpha.example.com/jobs';
const URL_B = 'https://careers.beta.example.com/jobs';

const status = (id: number) => {
  const c = env.repos.companies.get(id)!;
  return [c.watchStatus, c.watchStatusReason];
};
const alerts = () => env.watch.alerts.list({ includeDismissed: true, limit: 50 });

describe('baseline, tech lines, non-tech changes, merge window', () => {
  it('the first check is only a baseline; a tech line alerts; a non-tech change does not', async () => {
    const id = env.addPage('Alpha', URL_A);
    env.pages.html(URL_A, careersHtml(['Office Coordinator', 'Senior Software Engineer']));
    const w = env.watcher();
    expect(await w.run('manual')).toMatchObject({ baselines: 1, alerted: 0 });
    expect(alerts()).toHaveLength(0);
    expect(env.notices).toHaveLength(0);

    env.advance(H);
    env.pages.html(URL_A, careersHtml(['Office Coordinator', 'Senior Software Engineer', 'Warehouse Associate', 'Receptionist']));
    expect(await w.run('manual')).toMatchObject({ alerted: 0 });
    expect(alerts()).toHaveLength(0);

    env.advance(H);
    env.pages.html(URL_A, careersHtml(['Office Coordinator', 'Senior Software Engineer', 'Warehouse Associate', 'Receptionist', 'Data Engineer (Remote)']));
    expect(await w.run('manual')).toMatchObject({ alerted: 1 });
    expect(alerts().map((a) => [a.companyId, a.lines])).toEqual([[id, ['Data Engineer (Remote)']]]);
    expect(env.notices.map((n) => n.message)).toEqual(['1 careers page has new tech mentions']);
    expect(status(id)).toEqual(['ok', null]);
  });

  it('a removed tech line, or one re-dated, is not new', async () => {
    env.addPage('Alpha', URL_A);
    env.pages.html(URL_A, careersHtml(['Backend Developer', 'Posted 3 days ago']));
    const w = env.watcher();
    await w.run('manual');
    env.advance(H);
    env.pages.html(URL_A, careersHtml(['Posted 4 days ago']));
    await w.run('manual');
    expect(alerts()).toHaveLength(0);
  });

  it('a second tech change within 24 h merges into the open alert; after 24 h it is a new alert', async () => {
    env.addPage('Alpha', URL_A);
    const jobs = ['Office Coordinator'];
    env.pages.html(URL_A, careersHtml(jobs));
    const w = env.watcher();
    await w.run('manual');
    const step = async (line: string, wait: number) => {
      env.advance(wait);
      jobs.push(line);
      env.pages.html(URL_A, careersHtml(jobs));
      await w.run('manual');
    };
    await step('QA Analyst', H);
    await step('DevOps Engineer', 10 * H);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]!.lines).toEqual(['DevOps Engineer', 'QA Analyst']);
    await step('Cloud Architect', 25 * H);
    expect(alerts()).toHaveLength(2);
  });

  // B5-A06: the window slides with every merge, and older unread lines fall off past 10.
  it('B5-A06: an alert is never extended past 24 h after it was first raised', async () => {
    env.addPage('Alpha', URL_A);
    const jobs = ['Office Coordinator'];
    env.pages.html(URL_A, careersHtml(jobs));
    const w = env.watcher();
    await w.run('manual');
    for (const line of ['QA Analyst', 'DevOps Engineer', 'Cloud Architect', 'iOS Developer']) {
      env.advance(20 * H);
      jobs.push(line);
      env.pages.html(URL_A, careersHtml(jobs));
      await w.run('manual');
    }
    // 80 h of changes: expected at least two alerts (each < 24 h old when merged into).
    expect(alerts().length).toBeGreaterThan(1);
  });

  it('B5-A06: merging never drops unread tech lines of the open alert', async () => {
    env.addPage('Alpha', URL_A);
    const jobs = ['Office Coordinator'];
    env.pages.html(URL_A, careersHtml(jobs));
    const w = env.watcher();
    await w.run('manual');
    env.advance(H);
    const first = Array.from({ length: 8 }, (_, i) => `Software Developer ${i + 1}`);
    jobs.push(...first);
    env.pages.html(URL_A, careersHtml(jobs));
    await w.run('manual');
    env.advance(H);
    jobs.push('Data Engineer A', 'Data Engineer B', 'Data Engineer C', 'Data Engineer D');
    env.pages.html(URL_A, careersHtml(jobs));
    await w.run('manual');
    // 12 unread tech lines: either a second alert or all of them kept somewhere.
    const lines = alerts().flatMap((a) => a.lines);
    for (const l of first) expect(lines).toContain(l);
  });
});

describe('failures, unreachable, weekly back-off', () => {
  it('5 failures in a row → unreachable; then checked only once a week; a success resets', async () => {
    const id = env.addPage('Alpha', URL_A);
    env.pages.set(URL_A, { status: 500 });
    const w = env.watcher();
    for (let i = 1; i < UNREACHABLE_AFTER_FAILURES; i++) {
      await w.run('schedule');
      expect(env.watch.pages.get(id)!.consecutiveFailures).toBe(i);
      expect(status(id)[0]).toBe('ok');
      env.advance(24 * H);
    }
    await w.run('schedule');
    expect(status(id)).toEqual(['unreachable', 'http_error']);
    const count = () => env.pages.pageRequests().filter((r) => r.url === URL_A).length;
    const n = count();
    for (let d = 1; d <= 6; d++) {
      env.advance(24 * H);
      await w.run('schedule');
    }
    expect(count()).toBe(n);
    env.advance(24 * H + 1);
    env.pages.html(URL_A, careersHtml(['Payroll Clerk']));
    await w.run('schedule');
    expect(count()).toBe(n + 1);
    expect(status(id)).toEqual(['ok', null]);
    expect(env.watch.pages.get(id)!.consecutiveFailures).toBe(0);
  });

  it('a page budget stops the run and the next run continues with the pages not reached', async () => {
    const ids = [1, 2, 3, 4, 5].map((n) => {
      const url = `https://p${n}.example.com/careers`;
      env.pages.html(url, careersHtml([`Role ${n}`]));
      return env.addPage(`P${n}`, url);
    });
    const w = env.watcher({ limits: { maxPages: 3 } });
    await w.run('schedule');
    const checked = () => ids.filter((id) => env.watch.pages.get(id)?.lastCheckedAt);
    expect(checked()).toHaveLength(3);
    env.advance(H);
    await w.run('schedule');
    expect(checked()).toHaveLength(5);
  });

  it('a time budget stops the run (stoppedBy budget) and the rest is deferred', async () => {
    for (let n = 1; n <= 4; n++) {
      const url = `https://t${n}.example.com/careers`;
      env.pages.set(url, () => {
        env.advance(10 * 60_000);
        return { status: 200, headers: { 'content-type': 'text/html' }, body: careersHtml([`Role ${n}`]) };
      });
      env.addPage(`T${n}`, url);
    }
    const w = env.watcher({ limits: { maxRunMs: 15 * 60_000, concurrency: 1 } });
    const s = await w.run('schedule');
    expect(s).toMatchObject({ stoppedBy: 'budget' });
    expect(s!.deferred).toBeGreaterThan(0);
  });
});

describe('watchlist.update / acceptSuggestion reset the baseline', () => {
  const service = () => createWatchlistService({ orm: env.t.db.orm, companies: env.repos.companies, repos: env.watch });

  it('a new careers link starts a new baseline (no alert from the new page\'s existing lines)', async () => {
    const id = env.addPage('Alpha', URL_A);
    env.pages.html(URL_A, careersHtml(['Office Coordinator']));
    env.pages.html(URL_B, careersHtml(['Office Coordinator', 'Senior Backend Developer', 'Machine Learning Engineer']));
    const w = env.watcher();
    await w.run('manual');
    service().update({ companyId: id, careersUrl: URL_B });
    expect(env.watch.pages.get(id)).toBeNull();
    env.advance(H);
    expect(await w.run('manual')).toMatchObject({ baselines: 1, alerted: 0 });
    expect(alerts()).toHaveLength(0);
  });

  it('switching on/off keeps the baseline; an off company is never fetched', async () => {
    const id = env.addPage('Alpha', URL_A);
    env.pages.html(URL_A, careersHtml(['Office Coordinator']));
    const w = env.watcher();
    await w.run('manual');
    service().update({ companyId: id, enabled: false });
    const n = env.pages.pageRequests().length;
    env.advance(H);
    await w.run('manual');
    expect(w.start('manual', { companyId: id })).toEqual({ started: false });
    expect(env.pages.pageRequests().length).toBe(n);
    service().update({ companyId: id, enabled: true });
    env.pages.html(URL_A, careersHtml(['Office Coordinator', 'Full-stack Developer']));
    env.advance(H);
    await w.run('manual');
    expect(alerts().map((a) => a.lines)).toEqual([['Full-stack Developer']]);
  });

  it('acceptSuggestion: an embedded board found by the watcher becomes a polled board and the page is no longer fetched', async () => {
    const id = env.addPage('Alpha', URL_A);
    env.pages.html(URL_A, careersHtml(['Office Coordinator'], ['<iframe src="https://job-boards.greenhouse.io/embed/job_board?for=alphaco"></iframe>']).replace('<p><iframe', '<iframe'));
    const w = env.watcher();
    await w.run('manual');
    const entry = service().get(id)!;
    expect(entry.suggestedBoard).toEqual({ atsType: 'greenhouse', boardSlug: 'alphaco' });
    service().acceptSuggestion(id);
    expect(env.repos.companies.listActiveBoards('greenhouse').map((b) => b.slug)).toEqual(['alphaco']);
    const n = env.pages.pageRequests().length;
    env.advance(25 * H);
    await w.run('schedule');
    expect(env.pages.pageRequests().length).toBe(n);
  });
});

describe('JavaScript shells and import review reasons', () => {
  it('B5-A07 (observation): a short page is needs_javascript and still alerts on a new tech line', async () => {
    const id = env.addPage('Tiny', URL_A);
    const tiny = (extra: string) => `<html><body><h1>Careers</h1><p>Join our team</p>${extra}</body></html>`;
    env.pages.html(URL_A, tiny(''));
    const w = env.watcher();
    await w.run('manual');
    expect(status(id)).toEqual(['needs_review', 'needs_javascript']);
    env.advance(H);
    env.pages.html(URL_A, tiny('<p>Senior Backend Developer</p>'));
    await w.run('manual');
    // Consistent with the M5-3 card (it only sets the status and keeps the hash), but the UI reason
    // says Rozgar "can't read" the page while an alert from it is shown. Logged Low.
    expect(alerts()).toHaveLength(1);
    expect(status(id)).toEqual(['needs_review', 'needs_javascript']);
  });

  // B5-A05: a review row the user ticked in the import loses its reason on the first good check.
  it('B5-A05: an imported shared_link / not_a_careers_page page keeps its review reason after a successful check', async () => {
    const id = env.repos.companies.insertWatched({
      name: 'Azure Two Ltd.',
      atsType: 'other',
      watchMode: 'page',
      discoveredVia: 'import',
      careersUrl: URL_A,
      watchStatus: 'needs_review',
      watchStatusReason: 'shared_link',
    })!;
    env.pages.html(URL_A, careersHtml(['Cloud Engineer']));
    await env.watcher().run('manual');
    expect(status(id)).toEqual(['needs_review', 'shared_link']);
  });

  it('B5-A05: a failed check does not replace an import reason either; a watcher reason still clears on success', async () => {
    const imported = env.repos.companies.insertWatched({
      name: 'Shared Co',
      atsType: 'other',
      watchMode: 'page',
      discoveredVia: 'import',
      careersUrl: URL_A,
      watchStatus: 'needs_review',
      watchStatusReason: 'not_a_careers_page',
    })!;
    const watcherSet = env.addPage('Beta', URL_B);
    env.store.setStatus(watcherSet, 'needs_review', 'too_large');
    env.pages.set(URL_A, { status: 200, headers: { 'content-type': 'application/pdf' }, body: '%PDF-1.4' });
    env.pages.html(URL_B, careersHtml(['Cloud Engineer']));
    await env.watcher().run('manual');
    expect(status(imported)).toEqual(['needs_review', 'not_a_careers_page']);
    expect(status(watcherSet)).toEqual(['ok', null]);
  });

  it('B5-A05: re-saving the same link is the user\'s decision: it clears the import reason and keeps the baseline', async () => {
    const id = env.repos.companies.insertWatched({
      name: 'Azure Two Ltd.',
      atsType: 'other',
      watchMode: 'page',
      discoveredVia: 'import',
      careersUrl: URL_A,
      watchStatus: 'needs_review',
      watchStatusReason: 'shared_link',
    })!;
    env.pages.html(URL_A, careersHtml(['Cloud Engineer']));
    await env.watcher().run('manual');
    const service = createWatchlistService({ orm: env.t.db.orm, companies: env.repos.companies, repos: env.watch });
    expect(service.update({ companyId: id, careersUrl: URL_A })).toMatchObject({ watchStatus: 'ok', watchStatusReason: null, enabled: true });
    expect(env.watch.pages.get(id)?.lines).toEqual(expect.arrayContaining(['Cloud Engineer']));
    env.advance(H);
    env.pages.html(URL_A, careersHtml(['Cloud Engineer', 'Data Analyst']));
    await env.watcher().run('manual');
    expect(status(id)).toEqual(['ok', null]);
    expect(alerts().map((a) => a.lines)).toEqual([['Data Analyst']]);
  });

  it('B5-A13: an archived page is watched again after the user saves a new link (or the same one)', async () => {
    const id = env.addPage('Alpha', URL_A);
    env.repos.companies.archive([id], '2026-12-01T00:00:00.000Z');
    const service = createWatchlistService({ orm: env.t.db.orm, companies: env.repos.companies, repos: env.watch });
    const w = env.watcher();
    expect(w.start('manual', { companyId: id })).toEqual({ started: false });
    expect(service.update({ companyId: id, careersUrl: URL_A }).archivedAt).toBeNull();
    env.repos.companies.archive([id], '2026-12-02T00:00:00.000Z');
    expect(service.update({ companyId: id, careersUrl: URL_B }).archivedAt).toBeNull();
    env.pages.html(URL_B, careersHtml(['Office Coordinator']));
    expect(await w.run('manual', { companyId: id })).toMatchObject({ baselines: 1 });
  });

  // B5-A02: aggregators the importer recognises are fetched by the watcher when the user ticks them.
  it('B5-A02: a ticked job_aggregator row (eluta.ca, ziprecruiter.ca, indeed.co.uk, careerbuilder.ca) is never fetched', async () => {
    const urls = ['https://www.eluta.ca/jobs-at-acme', 'https://www.ziprecruiter.ca/c/Acme/Jobs', 'https://uk.indeed.co.uk/cmp/acme', 'https://www.careerbuilder.ca/jobs/acme'];
    urls.forEach((u, i) => {
      env.repos.companies.insertWatched({ name: `Agg ${i}`, atsType: 'other', watchMode: 'page', discoveredVia: 'import', careersUrl: u, watchStatus: 'needs_review', watchStatusReason: 'job_aggregator' });
      env.pages.html(u, careersHtml(['Developer']));
    });
    await env.watcher().run('manual');
    expect(env.pages.requests.map((r) => new URL(r.url).hostname)).toEqual([]);
  });
});

describe('scheduler with the real settings store and watcher', () => {
  function sched(lastCheck: { at: number } = { at: START }) {
    const store = createSettingsStore(env.t.db.orm);
    store.setOnboardingFinished(new Date(START - 48 * H).toISOString());
    let now = START;
    const timers: Array<{ at: number; fn: () => void; id: number }> = [];
    let ids = 1;
    const clock: SchedulerClock = {
      now: () => new Date(now),
      setTimeout: (fn, ms) => {
        timers.push({ at: now + ms, fn, id: ids++ });
        return ids - 1;
      },
      clearTimeout: (h) => {
        const i = timers.findIndex((t) => t.id === h);
        if (i >= 0) timers.splice(i, 1);
      },
    };
    const starts: string[] = [];
    const w = env.watcher();
    const watcher = {
      start: (trigger: 'schedule' | 'catch_up' | 'manual', o?: { companyId?: number }) => {
        starts.push(o?.companyId === undefined ? trigger : `one:${o.companyId}`);
        return w.start(trigger, o);
      },
      isRunning: () => w.isRunning(),
      cancel: () => w.cancel(),
      lastRunAt: () => w.lastRunAt(),
      lastStartedAt: () => w.lastStartedAt(),
    };
    void lastCheck;
    const s = createWatcherScheduler({ watcher, settings: store, clock, ready: () => true, maxTimerMs: 15 * 60_000 });
    let fires = 0;
    const advance = async (ms: number) => {
      const end = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const t = timers[0];
        if (!t || t.at > end) break;
        timers.shift();
        now = t.at;
        fires++;
        env.advance(Math.max(0, now - env.now().getTime()));
        t.fn();
        await new Promise((r) => setTimeout(r, 0));
      }
      now = end;
    };
    return { s, store, starts, advance, watcher, fires: () => fires };
  }

  it('the on/off switch and the interval take effect without a restart', async () => {
    env.addPage('Alpha', URL_A);
    env.pages.html(URL_A, careersHtml(['Office Coordinator']));
    const h = sched();
    h.s.start();
    await h.advance(1000);
    expect(h.starts).toEqual(['catch_up']);
    h.store.set({ watchlist: { pageChecksEnabled: false, pageCheckIntervalHours: 24, extraKeywords: [] } });
    await h.advance(23 * H);
    expect(h.starts).toEqual(['catch_up']);
    // Still off: nothing starts.
    await h.advance(60_000);
    expect(h.starts).toEqual(['catch_up']);
    h.store.set({ watchlist: { pageChecksEnabled: true, pageCheckIntervalHours: 12, extraKeywords: [] } });
    await h.advance(1000);
    expect(h.starts.length).toBe(2);
    await h.advance(11 * H);
    expect(h.starts.length).toBe(2);
    await h.advance(H + 16 * 60_000);
    expect(h.starts.length).toBe(3);
    h.s.stop();
  });

  // B5-A09: overdue but switched off (or setup not finished, or a run in progress) → a 1 s timer loop.
  it('B5-A09: an overdue scheduler that may not run wakes at most every 15 minutes', async () => {
    const h = sched();
    h.store.set({ watchlist: { pageChecksEnabled: false, pageCheckIntervalHours: 24, extraKeywords: [] } });
    h.s.start();
    const before = h.fires();
    await h.advance(5 * 60_000);
    // Five minutes switched off and overdue: at most one wake-up (15 min cap), not ~300.
    expect(h.fires() - before).toBeLessThanOrEqual(1);
    h.s.stop();
  });

  // B5-A08: after a restart, a one-company "Check now" counts as the last full run.
  it('B5-A08: a one-company check after a restart does not postpone the overdue full run', async () => {
    const a = env.addPage('Alpha', URL_A);
    env.addPage('Beta', URL_B);
    env.pages.html(URL_A, careersHtml(['Office Coordinator']));
    env.pages.html(URL_B, careersHtml(['Office Coordinator']));
    // Both pages last checked 23 h ago by the previous process.
    env.watch.pages.save(a, { url: URL_A, lastCheckedAt: new Date(START - 23 * H).toISOString() });
    const h = sched();
    // The scheduler is started (not due yet: due in 1 h); the user checks one company now.
    h.s.start();
    h.watcher.start('manual', { companyId: a });
    await h.advance(5000);
    // Two hours later the full run (due 1 h after start) must have started.
    await h.advance(2 * H);
    expect(h.starts.filter((s) => s === 'schedule' || s === 'catch_up').length).toBeGreaterThan(0);
    h.s.stop();
  });
});
