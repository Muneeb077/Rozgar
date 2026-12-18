/**
 * M5-2 acceptance: a discovery run with a mock HttpClient over all seven board types (Greenhouse,
 * Lever, Ashby, SmartRecruiters, Workable, Recruitee, Workday) stores jobs; a second run stores no
 * duplicates and makes no detail request again. Per-company hosts are allowed only for the run;
 * a 404 archives the board; the saved filters skip details of postings that would be dropped;
 * postings that leave a listing are closed. Real encrypted SQLite, real adapters, no network.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DiscoveryRunSummarySchema, type HttpClient, type HttpResponse, type JobRecord, type Settings } from '../../../src/shared/contracts';
import { createDiscoveryService, type DiscoveryLimits, type DiscoveryService } from '../../../src/main/discovery';
import { createDiscoveryRepos, type DiscoveryRepos } from '../../../src/main/repos';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { discoverySettings } from '../../helpers/discovery-fixtures';
import { FakeHttpClient, respond, type FakeRequest, type Handler } from '../../unit/sources/helpers';
import { m52Fixture, srDetail, wdDetail, wdPosting } from '../../unit/m5-2/helpers';

/** A fake client that, like `RozgarHttpClient`, can derive a client with extra hosts (recorded). */
class RecordingHttp extends FakeHttpClient {
  readonly allowed: string[][] = [];
  withAllowedHosts(hosts: Iterable<string>): HttpClient {
    this.allowed.push([...hosts].sort());
    return this;
  }
}

const SR_LIST = m52Fixture<{ content: Array<{ id: string }> }>('smartrecruiters-list.json');

let t: TestDb;
let repos: DiscoveryRepos;
let http: RecordingHttp;
let settings: Settings;
let srIds: string[];
let override: ((req: FakeRequest) => HttpResponse<unknown> | undefined) | null;
let clock: Date;

const handler: Handler = (req: FakeRequest) => {
  const o = override?.(req);
  if (o) return o;
  const u = new URL(req.url);
  const path = u.pathname;
  switch (u.hostname) {
    case 'boards-api.greenhouse.io':
      return respond({
        jobs: [{ id: 501, title: 'Software Engineer', absolute_url: 'https://boards.greenhouse.io/ghco/jobs/501', location: { name: 'Toronto, ON' }, content: '&lt;p&gt;Write TypeScript.&lt;/p&gt;' }],
      });
    case 'api.lever.co':
      return respond([{ id: 'lv-501', text: 'Backend Developer', hostedUrl: 'https://jobs.lever.co/lvco/lv-501', categories: { location: 'Vancouver, BC' }, descriptionPlain: 'Go and Kafka.' }]);
    case 'api.ashbyhq.com':
      return respond({ jobs: [{ id: 'ab-501', title: 'Data Engineer', jobUrl: 'https://jobs.ashbyhq.com/abco/ab-501', location: 'Montreal, QC', descriptionPlain: 'SQL and dbt.' }] });
    case 'api.smartrecruiters.com': {
      if (path.endsWith('/postings')) return respond({ ...SR_LIST, content: SR_LIST.content.filter((p) => srIds.includes(p.id)), totalFound: srIds.length });
      const id = path.split('/').pop()!;
      return respond(id === '743999900000001' ? m52Fixture('smartrecruiters-detail.json') : srDetail(id));
    }
    case 'apply.workable.com':
      return respond(m52Fixture('workable-account.json'));
    case 'northwind.recruitee.com':
      return respond(m52Fixture('recruitee-offers.json'));
    case 'northwind.wd3.myworkdayjobs.com':
      if (req.method === 'postJson') {
        return respond({
          total: 3,
          jobPostings: [wdPosting(1), wdPosting(2, { locationsText: '2 Locations', externalPath: '/job/Multi/Analyst_R2' }), wdPosting(3, { locationsText: 'Toronto, ON', externalPath: '/job/Toronto-ON/QA-Engineer_R3' })],
        });
      }
      if (path.endsWith('Analyst_R2')) return respond(wdDetail({ title: 'Data Analyst', location: 'Toronto, ON' }));
      if (path.endsWith('QA-Engineer_R3')) return respond(wdDetail({ title: 'QA Engineer', location: 'Toronto, ON' }));
      return respond(wdDetail({ title: 'Software Developer 1' }));
    case 'gone.wd1.myworkdayjobs.com':
      return respond({ errorCode: 'NOT_FOUND' }, 404);
    default:
      throw new Error(`unexpected request in test: ${req.method} ${req.url}`);
  }
};

function service(limits: Partial<DiscoveryLimits> = {}): DiscoveryService {
  return createDiscoveryService({
    repos,
    settings: { get: () => settings },
    secrets: { getForUse: () => Promise.resolve(null) },
    http,
    scoreJobs: (jobs: readonly JobRecord[]) => Promise.resolve(jobs.map((j) => ({ jobId: j.id, score: 80, matchedSkills: [], missingSkills: [], model: 'stub' }))),
    seed: [],
    now: () => clock,
    limits: { apiBoardMinIntervalMs: 0, ...limits },
  });
}

async function run(s: DiscoveryService) {
  const r = s.start('manual');
  expect(r.started).toBe(true);
  return DiscoveryRunSummarySchema.parse(await r.done);
}

const allJobs = () => repos.jobs.list({ languages: ['en', 'fr', 'unknown'], limit: 500 }).items.map((i) => i.job);
const details = () => http.requests.filter((r) => /\/postings\/\d+$|\/wday\/cxs\/.*\/job\//.test(r.url));

beforeEach(async () => {
  t = await openTestDb('rozgar-m5-2-');
  repos = createDiscoveryRepos(t.db.orm);
  http = new RecordingHttp(handler);
  override = null;
  clock = new Date('2026-12-08T15:00:00.000Z');
  srIds = SR_LIST.content.map((p) => p.id);
  settings = discoverySettings({
    sources: {
      greenhouse: { enabled: true },
      lever: { enabled: true },
      ashby: { enabled: true },
      smartrecruiters: { enabled: true },
      workable: { enabled: true },
      recruitee: { enabled: true },
      workday: { enabled: true },
      adzuna: { enabled: false },
      jooble: { enabled: false },
      jobbank: { enabled: false },
    },
  });
  const boards = [
    { name: 'GH Co', atsType: 'greenhouse', boardSlug: 'ghco', boardRef: null },
    { name: 'Lever Co', atsType: 'lever', boardSlug: 'lvco', boardRef: null },
    { name: 'Ashby Co', atsType: 'ashby', boardSlug: 'abco', boardRef: null },
    { name: 'Northwind SR', atsType: 'smartrecruiters', boardSlug: 'northwindco1', boardRef: 'NorthwindCo1' },
    { name: 'Northwind Workable', atsType: 'workable', boardSlug: 'northwind', boardRef: null },
    { name: 'Northwind Recruitee', atsType: 'recruitee', boardSlug: 'northwind', boardRef: null },
    { name: 'Northwind Workday', atsType: 'workday', boardSlug: 'northwind.wd3.northwindcareers', boardRef: 'NorthwindCareers' },
  ] as const;
  for (const b of boards) repos.companies.upsertBoard({ ...b, discoveredVia: 'import' });
});
afterEach(() => t.cleanup());

describe('discovery over all seven board types', () => {
  it('stores jobs from every type; a second run adds no duplicates and makes no detail request', async () => {
    const s = service();
    const first = await run(s);
    expect(first.state).toBe('succeeded');
    expect(first.errors).toEqual([]);
    const per = Object.fromEntries(first.perSource.map((p) => [p.source, p]));
    for (const src of ['greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workable', 'recruitee', 'workday'] as const) {
      expect(per[src]?.fetched, src).toBeGreaterThan(0);
      expect(per[src]?.new, src).toBeGreaterThan(0);
    }
    const jobs = allJobs();
    const bySource = (src: string) => jobs.filter((j) => j.source === src);
    expect(bySource('smartrecruiters').map((j) => j.externalId).sort()).toEqual(['743999900000001', '743999900000004']); // French (lang fr) filtered by default, US dropped
    expect(bySource('workable')).toHaveLength(2);
    expect(bySource('recruitee')).toHaveLength(1); // the French offer is filtered by the default languages
    expect(bySource('workday').map((j) => j.title).sort()).toEqual(['Data Analyst', 'QA Engineer', 'Software Developer 1']);
    for (const j of jobs) expect(j.atsType).toBe(j.source);
    expect(bySource('workday')[0]?.companyName).toBe('Northwind Workday');

    // Per-company hosts were allowed for the run only, built from the slugs.
    expect(http.allowed).toEqual([['northwind.recruitee.com'], ['northwind.wd3.myworkdayjobs.com']]);

    const firstDetails = details().length;
    // SR: Toronto + remote Canada (the US and the French posting are dropped from list data);
    // Workday: all 3 postings.
    expect(firstDetails).toBe(2 + 3);
    const count = repos.jobs.count();

    const second = await run(s);
    expect(second.state).toBe('succeeded');
    expect(second.jobsNew).toBe(0);
    expect(repos.jobs.count()).toBe(count);
    expect(details().length).toBe(firstDetails);
    // The listings themselves are polled again.
    expect(http.requests.filter((r) => r.url.includes('/postings?')).length).toBe(2);

    // A fresh service (app restart) still skips the stored postings.
    const third = await run(service());
    expect(third.jobsNew).toBe(0);
    expect(details().length).toBe(firstDetails);
  });

  it('a posting dropped after its detail is not fetched again by the same process', async () => {
    override = (req) =>
      req.url.endsWith('/postings/743999900000004') ? respond({ ...srDetail('743999900000004'), location: { city: 'Austin', region: 'TX', country: 'us', remote: false } }) : undefined;
    const s = service();
    await run(s);
    expect(allJobs().filter((j) => j.source === 'smartrecruiters').map((j) => j.externalId)).toEqual(['743999900000001']);
    const n = details().length;
    await run(s);
    expect(details().length).toBe(n);
    // After a restart it is checked once more (the memory is per process).
    await run(service());
    expect(details().length).toBe(n + 1);
  });

  it('a stored description is never overwritten by list-only data', async () => {
    const s = service();
    await run(s);
    const before = allJobs().find((j) => j.externalId === '743999900000001')!;
    expect(before.description).toContain('Build TypeScript services.');
    await run(s);
    expect(allJobs().find((j) => j.externalId === '743999900000001')?.description).toBe(before.description);
  });

  it('closes postings that leave an M5 listing (complete listings only)', async () => {
    const s = service({ closeAfterMissedPolls: 1 });
    await run(s);
    const stored = () => repos.jobs.list({ languages: ['en', 'fr', 'unknown'], reviewStates: ['closed'], limit: 50 }).items.map((i) => i.job.externalId);
    srIds = srIds.filter((id) => id !== '743999900000004');
    await run(s);
    expect(stored()).toEqual(['743999900000004']);
  });

  it('archives a board that answers 404', async () => {
    const gone = repos.companies.upsertBoard({ name: 'Gone', atsType: 'workday', boardSlug: 'gone.wd1.careers', boardRef: 'Careers', discoveredVia: 'import' }).id;
    const summary = await run(service());
    expect(summary.errors.some((e) => e.component === 'workday' && e.message.startsWith('gone.wd1.careers'))).toBe(true);
    expect(repos.companies.get(gone)?.archivedAt).not.toBeNull();
    expect(repos.companies.listActiveBoards('workday').map((b) => b.slug)).toEqual(['northwind.wd3.northwindcareers']);
  });

  it('the saved filters skip details of postings that would be dropped; "2 Locations" is still fetched', async () => {
    settings = { ...settings, discovery: { ...settings.discovery, filters: { ...settings.discovery.filters, provinces: ['ON'] } } };
    await run(service());
    const wd = details().filter((r) => r.url.includes('myworkdayjobs')).map((r) => r.url.split('/').pop());
    // Calgary (AB) is skipped from list data; `2 Locations` and Toronto are fetched.
    expect(wd).toEqual(['Analyst_R2', 'QA-Engineer_R3']);
    const sr = details().filter((r) => r.url.includes('smartrecruiters')).map((r) => r.url.split('/').pop());
    expect(sr).toEqual(['743999900000001', '743999900000004']); // Toronto + remote Canada; Montréal skipped
  });

  it('a 429 on a Workday host does not pause the Workday source; on SmartRecruiters it does', async () => {
    override = (req) => (req.url.includes('myworkdayjobs') || req.url.includes('smartrecruiters') ? respond({}, 429, { 'retry-after': '600' }) : undefined);
    await run(service());
    expect(repos.quota.get('workday', clock).pausedUntil).toBeNull();
    expect(repos.quota.get('smartrecruiters', clock).pausedUntil).toBe(new Date(clock.getTime() + 600_000).toISOString());
  });
});
