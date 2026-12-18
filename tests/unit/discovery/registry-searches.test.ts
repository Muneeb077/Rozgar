import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BoardSlugSchema, SettingsSchema, type SavedSearch } from '../../../src/shared/contracts';
import {
  SEED_COMPANIES,
  adzunaSearches,
  expandSearches,
  createGrowthBudget,
  importJobBankEmployers,
  joobleSearches,
  probeJobBankEmployers,
  seedRegistry,
  slugGuesses,
} from '../../../src/main/discovery';
import { createDiscoveryRepos, type DiscoveryRepos } from '../../../src/main/repos';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { FakeHttpClient, makeCtx, respond } from '../sources/helpers';

let t: TestDb;
let repos: DiscoveryRepos;
beforeEach(async () => {
  t = await openTestDb();
  repos = createDiscoveryRepos(t.db.orm);
});
afterEach(() => t.cleanup());

describe('seed list', () => {
  it('is the verified list from NOTES-job-sources, with no known-404 slug', () => {
    expect(SEED_COMPANIES.length).toBe(11);
    const known404 = ['lightspeedhq', 'clio', 'wattpad', 'coveo', 'benevity', 'koho', 'neofinancial', 'faire', 'ritual', 'hopper', 'jobber'];
    for (const c of SEED_COMPANIES) {
      expect(BoardSlugSchema.parse(c.slug)).toBe(c.slug);
      expect(known404).not.toContain(c.slug);
    }
    // Wealthsimple 404s on Greenhouse; it is seeded on Ashby only.
    expect(SEED_COMPANIES.filter((c) => c.slug === 'wealthsimple').map((c) => c.atsType)).toEqual(['ashby']);
  });

  it('seeding is idempotent and never un-archives', () => {
    expect(seedRegistry(repos.companies)).toBe(11);
    const ada = repos.companies.findBoard('greenhouse', 'ada18')!;
    repos.companies.archive([ada.id], '2026-11-12T00:00:00.000Z');
    expect(seedRegistry(repos.companies)).toBe(0);
    expect(repos.companies.findBoard('greenhouse', 'ada18')?.archivedAt).not.toBeNull();
  });
});

describe('Job Bank employers', () => {
  it('imports untrusted candidates: boards from links, employers deduped and capped', () => {
    const r = importJobBankEmployers(
      repos.companies,
      [
        { name: 'Litware Labs', atsType: 'lever', boardSlug: 'litware' },
        { name: 'Northwind Analytics', atsType: 'other', boardSlug: null },
        { name: 'NORTHWIND ANALYTICS', atsType: 'other', boardSlug: null },
        { name: '', atsType: 'other', boardSlug: null },
        { name: 'Bad Slug', atsType: 'greenhouse', boardSlug: 'Not A Slug!' },
        { name: 'Overflow', atsType: 'other', boardSlug: null },
      ],
      2,
    );
    expect(r).toEqual({ boards: 1, employers: 1 });
    expect(repos.companies.listEmployers('jobbank').map((e) => e.name)).toEqual(['Northwind Analytics']);
  });

  it('slug guesses strip legal forms and accents, skip tiny names', () => {
    expect(slugGuesses('Acme Software Inc.')).toEqual(['acmesoftware', 'acme-software']);
    expect(slugGuesses('Fabrikam Québec Ltée')).toEqual(['fabrikamquebec', 'fabrikam-quebec']);
    expect(slugGuesses('Geotab')).toEqual(['geotab']);
    expect(slugGuesses('AB')).toEqual([]);
    expect(slugGuesses('株式会社')).toEqual([]);
  });

  it('probes a bounded number of employers, caches negatives, stops on 429', async () => {
    repos.companies.upsertEmployers(['Alpha Corp', 'Beta Labs', 'Gamma Works', 'Delta Co'].map((name) => ({ name, discoveredVia: 'jobbank' as const })));
    let limited = false;
    const http = new FakeHttpClient((req) => {
      if (req.url.includes('/postings/betalabs')) return respond([{ id: 'p1', text: 'Engineer', hostedUrl: 'https://jobs.lever.co/betalabs/p1', categories: { location: 'Toronto' } }]);
      if (limited && req.url.includes('gamma')) return respond(null, 429, { 'retry-after': '30' });
      return respond({}, 404);
    });
    const ctx = makeCtx(http);
    const first = await probeJobBankEmployers(repos, ctx, { maxProbesPerRun: 2, probeTtlDays: 90 });
    expect(first).toMatchObject({ probed: 2, found: 1, rateLimited: false });
    expect(repos.companies.findBoard('lever', 'betalabs')).toMatchObject({ name: 'Beta Labs', discoveredVia: 'jobbank' });
    // Alpha Corp -> one guess (`alpha`, legal form dropped) x 3 boards; Beta found on its first guess,
    // second board (Greenhouse miss, Lever hit).
    expect(first.requests).toBe(3 + 2);

    limited = true;
    http.requests.length = 0;
    const second = await probeJobBankEmployers(repos, ctx, { maxProbesPerRun: 10, probeTtlDays: 90 });
    // Alpha (negative, cached) and Beta (has a board now) are not probed again; Gamma hits a 429.
    expect(http.requests.some((r) => /alpha|beta/.test(r.url))).toBe(false);
    expect(second).toMatchObject({ rateLimited: true, retryAfterSeconds: 30, probed: 0 });
    expect(second.errors[0]).toMatchObject({ source: 'jobbank', kind: 'rate_limited' });
    // A transient failure is not cached as a negative result.
    expect(repos.probes.probedSince(['gamma works'], '2026-01-01T00:00:00.000Z').size).toBe(0);
  });

  it('B2-R07: probe finds count against the run growth budget; probing stops when it is used up', async () => {
    repos.companies.upsertEmployers(['Alpha Corp', 'Beta Labs', 'Gamma Works', 'Delta Co'].map((name) => ({ name, discoveredVia: 'jobbank' as const })));
    const http = new FakeHttpClient((req) =>
      req.url.includes('boards-api.greenhouse.io')
        ? respond({ jobs: [{ id: 1, title: 'Engineer', absolute_url: 'https://job-boards.greenhouse.io/x/jobs/1', location: { name: 'Toronto, ON' }, updated_at: '2026-11-01T00:00:00Z' }], meta: { total: 1 } })
        : respond({}, 404),
    );
    const budget = createGrowthBudget(2);
    const before = repos.companies.count().boards;
    const r = await probeJobBankEmployers(repos, makeCtx(http), { maxProbesPerRun: 10, probeTtlDays: 90, budget, backlog: repos.backlog });
    expect(r).toMatchObject({ probed: 2, found: 2 });
    expect(budget.remaining).toBe(0);
    expect(repos.companies.count().boards - before).toBe(2);
    // The other two employers were not probed (not cached either): they are due next run.
    expect(repos.probes.probedSince(['gamma works', 'delta'], '2026-01-01T00:00:00.000Z').size).toBe(0);
  });
});

describe('saved searches', () => {
  const searches: SavedSearch[] = [
    { label: 'Dev', keywords: ['software', 'developer'], roleFamily: 'tech', provinces: ['ON', 'BC'], remoteCanadaOk: true },
    { label: 'Sales', keywords: ['account executive'], roleFamily: 'sales', provinces: [], remoteCanadaOk: false },
  ];

  it('validates in settings (max 20, strict, at least one keyword)', () => {
    const base = SettingsSchema.parse({});
    expect(base.discovery.searches).toEqual([]);
    expect(SettingsSchema.safeParse({ discovery: { searches } }).success).toBe(true);
    expect(SettingsSchema.safeParse({ discovery: { searches: Array.from({ length: 21 }, () => searches[1]) } }).success).toBe(false);
    expect(SettingsSchema.safeParse({ discovery: { searches: [{ ...searches[1], keywords: [] }] } }).success).toBe(false);
    expect(SettingsSchema.safeParse({ discovery: { searches: [{ ...searches[1], extra: 1 }] } }).success).toBe(false);
    expect(SettingsSchema.safeParse({ discovery: { searches: [{ ...searches[1], provinces: ['XX'] }] } }).success).toBe(false);
  });

  it('expands to province x search plus a remote variant, interleaved; non-tech searches are skipped', () => {
    const qa: SavedSearch = { label: 'QA', keywords: ['qa'], roleFamily: 'tech', provinces: [], remoteCanadaOk: false };
    expect(expandSearches(searches).map((q) => q.label)).toEqual(['Dev @ ON', 'Dev @ BC', 'Dev @ remote']);
    expect(expandSearches([...searches, qa]).map((q) => q.label)).toEqual(['Dev @ ON', 'QA', 'Dev @ BC', 'Dev @ remote']);
  });

  it('maps to Adzuna (IT category) and Jooble queries, rotated by half-day', () => {
    const noon = new Date('2026-11-12T00:00:00.000Z');
    const a = adzunaSearches(searches, noon);
    expect(a).toHaveLength(3);
    expect(a.find((s) => s.label === 'Dev @ ON')).toEqual({ what: 'software developer', where: 'Ontario', category: 'it-jobs', label: 'Dev @ ON', maxDaysOld: 7 });
    expect(a.find((s) => s.label === 'Sales')).toBeUndefined();
    expect(joobleSearches(searches, noon).find((s) => s.label === 'Sales')).toBeUndefined();
    expect(joobleSearches(searches, noon).find((s) => s.label === 'Dev @ remote')).toEqual({ keywords: 'software developer remote', location: 'Canada', label: 'Dev @ remote' });
    const later = adzunaSearches(searches, new Date(noon.getTime() + 43_200_000));
    expect(later[0]!.label).not.toBe(a[0]!.label);
    expect(new Set(later.map((s) => s.label))).toEqual(new Set(a.map((s) => s.label)));
  });
});
