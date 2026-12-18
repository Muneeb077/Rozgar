/**
 * Tester A (M5, round 1): discovery over imported boards with a mock HttpClient (no network).
 * - Disabled, page-mode and archived companies of every type are never requested.
 * - A 404 archives a board of each new type (SmartRecruiters, Workable, Recruitee, Workday).
 * - Archived boards stay archived; the user's off switch is never changed by a run.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DiscoveryRunSummarySchema, POLLED_ATS_TYPES, type HttpClient, type JobRecord, type PolledAtsType, type Settings } from '../../../src/shared/contracts';
import { createDiscoveryService } from '../../../src/main/discovery';
import { createDiscoveryRepos, type DiscoveryRepos } from '../../../src/main/repos';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { discoverySettings } from '../../helpers/discovery-fixtures';
import { FakeHttpClient, respond, type FakeRequest } from '../../unit/sources/helpers';

class RecordingHttp extends FakeHttpClient {
  readonly allowed: string[][] = [];
  withAllowedHosts(hosts: Iterable<string>): HttpClient {
    this.allowed.push([...hosts].sort());
    return this;
  }
}

let t: TestDb;
let repos: DiscoveryRepos;
let http: RecordingHttp;
let settings: Settings;

beforeEach(async () => {
  t = await openTestDb('rozgar-m5-tA-disc-');
  repos = createDiscoveryRepos(t.db.orm);
  // Every board answers 404 (gone), so the run also proves the archive path; empty boards elsewhere.
  http = new RecordingHttp((req: FakeRequest) => (req.url.toLowerCase().includes('gone') ? respond({ error: 'not found' }, 404) : respond({ jobs: [], content: [], totalFound: 0, offers: [], total: 0, jobPostings: [] })));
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
});
afterEach(() => t.cleanup());

const service = () =>
  createDiscoveryService({
    repos,
    settings: { get: () => settings },
    secrets: { getForUse: () => Promise.resolve(null) },
    http,
    scoreJobs: (jobs: readonly JobRecord[]) => Promise.resolve(jobs.map((j) => ({ jobId: j.id, score: 80, matchedSkills: [], missingSkills: [], model: 'stub' }))),
    seed: [],
    now: () => new Date('2026-12-08T15:00:00.000Z'),
    limits: { apiBoardMinIntervalMs: 0 },
  });

async function run() {
  const r = service().start('manual');
  expect(r.started).toBe(true);
  return DiscoveryRunSummarySchema.parse(await r.done);
}

const SLUG: Record<PolledAtsType, (tag: string) => { slug: string; ref: string | null }> = {
  greenhouse: (tag) => ({ slug: `${tag}gh`, ref: null }),
  lever: (tag) => ({ slug: `${tag}lv`, ref: null }),
  ashby: (tag) => ({ slug: `${tag}ab`, ref: null }),
  smartrecruiters: (tag) => ({ slug: `${tag}sr`, ref: `${tag[0]!.toUpperCase()}${tag.slice(1)}SR` }),
  workable: (tag) => ({ slug: `${tag}wk`, ref: null }),
  recruitee: (tag) => ({ slug: `${tag}rc`, ref: null }),
  workday: (tag) => ({ slug: `${tag}wd.wd1.careers`, ref: 'Careers' }),
};

function addBoard(ats: PolledAtsType, tag: string, opts: { enabled?: boolean; watchMode?: 'board' | 'page'; archived?: boolean } = {}): number {
  const { slug, ref } = SLUG[ats](tag);
  const id = repos.companies.insertWatched({
    name: `${tag} ${ats}`,
    atsType: ats,
    boardSlug: slug,
    boardRef: ref,
    watchMode: opts.watchMode ?? 'board',
    enabled: opts.enabled ?? true,
    discoveredVia: 'import',
    careersUrl: `https://${tag}-${ats}.example.com/careers`,
  });
  if (id === null) throw new Error(`not inserted: ${tag} ${ats}`);
  if (opts.archived) repos.companies.archive([id], '2026-11-01T00:00:00.000Z');
  return id;
}

describe('discovery over imported boards', () => {
  it('never requests a disabled, page-mode or archived company of any type', async () => {
    for (const ats of POLLED_ATS_TYPES) {
      addBoard(ats, 'live');
      addBoard(ats, 'offx', { enabled: false });
      addBoard(ats, 'pagex', { watchMode: 'page' });
      addBoard(ats, 'archx', { archived: true });
    }
    const summary = await run();
    expect(summary.state).toBe('succeeded');
    const urls = http.requests.map((r) => r.url);
    for (const tag of ['offx', 'pagex', 'archx']) expect(urls.filter((u) => u.toLowerCase().includes(tag))).toEqual([]);
    // Every live board of the seven types was asked once.
    for (const ats of POLLED_ATS_TYPES) {
      const { slug, ref } = SLUG[ats]('live');
      const key = ats === 'workday' ? 'livewd' : (ref ?? slug);
      expect(urls.some((u) => u.includes(key)), ats).toBe(true);
    }
    // Per-company hosts only for live boards.
    expect(http.allowed.flat().filter((h) => /offx|pagex|archx/.test(h))).toEqual([]);
    // The careers pages of board companies are never fetched by discovery.
    expect(urls.filter((u) => u.includes('.example.com/careers'))).toEqual([]);
  });

  it('a 404 archives a board of each new type and keeps its off switch untouched', async () => {
    const ids = (['smartrecruiters', 'workable', 'recruitee', 'workday'] as const).map((ats) => [ats, addBoard(ats, 'gone')] as const);
    await run();
    for (const [ats, id] of ids) {
      const c = repos.companies.get(id)!;
      expect(c.archivedAt, ats).not.toBeNull();
      expect(c.enabled, ats).toBe(true);
    }
    const n = http.requests.length;
    await run();
    expect(http.requests.length).toBe(n);
  });
});
