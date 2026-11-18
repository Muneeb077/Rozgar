/**
 * M1 tester A — integration: job sources -> normalize -> dedupe -> filter -> `job` table / `JobRecord`.
 * Real adapters and pipeline, fake HttpClient (no network), real encrypted SQLite.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  DiscoveryErrorSchema,
  JobRecordSchema,
  JobSchema,
  companyNameKey,
  type Job,
  type RawJob,
} from '../../../src/shared/contracts';
import { applyFilter, dedupeHash, dedupeJobs, parseLocation } from '../../../src/main/pipeline';
import {
  createAdzunaSource,
  createAshbySource,
  createGreenhouseSource,
  createJoobleSource,
  createLeverSource,
  normalizeRawJob,
  toDiscoveryErrors,
} from '../../../src/main/sources';
import { initDatabase, type RozgarDb } from '../../../src/main/db/client';
import { company, job as jobTable } from '../../../src/main/db/schema';
import { createAppPaths, preparePrivateDirs } from '../../../src/main/paths';
import { MIGRATIONS_FOLDER, fakeKeyWrapper, tempDir } from '../../helpers/security-core';
import { FakeHttpClient, fixtureJson, makeCtx, respond, routes } from '../../unit/sources/helpers';

let tmp: ReturnType<typeof tempDir>;
let db: RozgarDb;

beforeEach(async () => {
  tmp = tempDir('rozgar-ta-int-');
  const paths = createAppPaths(tmp.dir);
  preparePrivateDirs(paths);
  db = await initDatabase({ paths, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER });
});
afterEach(() => {
  db.close();
  tmp.cleanup();
});

async function fetchAllRecorded(): Promise<{ jobs: Job[]; raws: RawJob[]; errors: ReturnType<typeof toDiscoveryErrors> }> {
  const http = new FakeHttpClient(
    routes([
      ['boards/ada18/', respond(fixtureJson('recorded/greenhouse-ada18.json'))],
      ['boards/geotab/', respond(fixtureJson('recorded/greenhouse-geotab.json'))],
      ['boards/hootsuite/', respond(fixtureJson('recorded/greenhouse-hootsuite.json'))],
      ['boards/gone/', respond({ status: 404 }, 404)],
      ['postings/fullscript', respond(fixtureJson('recorded/lever-fullscript.json'))],
      ['postings/pointclickcare', respond(fixtureJson('recorded/lever-pointclickcare.json'))],
      ['postings/waveapps', respond(fixtureJson('recorded/lever-waveapps.json'))],
      ['postings/d2l', respond(fixtureJson('recorded/lever-d2l.json'))],
      ['job-board/wealthsimple', respond(fixtureJson('recorded/ashby-wealthsimple.json'))],
      ['job-board/cohere', respond(fixtureJson('recorded/ashby-cohere.json'))],
      ['job-board/1password', respond(fixtureJson('recorded/ashby-1password.json'))],
      [/adzuna\.com.*\/1\?/, respond(fixtureJson('synthetic/adzuna-page1.json'))],
      [/adzuna\.com.*\/2\?/, respond(fixtureJson('synthetic/adzuna-page2.json'))],
      [/adzuna\.com/, respond({ results: [], count: 0 })],
      ['jooble.org', respond(fixtureJson('synthetic/jooble-page1.json'))],
    ]),
  );
  const ctx = makeCtx(http);
  const sources = [
    createGreenhouseSource({ slugs: ['ada18', 'geotab', 'hootsuite', 'gone'] }),
    createLeverSource({
      slugs: [
        { slug: 'fullscript', companyName: 'Fullscript' },
        { slug: 'pointclickcare', companyName: 'PointClickCare' },
        { slug: 'waveapps', companyName: 'Wave' },
        { slug: 'd2l', companyName: 'D2L' },
      ],
    }),
    createAshbySource({
      slugs: [
        { slug: 'wealthsimple', companyName: 'Wealthsimple' },
        { slug: 'cohere', companyName: 'Cohere' },
        { slug: '1password', companyName: '1Password' },
      ],
    }),
    createAdzunaSource({ appId: 'abc123', appKey: 'def456', searches: [{ what: 'developer', where: 'Toronto' }], resultsPerPage: 2 }),
    createJoobleSource({ apiKey: 'k-1234-5678', searches: [{ keywords: 'developer', location: 'Canada' }] }),
  ];
  const jobs: Job[] = [];
  const raws: RawJob[] = [];
  const errors: ReturnType<typeof toDiscoveryErrors> = [];
  for (const s of sources) {
    const report = await s.fetchWithReport(ctx);
    raws.push(...report.jobs);
    for (const raw of report.jobs) {
      const j = s.normalize(raw);
      if (j) jobs.push(j);
    }
    errors.push(...toDiscoveryErrors(report.errors));
  }
  return { jobs, raws, errors };
}

describe('sources -> pipeline -> DB seam', () => {
  it('every normalized job is contract-valid and the generic normalizer agrees with the adapter', async () => {
    const { jobs, raws, errors } = await fetchAllRecorded();
    expect(jobs.length).toBeGreaterThan(10);
    for (const j of jobs) expect(JobSchema.safeParse(j).success).toBe(true);
    // normalizeRawJob is a pure function of the raw job.
    const again = raws.map(normalizeRawJob).filter((j): j is Job => j !== null);
    expect(again).toEqual(jobs);
    // The 404 slug is a structured error that maps onto the contract DiscoveryError.
    expect(errors.length).toBeGreaterThan(0);
    for (const e of errors) expect(DiscoveryErrorSchema.safeParse(e).success).toBe(true);
    expect(errors.some((e) => e.component === 'greenhouse' && e.message.includes('gone'))).toBe(true);
    // No secret leaks into the error messages.
    expect(JSON.stringify(errors)).not.toMatch(/def456|k-1234-5678/);
  });

  it('deduped jobs insert into the job table and read back as valid JobRecords', async () => {
    const { jobs } = await fetchAllRecorded();
    const { unique } = dedupeJobs(jobs);
    const orm = db.orm;
    const companyIds = new Map<string, number>();
    for (const j of unique) {
      const key = j.boardSlug ? `${j.atsType}:${j.boardSlug}` : `name:${companyNameKey(j.companyName)}`;
      if (!companyIds.has(key)) {
        const row = orm
          .insert(company)
          .values({
            name: j.companyName,
            nameKey: companyNameKey(j.companyName),
            atsType: j.atsType,
            boardSlug: j.boardSlug,
            discoveredVia: j.source === 'adzuna' || j.source === 'jooble' ? j.source : 'seed',
          })
          .returning({ id: company.id })
          .get();
        companyIds.set(key, row.id);
      }
      const companyId = companyIds.get(key)!;
      orm
        .insert(jobTable)
        .values({ ...j, companyId, dedupeHash: dedupeHash(j) })
        .run();
    }
    // The job table has no company_name column: a JobRecord needs a join with company (M2 repo).
    const rows = orm
      .select()
      .from(jobTable)
      .innerJoin(company, eq(company.id, jobTable.companyId))
      .all()
      .map((r) => ({ ...r.job, companyName: r.company.name }));
    expect(rows.length).toBe(unique.length);
    for (const r of rows) {
      const parsed = JobRecordSchema.safeParse(r);
      if (!parsed.success) throw new Error(`row ${r.id}: ${parsed.error.issues[0]?.message}`);
    }
    // Round trip keeps every Job field.
    const first = unique[0]!;
    const back = rows.find((r) => r.source === first.source && r.externalId === first.externalId)!;
    // queuedAt / lastSeenAt: M2-1 bookkeeping columns, missedPolls: M3-0b (B2-04); not Job fields.
    const { id: _id, companyId: _c, dedupeHash: _h, reviewState, discoveredAt: _d, queuedAt: _q, lastSeenAt: _s, missedPolls: _m, ...fields } = back;
    expect(reviewState).toBe('new');
    expect(fields).toEqual(first);
  });

  it('applyFilter over the fetched pool honours languages default and province rules', async () => {
    const { jobs } = await fetchAllRecorded();
    const { unique } = dedupeJobs(jobs);
    const def = applyFilter(unique, {});
    expect(def.every((j) => j.lang !== 'fr')).toBe(true);
    const on = applyFilter(unique, { provinces: ['ON'], languages: ['en', 'fr', 'unknown'] });
    expect(on.every((j) => j.province === 'ON' || (j.remote === 'remote_ca' && j.province === null))).toBe(true);
    const page = applyFilter(unique, { languages: ['en', 'fr', 'unknown'], limit: 3, offset: 2 });
    expect(page).toEqual(applyFilter(unique, { languages: ['en', 'fr', 'unknown'] }).slice(2, 5));
  });
});

function boardJob(overrides: Partial<Job> = {}): Job {
  return {
    source: 'greenhouse',
    externalId: '4012345',
    url: 'https://job-boards.greenhouse.io/geotab/jobs/4012345',
    applyUrl: 'https://job-boards.greenhouse.io/geotab/jobs/4012345',
    applyEmail: null,
    atsType: 'greenhouse',
    companyName: 'Geotab',
    boardSlug: 'geotab',
    title: 'Senior Software Developer',
    location: 'Oakville, Ontario, Canada',
    city: 'Oakville',
    province: 'ON',
    remote: 'unknown',
    level: 'senior',
    roleFamily: 'tech',
    lang: 'en',
    description: '',
    postedAt: null,
    ...overrides,
  };
}

describe('cross-source dedupe with realistic aggregator data', () => {
  it('collapses the same posting when the aggregator copies the board name exactly', () => {
    const board = boardJob();
    const agg = boardJob({
      source: 'adzuna',
      externalId: '4901230009',
      url: 'https://www.adzuna.ca/land/ad/4901230009',
      applyUrl: 'https://www.adzuna.ca/land/ad/4901230009',
      atsType: 'other',
      boardSlug: null,
      title: 'Sr. Software Developer',
      location: 'Oakville, Ontario; Canada, Ontario, Halton, Oakville',
    });
    const { unique } = dedupeJobs([agg, board]);
    expect(unique).toEqual([board]);
  });

  // B1-A03: aggregators (Adzuna/Jooble) report the legal name ("Geotab Inc.", "Hootsuite Media Inc.",
  // "Shopify Inc"); boards report the brand. companyNameKey keeps "inc", so the hash differs and the
  // aggregator copy is never collapsed (its URL is an adzuna/jooble redirect, so the URL key can't help).
  it('B1-A03: collapses the same posting when the aggregator adds a legal suffix (Inc., Ltd., Corp.)', () => {
    const board = boardJob();
    const agg = boardJob({
      source: 'adzuna',
      externalId: '4901230010',
      url: 'https://www.adzuna.ca/land/ad/4901230010',
      applyUrl: 'https://www.adzuna.ca/land/ad/4901230010',
      atsType: 'other',
      boardSlug: null,
      companyName: 'Geotab Inc.',
    });
    expect(dedupeJobs([board, agg]).unique).toHaveLength(1);
  });
});

describe('location parsing, extra real-world cases (tester A)', () => {
  it.each([
    ['CA-ON-Toronto', 'yes', 'Toronto', 'ON'],
    ['CAN-QC-Montréal', 'yes', 'Montréal', 'QC'],
    ['100 King St W, Toronto, ON M5X 1A9, Canada', 'yes', 'Toronto', 'ON'],
    ['Calgary, AB T2P 1J9', 'yes', 'Calgary', 'AB'],
    ["St John's, Newfoundland and Labrador", 'yes', "St. John's", 'NL'],
    ['Charlottetown, P.E.I.', 'yes', 'Charlottetown', 'PE'],
    ['Montréal, Québec, Canada (Télétravail)', 'yes', 'Montréal', 'QC'],
    ['Seattle, WA or Vancouver, BC', 'yes', 'Vancouver', 'BC'],
    ['Vancouver, WA', 'no', null, null],
    ['Kingston, Jamaica', 'no', null, null],
    ['Waterloo, IA', 'no', null, null],
    ['Remote - India', 'no', null, null],
  ])('%s', (input, canada, city, province) => {
    const r = parseLocation(input);
    expect([r.canada, r.city, r.province]).toEqual([canada, city, province]);
  });

  it('Remote - USA & Canada is remote_ca', () => {
    expect(parseLocation('Remote - USA & Canada').remote).toBe('remote_ca');
  });

  // B1-A04: the `/` group split leaves "Remote US" (verdict no) and "Canada" (verdict yes); only the
  // Canadian group is considered for the workplace type, so the "Remote" keyword is lost.
  it('B1-A04: "Remote US/Canada" is remote_ca (same as "Remote - USA & Canada")', () => {
    expect(parseLocation('Remote US/Canada')).toMatchObject({ canada: 'yes', remote: 'remote_ca' });
  });
});
