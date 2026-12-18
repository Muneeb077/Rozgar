import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JobMatch, JobRecord, Settings } from '../../../src/shared/contracts';
import { createDiscoveryService, type DiscoveryDeps, type ScoreJobs } from '../../../src/main/discovery';
import { application } from '../../../src/main/db/schema';
import { createDiscoveryRepos, type DiscoveryRepos } from '../../../src/main/repos';
import { createScheduler } from '../../../src/main/scheduler';
import { makeJob, openTestDb, type TestDb } from '../../helpers/discovery-db';
import { FIXTURE_SECRETS, discoverySettings, fixtureWeb, type FixtureWeb } from '../../helpers/discovery-fixtures';

let t: TestDb;
let repos: DiscoveryRepos;
let web: FixtureWeb;
let settings: Settings;
const clock = new Date('2026-11-12T15:00:00.000Z');

const highScores: ScoreJobs = (jobs) =>
  Promise.resolve(jobs.map((j) => ({ jobId: j.id, score: 90, matchedSkills: [], missingSkills: [], model: 'stub' })));

function service(overrides: Partial<DiscoveryDeps> = {}) {
  return createDiscoveryService({
    repos,
    settings: { get: () => settings },
    secrets: { getForUse: (n) => Promise.resolve(FIXTURE_SECRETS[n] ?? null) },
    http: web.http,
    scoreJobs: highScores,
    now: () => clock,
    ...overrides,
  });
}

/** Boards only (no aggregators / Job Bank), for focused tests. */
function boardsOnly(patch: Partial<Settings['discovery']> = {}) {
  return discoverySettings({
    sources: { greenhouse: { enabled: true }, lever: { enabled: true }, ashby: { enabled: true }, adzuna: { enabled: false }, jooble: { enabled: false }, jobbank: { enabled: false }, smartrecruiters: { enabled: false }, workable: { enabled: false }, recruitee: { enabled: false }, workday: { enabled: false } },
    ...patch,
  });
}

beforeEach(async () => {
  t = await openTestDb();
  repos = createDiscoveryRepos(t.db.orm, { now: () => clock });
  web = fixtureWeb();
  settings = boardsOnly();
});
afterEach(() => t.cleanup());

describe('run lock', () => {
  it('a second service on the same DB cannot start while a run holds the lock', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const a = service({
      http: {
        getJson: async (url, o) => {
          await gate;
          return web.http.getJson(url, o);
        },
        postJson: (url, b, o) => web.http.postJson(url, b, o),
        getText: (url, o) => web.http.getText(url, o),
        postForm: (url, f, o) => web.http.postForm(url, f, o),
      },
    });
    const b = service();
    const ra = a.start('manual');
    expect(ra.started).toBe(true);
    const rb = b.start('schedule');
    expect(rb).toMatchObject({ started: false, runId: ra.runId });
    // Same process: also refused, with the running id.
    expect(a.start('manual')).toMatchObject({ started: false, runId: ra.runId });
    release();
    await ra.done;
    expect(b.start('manual').started).toBe(true);
  });

  it('a run left `running` by a crash is recovered when the service starts', () => {
    repos.runs.tryAcquire({ id: 'crashed', trigger: 'schedule', startedAt: '2026-11-12T14:00:00.000Z', leaseExpiresAt: '2026-11-12T16:00:00.000Z' });
    const s = service();
    expect(repos.runs.history(5)[0]).toMatchObject({ runId: 'crashed', state: 'failed' });
    expect(s.start('catch_up').started).toBe(true);
  });
});

describe('cancellation', () => {
  it('stops fetching, keeps what was fetched, skips scoring, records the run as cancelled', async () => {
    let scoredCalls = 0;
    const controller = new AbortController();
    // The user presses "stop" while Lever is answering.
    web.override('postings/', () => {
      controller.abort();
      return { status: 200, headers: {}, body: [] };
    });
    const s = service({
      scoreJobs: (jobs) => {
        scoredCalls++;
        return highScores(jobs, { signal: new AbortController().signal });
      },
    });
    const r = s.start('manual', { signal: controller.signal });
    const summary = (await r.done)!;
    expect(summary.state).toBe('failed');
    expect(summary.errors.at(-1)).toEqual({ component: 'discovery', message: 'The run was cancelled.' });
    expect(scoredCalls).toBe(0);
    expect(repos.runs.running()).toBeNull();
    expect(s.status()).toMatchObject({ state: 'error', runId: r.runId });
  });

  it('scheduler.cancel() aborts the run in progress', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const s = service({
      http: {
        getJson: async (url, o) => {
          await gate;
          return web.http.getJson(url, o);
        },
        postJson: (u, b, o) => web.http.postJson(u, b, o),
        getText: (u, o) => web.http.getText(u, o),
        postForm: (u, f, o) => web.http.postForm(u, f, o),
      },
    });
    const scheduler = createScheduler({ discovery: s, settings: { get: () => settings } });
    const r = scheduler.runNow();
    expect(r.started).toBe(true);
    expect(s.status().state).toBe('running');
    expect(scheduler.cancel()).toBe(true);
    release();
    while (s.isRunning()) await new Promise((res) => setTimeout(res, 2));
    expect(repos.runs.latest()).toMatchObject({ runId: r.runId, state: 'failed' });
    expect(scheduler.cancel()).toBe(false);
  });
});

describe('filters', () => {
  it('drops jobs already applied to and jobs at companies in cooldown; respects settings filters', async () => {
    // A past application at Hootsuite (cooldown) and one for a specific Geotab role (already applied).
    const appliedEntries = [
      { companyName: 'Hootsuite Inc.', title: 'Some old role', url: null, appliedAt: '2026-11-01T00:00:00.000Z' },
      { companyName: 'Geotab', title: 'PLACEHOLDER', url: null, appliedAt: '2025-01-01T00:00:00.000Z' },
    ];
    // Learn a real Geotab title from a first, unfiltered run, then start over with the history.
    const probe = await service({ appliedHistory: { list: () => [] } }).start('manual').done;
    expect(probe?.state).toBe('succeeded');
    const geotabTitle = repos.jobs.list({ text: 'geotab', limit: 1 }).items[0]!.job.title;
    t.db.sqlite.exec('DELETE FROM match; DELETE FROM job; DELETE FROM board_validator;');
    appliedEntries[1]!.title = geotabTitle;

    settings = boardsOnly({ companyCooldownDays: 30, filters: { roleFamilies: ['tech', 'sales', 'admin', 'business_other'], languages: ['en', 'unknown'] } });
    const summary = (await service({ appliedHistory: { list: () => appliedEntries } }).start('manual').done)!;
    expect(summary.state).toBe('succeeded');
    const jobs = repos.jobs.list({ limit: 500 }).items.map((i) => i.job);
    expect(jobs.some((j) => j.companyName === 'Hootsuite')).toBe(false);
    expect(jobs.some((j) => j.companyName === 'Geotab' && j.title === geotabTitle)).toBe(false);
    expect(jobs.some((j) => j.companyName === 'Geotab')).toBe(true);

    // Tech only: non-tech postings are never stored, whatever the saved role-family filter says.
    expect(t.db.sqlite.prepare(`SELECT count(*) AS n FROM job WHERE role_family <> 'tech'`).get()).toEqual({ n: 0 });
    t.db.sqlite.exec('DELETE FROM match; DELETE FROM job; DELETE FROM board_validator;');
    settings = boardsOnly({ filters: { roleFamilies: ['sales'] } });
    await service().start('manual').done;
    expect(t.db.sqlite.prepare('SELECT count(*) AS n FROM job').get()).toEqual({ n: 0 });
  });

  it('a failing applied-history source is reported, discovery continues', async () => {
    const s = await service({ appliedHistory: { list: () => Promise.reject(new Error('tracker busy')) } }).start('manual').done;
    expect(s?.state).toBe('succeeded');
    expect(s?.errors.some((e) => e.component === 'tracker')).toBe(true);
    expect(s?.jobsNew).toBeGreaterThan(0);
  });

  it('jobs applied to through the DB are not re-queued at the same company within cooldown', async () => {
    await service().start('manual').done;
    const queued = repos.jobs.list({ reviewStates: ['queued'], limit: 500 }).items.map((i) => i.job);
    const target = queued[0]!;
    t.db.orm.insert(application).values({ jobId: target.id, channel: 'ats_form', status: 'Applied', appliedAt: clock.toISOString() }).run();
    t.db.sqlite.exec(`UPDATE job SET review_state = 'new', queued_at = NULL WHERE review_state = 'queued'`);
    t.db.sqlite.prepare(`UPDATE job SET review_state = 'applied' WHERE id = ?`).run(target.id);
    await service().start('manual').done;
    const requeued = repos.jobs.list({ reviewStates: ['queued'], limit: 500 }).items.map((i) => i.job);
    expect(requeued.length).toBeGreaterThan(0);
    expect(requeued.some((j) => j.companyId === target.companyId)).toBe(false);
  });
});

describe('scoring', () => {
  it('a throwing scorer is an error; jobs stay new and are scored next run', async () => {
    const s1 = await service({ scoreJobs: () => Promise.reject(new Error('LLM down')) }).start('manual').done;
    expect(s1?.state).toBe('succeeded');
    expect(s1?.errors).toContainEqual({ component: 'scoring', message: 'Match scoring failed; new jobs will be scored on the next run.' });
    expect(repos.jobs.list({ reviewStates: ['queued'] }).total).toBe(0);
    const seen: JobRecord[] = [];
    await service({
      scoreJobs: (jobs) => {
        seen.push(...jobs);
        return highScores(jobs, { signal: new AbortController().signal });
      },
    }).start('manual').done;
    expect(seen.length).toBe(s1!.jobsNew);
    expect(repos.jobs.list({ reviewStates: ['queued'] }).total).toBe(Math.min(settings.discovery.dailySoftCap, s1!.jobsNew));
  });

  it('ignores hostile scorer output (unknown ids, out-of-range scores)', async () => {
    const hostile: ScoreJobs = (jobs) =>
      Promise.resolve([
        { jobId: 999_999, score: 100, matchedSkills: [], missingSkills: [], model: 'x' },
        { jobId: jobs[0]!.id, score: 1000, matchedSkills: [], missingSkills: [], model: 'x' },
        ...jobs.slice(1, 3).map((j): JobMatch => ({ jobId: j.id, score: 75, matchedSkills: ['a'], missingSkills: [], model: 'x' })),
      ]);
    await service({ scoreJobs: hostile }).start('manual').done;
    const queue = repos.jobs.list({ reviewStates: ['queued'] }).items;
    expect(queue).toHaveLength(2);
    expect(queue.every((i) => i.match?.score === 75)).toBe(true);
  });

  it('jobs below minMatchScore are never queued', async () => {
    settings = boardsOnly({ minMatchScore: 95 });
    await service().start('manual').done;
    expect(repos.jobs.list({ reviewStates: ['queued'] }).total).toBe(0);
  });
});

describe('sources', () => {
  it('aggregators without keys report it; disabled sources are not contacted', async () => {
    settings = discoverySettings({ sources: { greenhouse: { enabled: false }, lever: { enabled: false }, ashby: { enabled: false }, adzuna: { enabled: true }, jooble: { enabled: true }, jobbank: { enabled: false }, smartrecruiters: { enabled: false }, workable: { enabled: false }, recruitee: { enabled: false }, workday: { enabled: false } } });
    const s = await service({ secrets: { getForUse: () => Promise.resolve(null) } }).start('manual').done;
    expect(web.http.requests).toHaveLength(0);
    expect(s?.errors.map((e) => e.component).sort()).toEqual(['adzuna', 'jooble']);
    expect(s?.perSource.map((p) => [p.source, p.errors])).toEqual([['adzuna', 1], ['jooble', 1]]);
  });

  it('no saved searches = aggregators skipped silently', async () => {
    settings = discoverySettings({ searches: [], sources: { greenhouse: { enabled: false }, lever: { enabled: false }, ashby: { enabled: false }, adzuna: { enabled: true }, jooble: { enabled: true }, jobbank: { enabled: false }, smartrecruiters: { enabled: false }, workable: { enabled: false }, recruitee: { enabled: false }, workday: { enabled: false } } });
    const s = await service().start('manual').done;
    expect(web.http.requests).toHaveLength(0);
    expect(s?.errors).toEqual([]);
  });

  it('a board 429 pauses that source using Retry-After', async () => {
    web.override('api.lever.co', () => ({ status: 429, headers: { 'retry-after': '600' }, body: null }));
    const s = await service().start('manual').done;
    expect(s?.state).toBe('succeeded');
    expect(repos.quota.get('lever', clock).pausedUntil).toBe(new Date(clock.getTime() + 600_000).toISOString());
    expect(s?.perSource.find((p) => p.source === 'greenhouse')?.fetched).toBeGreaterThan(0);
  });
});

describe('GPU: scoring only what is new and useful', () => {
  /** A scorer that records every job id it is asked about. */
  function recording(score: (j: JobRecord) => number | null = () => 10) {
    const asked: number[][] = [];
    const fn: ScoreJobs = (jobs) => {
      asked.push(jobs.map((j) => j.id));
      return Promise.resolve(
        jobs.flatMap((j) => {
          const s = score(j);
          return s === null ? [] : [{ jobId: j.id, score: s, matchedSkills: [], missingSkills: [], model: 'stub' }];
        }),
      );
    };
    return { fn, asked };
  }

  it('a second run sends no job that was already scored, skipped or closed', async () => {
    settings = boardsOnly({ dailySoftCap: 100 });
    const first = recording();
    const s1 = await service({ scoreJobs: first.fn }).start('manual').done;
    expect(s1!.jobsNew).toBeGreaterThan(2);
    expect(first.asked.flat().length).toBe(s1!.jobsNew);
    const someJob = repos.jobs.list({ reviewStates: ['new'] }).items[0]!.job;
    expect(repos.jobs.skip(someJob.id)).toBe(true);

    const second = recording();
    await service({ scoreJobs: second.fn }).start('manual').done;
    expect(second.asked.flat()).toEqual([]);
  });

  it('with the daily queue already full, a run makes no scoring call', async () => {
    settings = boardsOnly({ dailySoftCap: 1 });
    // The first run scores only one job, so others stay unscored.
    let scoredOne = false;
    const first = recording(() => (scoredOne ? null : ((scoredOne = true), 90)));
    await service({ scoreJobs: first.fn }).start('manual').done;
    expect(repos.jobs.list({ reviewStates: ['queued'] }).total).toBe(1);
    expect(repos.jobs.list({ reviewStates: ['new'] }).items.some((i) => i.match === null)).toBe(true);

    const second = recording();
    await service({ scoreJobs: second.fn }).start('manual').done;
    expect(second.asked).toEqual([]);
  });

  it('a job the scorer keeps failing on is not sent again after 3 tries', async () => {
    settings = boardsOnly({ dailySoftCap: 100 });
    let bad: number | null = null;
    const scorer = recording((j) => {
      bad ??= j.id;
      return j.id === bad ? null : 10;
    });
    const svc = service({ scoreJobs: scorer.fn });
    await svc.start('manual').done;
    const companyId = repos.jobs.list({}).items[0]!.job.companyId;
    // Later runs bring new postings, so the scorer still works for others in the same call.
    for (let run = 2; run <= 5; run++) {
      repos.jobs.upsertMany([{ job: makeJob({ externalId: `extra-${run}`, title: `Software Developer ${run}`, url: `https://boards.greenhouse.io/acme/jobs/extra-${run}` }), companyId }], clock.toISOString());
      await svc.start('manual').done;
    }
    const triesOfBad = scorer.asked.filter((ids) => ids.includes(bad!)).length;
    expect(triesOfBad).toBe(3);
  });

  it('a whole failed call (model down) does not count against the jobs', async () => {
    settings = boardsOnly({ dailySoftCap: 100 });
    let current: ScoreJobs = () => Promise.reject(new Error('LLM down'));
    const svc = service({ scoreJobs: (jobs, o) => current(jobs, o) });
    for (let i = 0; i < 4; i++) await svc.start('manual').done;
    const after = recording();
    current = after.fn;
    const s = await svc.start('manual').done;
    expect(after.asked.flat().length).toBeGreaterThan(0);
    expect(s!.errors.some((e) => e.component === 'scoring')).toBe(false);
  });
});
