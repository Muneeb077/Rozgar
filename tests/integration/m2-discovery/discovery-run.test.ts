/**
 * M2-1 acceptance: fixtures for every source -> discovery run -> DB holds deduped, filtered jobs; a
 * second run with 304s keeps the postings; quota exhaustion is recorded; history has per-source
 * counts. Real encrypted SQLite, real adapters and pipeline, fixture HTTP only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DiscoveryRunSummarySchema,
  DiscoveryStatusSchema,
  JobListResultSchema,
  type JobMatch,
  type JobRecord,
  type Settings,
} from '../../../src/shared/contracts';
import { createDiscoveryService, registerDiscoveryHandlers, type DiscoveryService } from '../../../src/main/discovery';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createDiscoveryRepos, type DiscoveryRepos } from '../../../src/main/repos';
import { createScheduler } from '../../../src/main/scheduler';
import { dedupeHash } from '../../../src/main/pipeline';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { FIXTURE_SECRETS, JOBBANK_CSV_URL, discoverySettings, fixtureWeb, type FixtureWeb } from '../../helpers/discovery-fixtures';

let t: TestDb;
let repos: DiscoveryRepos;
let web: FixtureWeb;
let settings: Settings;
let clock: Date;
let scored: number[];
let service: DiscoveryService;

/** Deterministic stub for M2-2's `scoreJobs`: tech jobs score high, the rest low. */
function scoreJobs(jobs: readonly JobRecord[]): Promise<JobMatch[]> {
  scored.push(...jobs.map((j) => j.id));
  return Promise.resolve(jobs.map((j) => ({ jobId: j.id, score: j.roleFamily === 'tech' ? 70 + (j.id % 30) : 30, matchedSkills: [], missingSkills: [], model: 'stub' })));
}

function makeService(): DiscoveryService {
  return createDiscoveryService({
    repos,
    settings: { get: () => settings },
    secrets: { getForUse: (name) => Promise.resolve(FIXTURE_SECRETS[name] ?? null) },
    http: web.http,
    scoreJobs,
    jobBankCsvUrl: () => JOBBANK_CSV_URL,
    now: () => clock,
  });
}

beforeEach(async () => {
  t = await openTestDb();
  repos = createDiscoveryRepos(t.db.orm, { now: () => clock });
  web = fixtureWeb();
  settings = discoverySettings({ dailySoftCap: 5 });
  clock = new Date('2026-11-12T15:00:00.000Z');
  scored = [];
  service = makeService();
});
afterEach(() => t.cleanup());

async function run(trigger: 'manual' | 'schedule' = 'manual') {
  const r = service.start(trigger);
  expect(r.started).toBe(true);
  const summary = await r.done;
  expect(summary).not.toBeNull();
  return DiscoveryRunSummarySchema.parse(summary);
}

const allJobs = () => repos.jobs.list({ languages: ['en', 'fr', 'unknown'], limit: 500 }).items.map((i) => i.job);

describe('discovery run over fixtures for every source', () => {
  it('stores deduped, filtered jobs, grows the registry and fills the queue up to the cap', async () => {
    const summary = await run();
    expect(summary.state).toBe('succeeded');
    const bySource = Object.fromEntries(summary.perSource.map((p) => [p.source, p]));
    expect(Object.keys(bySource).sort()).toEqual(['adzuna', 'ashby', 'greenhouse', 'jobbank', 'jooble', 'lever']);
    for (const s of ['greenhouse', 'lever', 'ashby', 'adzuna', 'jooble'] as const) expect(bySource[s]!.fetched).toBeGreaterThan(0);
    expect(bySource.jobbank!.fetched).toBeGreaterThan(0);
    expect(bySource.adzuna!.quotaRemaining).toBe(240);

    const jobs = allJobs();
    expect(jobs.length).toBe(summary.jobsNew);
    expect(jobs.length).toBeGreaterThan(15);
    // Tech only: sales/admin/business postings in the fixtures are not stored.
    expect(jobs.every((j) => j.roleFamily === 'tech')).toBe(true);
    expect(jobs.some((j) => j.title.startsWith('Account Manager'))).toBe(false);
    // Job sources count new postings; Job Bank counts new boards (CSV link + probe).
    expect(summary.perSource.filter((p) => p.source !== 'jobbank').reduce((n, p) => n + p.new, 0)).toBe(summary.jobsNew);
    expect(bySource.jobbank!.new).toBe(2);
    // Deduped: no two stored postings share a dedupe hash or URL.
    expect(new Set(jobs.map((j) => dedupeHash(j))).size).toBe(jobs.length);
    expect(new Set(jobs.map((j) => j.url)).size).toBe(jobs.length);
    // Filtered: French (default languages) and non-Canadian postings are not stored.
    expect(jobs.some((j) => j.lang === 'fr')).toBe(false);
    expect(jobs.some((j) => /Austin/.test(j.location))).toBe(false);
    expect(jobs.some((j) => j.title === 'Senior Product Manager')).toBe(false);

    // Registry growth: aggregator board links, Job Bank CSV board link, Job Bank probe.
    expect(repos.companies.findBoard('lever', 'northwind-pay')).toMatchObject({ discoveredVia: 'jooble', archivedAt: null });
    expect(repos.companies.findBoard('greenhouse', 'northwindanalytics')).toMatchObject({ discoveredVia: 'jobbank', archivedAt: null });
    expect(jobs.some((j) => j.title === 'Data Analyst' && j.boardSlug === 'northwindanalytics')).toBe(true);
    // 404 boards are archived (contosoenergy from Jooble, litware from the Job Bank CSV).
    expect(repos.companies.findBoard('greenhouse', 'contosoenergy')?.archivedAt).toBe(clock.toISOString());
    expect(repos.companies.findBoard('lever', 'litware')?.archivedAt).toBe(clock.toISOString());
    // ... but the aggregator posting on the archived board is kept under the employer.
    expect(jobs.find((j) => j.title === 'Integration Engineer')).toMatchObject({ companyName: 'Contoso Energy', boardSlug: 'contosoenergy' });
    expect(summary.errors.some((e) => e.component === 'greenhouse' && e.message.includes('contosoenergy'))).toBe(true);
    // Secrets never reach the run history.
    expect(JSON.stringify(summary)).not.toMatch(/def456secret|k-1234-5678-secret/);

    // Queue: capped at dailySoftCap, best scores, all at or above minMatchScore.
    const queue = repos.jobs.list({ reviewStates: ['queued'] });
    expect(queue.total).toBe(5);
    const scores = queue.items.map((i) => i.match!.score);
    expect(Math.min(...scores)).toBeGreaterThanOrEqual(settings.discovery.minMatchScore);
    const allScores = repos.jobs.list({ minScore: 0 }).items.flatMap((i) => (i.match ? [i.match.score] : [])).sort((a, b) => b - a);
    expect([...scores].sort((a, b) => b - a)).toEqual(allScores.slice(0, 5));
    expect(new Set(scored).size).toBe(scored.length);
  });

  it('second run with 304s keeps postings, sends validators, and does not re-score', async () => {
    const first = await run();
    const before = allJobs();
    const boardJobs = before.filter((j) => ['greenhouse', 'lever', 'ashby'].includes(j.source));
    expect(boardJobs.length).toBeGreaterThan(0);
    const scoredFirst = scored.length;
    web.http.requests.length = 0;

    clock = new Date('2026-11-12T22:00:00.000Z');
    const second = await run('schedule');
    expect(second.state).toBe('succeeded');
    const gh = web.requestsTo('boards/ada18/');
    expect(gh).toHaveLength(1);
    expect(gh[0]!.options?.headers?.['if-none-match']).toBe('"boardsada18-v1"');
    const after = allJobs();
    expect(after.map((j) => j.id).sort()).toEqual(expect.arrayContaining(before.map((j) => j.id).sort()));
    expect(after.length).toBe(before.length);
    const bySource = Object.fromEntries(second.perSource.map((p) => [p.source, p]));
    expect(bySource.greenhouse).toMatchObject({ fetched: 0, new: 0 });
    expect(second.jobsNew).toBe(0);
    // Unchanged boards were still "seen" this run.
    const seen = t.db.sqlite.prepare(`SELECT count(*) AS n FROM job WHERE source = 'greenhouse' AND last_seen_at = ?`).get(clock.toISOString()) as { n: number };
    expect(seen.n).toBe(boardJobs.filter((j) => j.source === 'greenhouse').length);
    // Already-scored jobs are not sent to the scorer again; the daily cap is shared across runs.
    expect(scored.length).toBe(scoredFirst);
    expect(repos.jobs.list({ reviewStates: ['queued'] }).total).toBe(5);
    expect(first.runId).not.toBe(second.runId);
  });

  it('records quota exhaustion, pauses the source and skips it next run', async () => {
    web.override(/api\.adzuna\.com/, () => ({ status: 429, headers: { 'retry-after': '120' }, body: { exception: 'USAGE_LIMIT_EXCEEDED' } }));
    const first = await run();
    const adzuna = first.perSource.find((p) => p.source === 'adzuna')!;
    expect(adzuna).toMatchObject({ fetched: 0, errors: 1, quotaRemaining: 0 });
    expect(first.state).toBe('succeeded');
    const q = repos.quota.get('adzuna', clock);
    expect(q).toMatchObject({ requestsUsed: 1, quotaRemaining: 0, pausedUntil: '2026-11-13T00:00:00.000Z' });
    // The rest of the run was unaffected.
    expect(first.perSource.find((p) => p.source === 'greenhouse')!.fetched).toBeGreaterThan(0);

    web.http.requests.length = 0;
    clock = new Date('2026-11-12T18:00:00.000Z');
    const second = await run();
    expect(web.requestsTo('adzuna')).toHaveLength(0);
    expect(second.errors.some((e) => e.component === 'adzuna' && e.message.startsWith('Paused until 2026-11-13T00:00:00.000Z'))).toBe(true);

    // Next UTC day: the source runs again with a fresh counter.
    web.clearOverrides();
    clock = new Date('2026-11-13T01:00:00.000Z');
    const third = await run();
    expect(third.perSource.find((p) => p.source === 'adzuna')).toMatchObject({ errors: 0, quotaRemaining: 240 });
  });

  it('respects the daily request budget', async () => {
    t.db.sqlite.prepare(`INSERT INTO source_quota (source, day, requests_used) VALUES ('jooble', '2026-11-12', 20)`).run();
    const s = await run();
    expect(web.requestsTo('jooble.org')).toHaveLength(0);
    expect(s.errors.some((e) => e.component === 'jooble' && /budget/.test(e.message))).toBe(true);
  });

  it('one source failing (network error, invalid body) never fails the run', async () => {
    web.override('api.lever.co', () => {
      throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    });
    web.override('api.ashbyhq.com', () => ({ status: 200, headers: {}, body: '<html>' }));
    web.override('jooble.org', () => {
      throw new Error('socket hang up');
    });
    const s = await run();
    expect(s.state).toBe('succeeded');
    const bySource = Object.fromEntries(s.perSource.map((p) => [p.source, p]));
    expect(bySource.lever!.errors).toBeGreaterThan(0);
    expect(bySource.ashby!.errors).toBeGreaterThan(0);
    expect(bySource.greenhouse!.fetched).toBeGreaterThan(0);
    expect(s.jobsNew).toBeGreaterThan(0);
    // Failed boards are not archived (only 404s are).
    expect(repos.companies.listActiveBoards('lever').map((b) => b.slug)).toContain('fullscript');
  });

  it('history and status come through the IPC router and match the contract', async () => {
    const handlers: IpcHandlers = {};
    const scheduler = createScheduler({ discovery: service, settings: { get: () => settings } });
    registerDiscoveryHandlers(handlers, { discovery: service, scheduler, jobs: repos.jobs });
    const router = createIpcRouter({ handlers, isTrustedSender: () => true });
    const event = {} as IpcSenderEvent;

    const started = await router.dispatch('discovery.runNow', event, undefined);
    expect(started).toMatchObject({ ok: true, data: { started: true } });
    const again = await router.dispatch('discovery.runNow', event, undefined);
    expect(again).toMatchObject({ ok: true, data: { started: false } });
    const running = await router.dispatch('discovery.status', event, undefined);
    expect(running.ok && DiscoveryStatusSchema.parse(running.data).state).toBe('running');
    while (service.isRunning()) await new Promise((r) => setTimeout(r, 5));

    const status = await router.dispatch('discovery.status', event, undefined);
    expect(status.ok && status.data).toMatchObject({ state: 'idle', progress: { sourcesDone: 6, sourcesTotal: 6 } });
    const history = await router.dispatch('discovery.history', event, { limit: 5 });
    expect(history.ok).toBe(true);
    const runs = history.ok ? (history.data as Array<{ perSource: Array<{ source: string; fetched: number }> }>) : [];
    expect(runs).toHaveLength(1);
    expect(runs[0]!.perSource.find((p) => p.source === 'lever')!.fetched).toBeGreaterThan(0);

    const list = await router.dispatch('jobs.list', event, { reviewStates: ['queued'] });
    expect(list.ok).toBe(true);
    const items = JobListResultSchema.parse(list.ok ? list.data : null).items;
    expect(items).toHaveLength(5);
    const skip = await router.dispatch('jobs.skip', event, { id: items[0]!.job.id });
    expect(skip).toEqual({ ok: true, data: { ok: true } });
    const missing = await router.dispatch('jobs.skip', event, { id: 999_999 });
    expect(missing).toMatchObject({ ok: false, error: { code: 'FAILED' } });
    expect((await router.dispatch('jobs.list', event, { reviewStates: ['queued'] })).ok && repos.jobs.list({ reviewStates: ['queued'] }).total).toBe(4);
  });
});
