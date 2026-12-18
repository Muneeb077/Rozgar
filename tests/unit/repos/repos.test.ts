import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JobListResultSchema, JobRecordSchema } from '../../../src/shared/contracts';
import { createDiscoveryRepos, type DiscoveryRepos } from '../../../src/main/repos';
import { application } from '../../../src/main/db/schema';
import { makeJob, openTestDb, type TestDb } from '../../helpers/discovery-db';

let t: TestDb;
let r: DiscoveryRepos;
const NOW = '2026-11-12T10:00:00.000Z';

beforeEach(async () => {
  t = await openTestDb();
  r = createDiscoveryRepos(t.db.orm);
});
afterEach(() => t.cleanup());

describe('company repo', () => {
  it('upserts boards idempotently on (ats, slug), normalizing the slug', () => {
    const a = r.companies.upsertBoard({ name: 'Acme', atsType: 'greenhouse', boardSlug: 'Acme', discoveredVia: 'seed' });
    const b = r.companies.upsertBoard({ name: 'Acme Inc', atsType: 'greenhouse', boardSlug: 'acme', discoveredVia: 'adzuna' });
    expect(a.created).toBe(true);
    expect(b).toEqual({ id: a.id, created: false, restored: false });
    // Same slug on another ATS is another board.
    expect(r.companies.upsertBoard({ name: 'Acme', atsType: 'lever', boardSlug: 'acme', discoveredVia: 'seed' }).created).toBe(true);
    expect(r.companies.count()).toMatchObject({ total: 2, boards: 2 });
  });

  it('dedupes slug-less employers on companyNameKey', () => {
    const a = r.companies.upsertEmployer({ name: 'Acme, Inc.', discoveredVia: 'jobbank' });
    const b = r.companies.upsertEmployer({ name: 'ACME inc', discoveredVia: 'adzuna' });
    expect(a?.created).toBe(true);
    expect(b?.id).toBe(a?.id);
    expect(r.companies.upsertEmployer({ name: '  ...  ', discoveredVia: 'jobbank' })).toBeNull();
    expect(r.companies.upsertEmployers([{ name: 'Beta', discoveredVia: 'jobbank' }, { name: 'beta', discoveredVia: 'jobbank' }])).toBe(1);
  });

  it('archives boards, hides them from polling, and restores only when asked', () => {
    const a = r.companies.upsertBoard({ name: 'Gone', atsType: 'lever', boardSlug: 'gone', discoveredVia: 'seed' });
    r.companies.upsertBoard({ name: 'Live', atsType: 'lever', boardSlug: 'live', discoveredVia: 'seed' });
    r.companies.archive([a.id], NOW);
    expect(r.companies.listActiveBoards('lever').map((b) => b.slug)).toEqual(['live']);
    expect(r.companies.upsertBoard({ name: 'Gone', atsType: 'lever', boardSlug: 'gone', discoveredVia: 'seed' }).restored).toBe(false);
    expect(r.companies.upsertBoard({ name: 'Gone', atsType: 'lever', boardSlug: 'gone', discoveredVia: 'adzuna' }, { restoreArchived: true }).restored).toBe(true);
    expect(r.companies.listActiveBoards('lever')).toHaveLength(2);
  });

  it('lists never-polled boards first, then oldest polled', () => {
    const a = r.companies.upsertBoard({ name: 'A', atsType: 'ashby', boardSlug: 'a', discoveredVia: 'seed' });
    const b = r.companies.upsertBoard({ name: 'B', atsType: 'ashby', boardSlug: 'b', discoveredVia: 'seed' });
    r.companies.upsertBoard({ name: 'C', atsType: 'ashby', boardSlug: 'c', discoveredVia: 'seed' });
    r.companies.markPolled([a.id], '2026-11-12T09:00:00.000Z');
    r.companies.markPolled([b.id], '2026-11-12T08:00:00.000Z');
    expect(r.companies.listActiveBoards('ashby').map((x) => x.slug)).toEqual(['c', 'b', 'a']);
  });
});

describe('job repo', () => {
  function seedCompany() {
    return r.companies.upsertBoard({ name: 'Acme', atsType: 'greenhouse', boardSlug: 'acme', discoveredVia: 'seed' }).id;
  }

  it('inserts, refreshes by (source, externalId), and drops stored cross-source duplicates', () => {
    const companyId = seedCompany();
    const first = r.jobs.upsertMany([{ job: makeJob(), companyId }, { job: makeJob({ externalId: 'j2' }), companyId }], NOW);
    expect(first.inserted).toHaveLength(2);
    const again = r.jobs.upsertMany([{ job: makeJob({ description: 'Updated' }), companyId }], NOW);
    expect(again).toMatchObject({ inserted: [], updated: 1 });
    // The same posting from an aggregator (same company/title/location) is a duplicate of the stored row.
    const agg = makeJob({ source: 'adzuna', externalId: 'az-1', title: 'Software Developer j1', url: 'https://www.adzuna.ca/land/ad/1', atsType: 'other', boardSlug: null, companyName: 'Acme Inc.' });
    const emp = r.companies.upsertEmployer({ name: 'Acme Inc.', discoveredVia: 'adzuna' })!;
    expect(r.jobs.upsertMany([{ job: agg, companyId: emp.id }], NOW)).toMatchObject({ inserted: [], duplicatesOfStored: 1 });
    expect(r.jobs.count()).toBe(2);
    const rec = r.jobs.get(first.inserted[0]!.id)!;
    expect(JobRecordSchema.parse(rec).description).toBe('Updated');
    expect(rec.companyName).toBe('Acme');
  });

  it('keeps review state on refresh; skip never un-applies', () => {
    const companyId = seedCompany();
    const { inserted } = r.jobs.upsertMany([{ job: makeJob() }, { job: makeJob({ externalId: 'j2' }) }].map((x) => ({ ...x, companyId })), NOW);
    const [a, b] = inserted.map((x) => x.id) as [number, number];
    expect(r.jobs.skip(a)).toBe(true);
    r.jobs.upsertMany([{ job: makeJob(), companyId }], NOW);
    expect(r.jobs.get(a)?.reviewState).toBe('skipped');
    t.db.sqlite.prepare(`UPDATE job SET review_state = 'applied' WHERE id = ?`).run(b);
    expect(r.jobs.skip(b)).toBe(true);
    expect(r.jobs.get(b)?.reviewState).toBe('applied');
    expect(r.jobs.skip(999)).toBe(false);
  });

  it('list: contract filter semantics, best score first, paging, total', () => {
    const companyId = seedCompany();
    const jobs = [
      makeJob({ externalId: 'a', title: 'Backend Developer', city: 'Toronto', province: 'ON' }),
      makeJob({ externalId: 'b', title: 'Sales Rep', roleFamily: 'sales', city: 'Vancouver', province: 'BC', location: 'Vancouver, BC' }),
      makeJob({ externalId: 'c', title: 'Remote Engineer', city: null, province: null, remote: 'remote_ca', location: 'Remote - Canada' }),
      makeJob({ externalId: 'd', title: 'Développeur', lang: 'fr', city: 'Montréal', province: 'QC', location: 'Montréal, QC' }),
    ];
    const ids = r.jobs.upsertMany(jobs.map((job) => ({ job, companyId })), NOW).inserted.map((x) => x.id);
    r.jobs.upsertMatches([
      { jobId: ids[0]!, score: 70, matchedSkills: ['ts'], missingSkills: [], model: 'stub' },
      { jobId: ids[2]!, score: 90, matchedSkills: [], missingSkills: ['go'], model: 'stub' },
    ], NOW);
    const all = r.jobs.list({});
    expect(JobListResultSchema.parse(all).total).toBe(2); // French and non-tech hidden
    expect(all.items.map((i) => i.job.externalId)).toEqual(['c', 'a']);
    expect(all.items[0]?.match?.score).toBe(90);
    expect(r.jobs.list({ provinces: ['ON'] }).items.map((i) => i.job.externalId)).toEqual(['c', 'a']);
    expect(r.jobs.list({ cities: ['toronto'] }).items.map((i) => i.job.externalId)).toEqual(['c', 'a']);
    expect(r.jobs.list({ minScore: 80 }).total).toBe(1);
    expect(r.jobs.list({ text: 'acme', limit: 1, offset: 1 })).toMatchObject({ total: 2, items: [{ job: { externalId: 'a' } }] });
    expect(r.jobs.list({ languages: ['fr'], text: 'developpeur' }).total).toBe(1);
    // Tech only: a stored non-tech posting is hidden, unless it was applied to.
    expect(r.jobs.list({ roleFamilies: ['sales'] }).total).toBe(0);
    t.db.sqlite.prepare(`UPDATE job SET review_state = 'applied' WHERE id = ?`).run(ids[1]!);
    expect(r.jobs.list({ roleFamilies: ['sales'] }).total).toBe(1);
    r.jobs.skip(ids[0]!);
    expect(r.jobs.list({ reviewStates: ['new'] }).total).toBe(1);
  });

  it('remove: clears skipped jobs from every view; refresh and board polls never bring them back', () => {
    const companyId = seedCompany();
    const ids = r.jobs.upsertMany(['a', 'b', 'c', 'd'].map((externalId) => ({ job: makeJob({ externalId }), companyId })), NOW).inserted.map((x) => x.id);
    const [a, b, c, d] = ids as [number, number, number, number];
    r.jobs.skip(a);
    r.jobs.skip(b);
    r.jobs.skip(c);
    // Only skipped jobs are removed; a new job is left alone.
    expect(r.jobs.remove(d)).toBe(true);
    expect(r.jobs.get(d)?.reviewState).toBe('new');
    expect(r.jobs.remove(a)).toBe(true);
    expect(r.jobs.get(a)?.reviewState).toBe('removed');
    expect(r.jobs.remove(999)).toBe(false);
    expect(r.jobs.list({ reviewStates: ['skipped'] }).total).toBe(2);
    expect(r.jobs.removeSkipped()).toBe(2);
    expect(r.jobs.removeSkipped()).toBe(0);
    expect(r.jobs.list({ reviewStates: ['skipped'] }).total).toBe(0);
    // Hidden from the unfiltered list too; only listed when asked for by state.
    expect(r.jobs.list({}).items.map((i) => i.job.id)).toEqual([d]);
    expect(r.jobs.list({ reviewStates: ['removed'] }).total).toBe(3);
    // Rediscovery refreshes the row but keeps it removed; a board listing does not reopen it.
    r.jobs.upsertMany([{ job: makeJob({ externalId: 'a' }), companyId }], NOW);
    r.jobs.recordBoardListing('greenhouse', 'acme', new Set(['a', 'b', 'c', 'd']), 2);
    expect(r.jobs.get(a)?.reviewState).toBe('removed');
    expect(r.jobs.list({}).total).toBe(1);
  });

  it('hides postings of archived companies', () => {
    const companyId = seedCompany();
    r.jobs.upsertMany([{ job: makeJob(), companyId }], NOW);
    r.companies.archive([companyId], NOW);
    expect(r.jobs.list({}).total).toBe(0);
    expect(r.jobs.queueCandidates('2026-01-01T00:00:00.000Z', 10)).toHaveLength(0);
  });

  it('enqueue moves only new jobs and counts toward the daily cap', () => {
    const companyId = seedCompany();
    const ids = r.jobs.upsertMany([makeJob({ externalId: 'x' }), makeJob({ externalId: 'y' })].map((job) => ({ job, companyId })), NOW).inserted.map((x) => x.id);
    r.jobs.skip(ids[1]!);
    expect(r.jobs.enqueue(ids, NOW)).toBe(1);
    expect(r.jobs.queuedSince('2026-11-12T00:00:00.000Z')).toBe(1);
    expect(r.jobs.queuedSince('2026-11-13T00:00:00.000Z')).toBe(0);
    expect(r.jobs.queueCandidates('2026-11-01T00:00:00.000Z', 10)).toHaveLength(0);
  });
});

describe('runs repo (lock)', () => {
  it('allows one running run; recovers an expired lease', () => {
    const lease = '2026-11-12T10:30:00.000Z';
    expect(r.runs.tryAcquire({ id: 'r1', trigger: 'manual', startedAt: NOW, leaseExpiresAt: lease }).acquired).toBe(true);
    expect(r.runs.tryAcquire({ id: 'r2', trigger: 'schedule', startedAt: NOW, leaseExpiresAt: lease })).toEqual({ acquired: false, runningId: 'r1' });
    // After the lease expires (crash), the next acquire recovers it.
    expect(r.runs.tryAcquire({ id: 'r3', trigger: 'catch_up', startedAt: '2026-11-12T11:00:00.000Z', leaseExpiresAt: '2026-11-12T11:30:00.000Z' }).acquired).toBe(true);
    const h = r.runs.history(10);
    expect(h.map((x) => [x.runId, x.state])).toEqual([['r3', 'running'], ['r1', 'failed']]);
    expect(r.runs.renewLease('r1', lease)).toBe(false);
    r.runs.finish('r3', { state: 'succeeded', finishedAt: '2026-11-12T11:05:00.000Z', jobsFound: 3, jobsNew: 2, perSource: [{ source: 'lever', fetched: 3, new: 2, errors: 0, quotaRemaining: null }], errors: [] });
    expect(r.runs.running()).toBeNull();
    expect(r.runs.latest()).toMatchObject({ runId: 'r3', state: 'succeeded', jobsNew: 2 });
    expect(r.runs.lastStartedAt()).toBe('2026-11-12T11:00:00.000Z');
  });
});

describe('validators, quota, probes', () => {
  it('stores and clears validators per board', () => {
    const id = r.companies.upsertBoard({ name: 'A', atsType: 'greenhouse', boardSlug: 'a', discoveredVia: 'seed' }).id;
    r.validators.setMany([{ companyId: id, validators: { etag: '"v1"' } }], NOW);
    expect(r.validators.getMany([id]).get(id)).toEqual({ etag: '"v1"' });
    r.validators.setMany([{ companyId: id, validators: { etag: '"v2"', lastModified: 'Wed, 11 Nov 2026 10:00:00 GMT' } }], NOW);
    expect(r.validators.getMany([id]).get(id)).toEqual({ etag: '"v2"', lastModified: 'Wed, 11 Nov 2026 10:00:00 GMT' });
    r.validators.setMany([{ companyId: id, validators: null }], NOW);
    expect(r.validators.getMany([id]).size).toBe(0);
  });

  it('daily quota counter resets on a new UTC day; pauses never shorten', () => {
    const d1 = new Date('2026-11-12T10:00:00Z');
    r.quota.record('adzuna', d1, { requests: 5, quotaRemaining: 120 });
    r.quota.record('adzuna', d1, { requests: 3 });
    expect(r.quota.get('adzuna', d1)).toMatchObject({ requestsUsed: 8, quotaRemaining: 120 });
    r.quota.pause('adzuna', '2026-11-13T00:00:00.000Z', d1);
    r.quota.pause('adzuna', '2026-11-12T11:00:00.000Z', d1);
    expect(r.quota.get('adzuna', d1).pausedUntil).toBe('2026-11-13T00:00:00.000Z');
    expect(r.quota.get('adzuna', new Date('2026-11-13T01:00:00Z'))).toMatchObject({ requestsUsed: 0, quotaRemaining: null });
  });

  it('probe cache answers which names were probed recently', () => {
    r.probes.record([{ nameKey: 'acme', found: false, atsType: null, boardSlug: null }], NOW);
    expect([...r.probes.probedSince(['acme', 'beta'], '2026-11-01T00:00:00.000Z')]).toEqual(['acme']);
    expect(r.probes.probedSince(['acme'], '2026-11-13T00:00:00.000Z').size).toBe(0);
  });
});

describe('applied history', () => {
  it('lists applications that reached Applied', () => {
    const companyId = r.companies.upsertBoard({ name: 'Acme', atsType: 'greenhouse', boardSlug: 'acme', discoveredVia: 'seed' }).id;
    const [a, b] = r.jobs.upsertMany([makeJob({ externalId: 'a' }), makeJob({ externalId: 'b' })].map((job) => ({ job, companyId })), NOW).inserted;
    t.db.orm.insert(application).values([
      { jobId: a!.id, channel: 'ats_form', status: 'Applied', appliedAt: NOW },
      { jobId: b!.id, channel: 'ats_form', status: 'prepared' },
    ]).run();
    expect(r.applied.list()).toEqual([{ companyName: 'Acme', title: 'Software Developer a', url: 'https://boards.greenhouse.io/acme/jobs/a', appliedAt: NOW }]);
  });
});
