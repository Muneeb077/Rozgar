/**
 * B2-04 (M3-0b): discovery marks a stored board posting `closed` when its board no longer lists it
 * for 2 consecutive successful polls; closed jobs leave the review queue; a posting that comes back
 * is reopened (`new`); an open application on a closed job raises an `info` notice (never blocks).
 * Recorded Greenhouse fixture over a fake HttpClient; no network.
 */
import { randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createNoticeService, createNoticeStore } from '../../../src/main/app-notices';
import { createApplicationRepo } from '../../../src/main/applications';
import { createFieldCipher } from '../../../src/main/db/field-crypto';
import { createDiscoveryService, type DiscoveryService } from '../../../src/main/discovery';
import { createDiscoveryRepos, type DiscoveryRepos } from '../../../src/main/repos';
import type { HttpClient, HttpResponse, JobRecord, Settings } from '../../../src/shared/contracts';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { discoverySettings } from '../../helpers/discovery-fixtures';
import { fixtureJson } from '../../unit/sources/helpers';

type Posting = { id: number } & Record<string, unknown>;
const ALL = (fixtureJson('recorded/greenhouse-hootsuite.json') as { jobs: Posting[] }).jobs;

let t: TestDb;
let repos: DiscoveryRepos;
let settings: Settings;
let listed: Posting[];
let mode: 'ok' | '304' | '500';
let etag: number;
let closedCalls: number[][];
let clock: Date;

const http: HttpClient = {
  getJson: (url, o): Promise<HttpResponse<unknown>> => {
    if (!url.includes('/boards/hootsuite/')) return Promise.resolve({ status: 404, headers: {}, body: null });
    if (mode === '500') return Promise.resolve({ status: 500, headers: {}, body: null });
    if (mode === '304' && o?.headers?.['if-none-match'] === `"v${etag}"`) return Promise.resolve({ status: 304, headers: { etag: `"v${etag}"` }, body: null });
    etag++;
    return Promise.resolve({ status: 200, headers: { etag: `"v${etag}"` }, body: { jobs: listed, meta: { total: listed.length } } });
  },
  postJson: () => Promise.reject(new Error('no aggregators here')),
  getText: () => Promise.reject(new Error('no Job Bank here')),
  postForm: () => Promise.reject(new Error('no form posts here')),
};

function service(limits: Parameters<typeof createDiscoveryService>[0]['limits'] = {}): DiscoveryService {
  return createDiscoveryService({
    repos,
    settings: { get: () => settings },
    secrets: { getForUse: () => Promise.resolve(null) },
    http,
    scoreJobs: (jobs) => Promise.resolve(jobs.map((j) => ({ jobId: j.id, score: 90, matchedSkills: [], missingSkills: [], model: 'stub' }))),
    seed: [],
    now: () => clock,
    limits,
    onJobsClosed: (ids) => closedCalls.push([...ids]),
  });
}

async function run(svc: DiscoveryService, options: { signal?: AbortSignal } = {}) {
  clock = new Date(clock.getTime() + 12 * 3_600_000);
  const s = svc.start('manual', options);
  const summary = await s.done;
  return summary;
}

const stored = (): JobRecord[] => repos.jobs.list({ languages: ['en', 'fr', 'unknown'] }).items.map((i) => i.job);
const stateOf = (externalId: string) => stored().find((j) => j.externalId === externalId)?.reviewState;

beforeEach(async () => {
  t = await openTestDb('rozgar-closed-');
  repos = createDiscoveryRepos(t.db.orm);
  repos.companies.upsertBoards([{ name: 'Hootsuite', atsType: 'greenhouse', boardSlug: 'hootsuite', discoveredVia: 'seed' }]);
  settings = discoverySettings({
    sources: { greenhouse: { enabled: true }, lever: { enabled: false }, ashby: { enabled: false }, adzuna: { enabled: false }, jooble: { enabled: false }, jobbank: { enabled: false }, smartrecruiters: { enabled: false }, workable: { enabled: false }, recruitee: { enabled: false }, workday: { enabled: false } },
    searches: [],
    dailySoftCap: 50,
    minMatchScore: 0,
  });
  listed = [...ALL];
  mode = 'ok';
  etag = 0;
  closedCalls = [];
  clock = new Date('2026-11-17T08:00:00.000Z');
});
afterEach(() => t.cleanup());

describe('closed postings', () => {
  it('closes after 2 consecutive successful polls without the posting, leaves the queue, reopens when listed again', async () => {
    const svc = service();
    await run(svc);
    const jobs = stored();
    expect(jobs.length).toBeGreaterThanOrEqual(2);
    const gone = jobs[0]!;
    expect(gone.reviewState).toBe('queued');
    listed = ALL.filter((p) => String(p.id) !== gone.externalId);

    await run(svc);
    expect(stateOf(gone.externalId)).toBe('queued');
    expect(closedCalls).toEqual([]);

    await run(svc);
    expect(stateOf(gone.externalId)).toBe('closed');
    expect(closedCalls).toEqual([[gone.id]]);
    const queue = repos.jobs.list({ reviewStates: ['queued'], languages: ['en', 'fr', 'unknown'] }).items.map((i) => i.job.id);
    expect(queue).not.toContain(gone.id);
    expect(repos.jobs.list({ reviewStates: ['closed'], languages: ['en', 'fr', 'unknown'] }).items.map((i) => i.job.id)).toEqual([gone.id]);
    // The other postings are untouched.
    for (const j of jobs.slice(1)) expect(stateOf(j.externalId)).toBe('queued');

    // A third miss does not report it again.
    await run(svc);
    expect(closedCalls).toHaveLength(1);

    listed = [...ALL];
    await run(svc);
    expect(['new', 'queued']).toContain(stateOf(gone.externalId));
  });

  it('a 304 repeats the last listing: a posting missing from it counts a second miss; listed postings stay open', async () => {
    const svc = service();
    await run(svc);
    const [gone, kept] = stored();
    listed = ALL.filter((p) => String(p.id) !== gone!.externalId);
    await run(svc);
    mode = '304';
    await run(svc);
    expect(stateOf(gone!.externalId)).toBe('closed');
    expect(stateOf(kept!.externalId)).toBe('queued');
    // Repeated 304s never close a listed posting.
    await run(svc);
    await run(svc);
    expect(stateOf(kept!.externalId)).toBe('queued');
  });

  it('a failed poll, an interrupted miss streak and a truncated listing never count', async () => {
    const svc = service();
    await run(svc);
    const [gone] = stored();
    listed = ALL.filter((p) => String(p.id) !== gone!.externalId);
    await run(svc); // miss 1
    mode = '500';
    await run(svc); // failed poll: no count
    mode = 'ok';
    listed = [...ALL];
    await run(svc); // listed again: streak reset
    listed = ALL.filter((p) => String(p.id) !== gone!.externalId);
    await run(svc); // miss 1 again
    expect(stateOf(gone!.externalId)).toBe('queued');

    // A board at the posting cap is an incomplete listing: never used to close anything.
    const capped = service({ maxPostingsPerBoard: listed.length });
    await run(capped);
    await run(capped);
    expect(stateOf(gone!.externalId)).toBe('queued');
  });

  it('a cancelled run does not count', async () => {
    const svc = service();
    await run(svc);
    const [gone] = stored();
    listed = ALL.filter((p) => String(p.id) !== gone!.externalId);
    await run(svc);
    const ac = new AbortController();
    ac.abort();
    await run(svc, { signal: ac.signal });
    expect(stateOf(gone!.externalId)).toBe('queued');
  });

  it('applied and skipped jobs are never closed', async () => {
    const svc = service();
    await run(svc);
    const [a, b] = stored();
    t.db.sqlite.prepare("UPDATE job SET review_state = 'applied' WHERE id = ?").run(a!.id);
    repos.jobs.skip(b!.id);
    listed = ALL.filter((p) => String(p.id) !== a!.externalId && String(p.id) !== b!.externalId);
    await run(svc);
    await run(svc);
    await run(svc);
    expect(stateOf(a!.externalId)).toBe('applied');
    expect(stateOf(b!.externalId)).toBe('skipped');
    expect(closedCalls).toEqual([]);
  });

  it('an open application on a closed job raises one info notice (via onJobsClosed); none without an application', async () => {
    const appRepo = createApplicationRepo(t.db.orm, createFieldCipher(randomBytes(32)));
    const notices = createNoticeService({
      store: createNoticeStore({ orm: t.db.orm, userData: dirname(t.db.sqlite.name) }),
      openApplicationJobs: (ids) =>
        appRepo
          .list(['queued', 'prepared', 'filled'])
          .filter((i) => ids.includes(i.application.jobId))
          .map((i) => ({ jobId: i.application.jobId, title: i.jobTitle, company: i.companyName })),
    });
    const svc = createDiscoveryService({
      repos,
      settings: { get: () => settings },
      secrets: { getForUse: () => Promise.resolve(null) },
      http,
      scoreJobs: (jobs) => Promise.resolve(jobs.map((j) => ({ jobId: j.id, score: 90, matchedSkills: [], missingSkills: [], model: 'stub' }))),
      seed: [],
      now: () => clock,
      onJobsClosed: (ids) => notices.jobsClosed(ids),
    });
    await run(svc);
    const [withApp, without] = stored();
    appRepo.ensureForJob(withApp!.id, 'ats_form');
    listed = ALL.filter((p) => String(p.id) !== withApp!.externalId && String(p.id) !== without!.externalId);
    await run(svc);
    await run(svc);
    expect(stateOf(withApp!.externalId)).toBe('closed');
    expect(stateOf(without!.externalId)).toBe('closed');
    const list = notices.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: `job_closed:${withApp!.id}`, kind: 'info' });
    expect(list[0]!.message).toContain(withApp!.title);
    expect(list[0]!.message).toMatch(/no longer listed/);
  });
});
