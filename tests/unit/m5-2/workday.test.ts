/**
 * M5-2 Workday (CXS) adapter on synthetic fixtures: POST paging up to `total` (first page only on
 * some tenants) or 50 pages, details for new postings only (also for `2 Locations`), safe
 * externalPath handling, normalization, 429 per host, 1 s pacing.
 */
import { describe, expect, it } from 'vitest';
import { JobSchema } from '../../../src/shared/contracts';
import { createWorkdaySource, normalizeWorkday } from '../../../src/main/sources';
import { isSafeExternalPath } from '../../../src/main/sources/workday';
import { FakeHttpClient, makeCtx, respond, type FakeRequest } from '../sources/helpers';
import { m52Fixture, recordingSleep, wdDetail, wdPage, wdPosting } from './helpers';

const HOST = 'https://northwind.wd3.myworkdayjobs.com';
const LIST = `${HOST}/wday/cxs/northwind/NorthwindCareers/jobs`;
const board = { slug: 'northwind.wd3.northwindcareers', ref: 'NorthwindCareers', companyName: 'Northwind Energy' };
const fast = { minIntervalMs: 0 };
const isList = (r: FakeRequest) => r.method === 'postJson';
const isDetail = (r: FakeRequest) => r.method === 'getJson';

describe('Workday listing', () => {
  it('POSTs the CXS search with limit/offset and stops at total', async () => {
    const http = new FakeHttpClient((req) => (isList(req) ? respond(wdPage((req.body as { offset: number }).offset, 45)) : respond(wdDetail())));
    const report = await createWorkdaySource({ boards: [board], maxDetailsPerBoard: 0, ...fast }).fetchWithReport(makeCtx(http));
    const lists = http.requests.filter(isList);
    expect(lists.map((r) => r.url)).toEqual([LIST, LIST, LIST]);
    expect(lists.map((r) => r.body)).toEqual([0, 20, 40].map((offset) => ({ appliedFacets: {}, limit: 20, offset, searchText: '' })));
    expect(report.targets[0]).toMatchObject({ outcome: 'ok', postings: 45, complete: true });
  });

  it('uses the first page total when later pages say 0', async () => {
    const http = new FakeHttpClient((req) => respond(wdPage((req.body as { offset: number }).offset, 50, 0)));
    const report = await createWorkdaySource({ boards: [board], maxDetailsPerBoard: 0, ...fast }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(3);
    expect(report.targets[0]).toMatchObject({ postings: 50, complete: true });
  });

  it('stops after 50 pages of 20 (1,000 postings)', async () => {
    const http = new FakeHttpClient((req) => respond(wdPage((req.body as { offset: number }).offset, 4000)));
    const report = await createWorkdaySource({ boards: [board], maxDetailsPerBoard: 0, ...fast }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(50);
    expect(report.targets[0]).toMatchObject({ postings: 1000, complete: false });
  });
});

describe('Workday details', () => {
  it('fetches details for new Canadian postings, including "2 Locations", and normalizes them', async () => {
    const page = {
      total: 4,
      jobPostings: [
        wdPosting(1),
        wdPosting(2, { locationsText: '2 Locations', externalPath: '/job/Multiple/Analyst_R2' }),
        wdPosting(3, { locationsText: 'Houston, TX', externalPath: '/job/Houston-TX/Engineer_R3' }),
        wdPosting(4),
      ],
    };
    const http = new FakeHttpClient((req) => {
      if (isList(req)) return respond(page);
      if (req.url.endsWith('Software-Developer-1_R1')) return respond(m52Fixture('workday-detail.json'));
      return respond(wdDetail({ location: 'Toronto, ON' }));
    });
    const report = await createWorkdaySource({ boards: [board], knownIds: { [board.slug]: new Set(['/job/Calgary-AB/Software-Developer-4_R4']) }, ...fast }).fetchWithReport(
      makeCtx(http),
    );
    expect(http.requests.filter(isDetail).map((r) => r.url)).toEqual([
      `${HOST}/wday/cxs/northwind/NorthwindCareers/job/Calgary-AB/Software-Developer-1_R1`,
      `${HOST}/wday/cxs/northwind/NorthwindCareers/job/Multiple/Analyst_R2`,
    ]);
    expect(report.targets[0]?.listedIds).toHaveLength(4);
    const jobs = report.jobs.map((r) => normalizeWorkday(r));
    for (const j of jobs) expect(JobSchema.safeParse(j).success).toBe(true);
    expect(jobs[0]).toMatchObject({
      source: 'workday',
      atsType: 'workday',
      companyName: 'Northwind Energy',
      title: 'Software Developer II',
      city: 'Calgary',
      province: 'AB',
      boardSlug: board.slug,
      url: `${HOST}/NorthwindCareers/job/Calgary-AB/Software-Developer-1_R1`,
      applyUrl: `${HOST}/NorthwindCareers/job/Calgary-AB/Software-Developer-II_R0012345`,
      postedAt: '2026-12-01T00:00:00.000Z',
    });
    expect(jobs[0]?.description).toContain('Develop C# and .NET services for field operations.');
    expect(jobs[0]?.description).not.toMatch(/<p>|p\{\}/);
    // `2 Locations` was resolved by the detail.
    expect(jobs[1]).toMatchObject({ city: 'Toronto', province: 'ON' });
  });

  it('caps details per board and per run, and a pre-filter skips the detail', async () => {
    const http = new FakeHttpClient((req) => (isList(req) ? respond(wdPage(0, 10)) : respond(wdDetail())));
    const report = await createWorkdaySource({ boards: [board], maxDetailsPerBoard: 3, ...fast }).fetchWithReport(makeCtx(http));
    expect(http.requests.filter(isDetail)).toHaveLength(3);
    expect(report.jobs).toHaveLength(3);

    const http2 = new FakeHttpClient((req) => (isList(req) ? respond(wdPage(0, 10)) : respond(wdDetail())));
    await createWorkdaySource({ boards: [board], prefilter: (j) => j.title.endsWith(' 7'), ...fast }).fetchWithReport(makeCtx(http2));
    expect(http2.requests.filter(isDetail).map((r) => r.url)).toEqual([`${HOST}/wday/cxs/northwind/NorthwindCareers/job/Calgary-AB/Software-Developer-7_R7`]);
  });

  it('hostile externalPaths are skipped and never reach a URL', async () => {
    const bad = ['/job/../../../evil', 'https://evil.example.com/job/x', '//evil.example.com/job/x', '/job/a%2f..%2fb', '/job/%2e%2e/x', '/jobs/x', '/job/x?y=1', '/job/x#y', '/job/a\\b', '/job//x'];
    for (const p of bad) expect(isSafeExternalPath(p), p).toBe(false);
    const page = { total: bad.length + 1, jobPostings: [...bad.map((externalPath, i) => wdPosting(i, { externalPath })), wdPosting(99)] };
    const http = new FakeHttpClient((req) => (isList(req) ? respond(page) : respond(wdDetail())));
    const report = await createWorkdaySource({ boards: [board], ...fast }).fetchWithReport(makeCtx(http));
    expect(report.targets[0]?.listedIds).toEqual(['/job/Calgary-AB/Software-Developer-99_R99']);
    for (const r of http.requests) expect(new URL(r.url).host).toBe('northwind.wd3.myworkdayjobs.com');
  });

  it('a 429 on a detail stops that host for the run (not the source)', async () => {
    const other = { slug: 'acme.wd1.careers', ref: 'Careers' };
    const http = new FakeHttpClient((req) => {
      if (req.url.includes('acme.wd1')) return isList(req) ? respond(wdPage(0, 2)) : respond(wdDetail());
      return isList(req) ? respond(wdPage(0, 5)) : respond({}, 429, { 'retry-after': '60' });
    });
    const report = await createWorkdaySource({ boards: [board, other], concurrency: 1, ...fast }).fetchWithReport(makeCtx(http));
    expect(http.requests.filter((r) => r.url.includes('northwind') && isDetail(r))).toHaveLength(1);
    expect(report.targets.map((t) => t.outcome)).toEqual(['ok', 'ok']);
    expect(report.jobs.filter((j) => j.boardSlug === 'acme.wd1.careers')).toHaveLength(2);
    expect(report.errors).toEqual([expect.objectContaining({ kind: 'rate_limited', retryAfterSeconds: 60, target: board.slug })]);
  });

  it('keeps at least 1 s between requests to one host by default', async () => {
    const pacing = recordingSleep();
    const http = new FakeHttpClient((req) => (isList(req) ? respond(wdPage(0, 3)) : respond(wdDetail())));
    await createWorkdaySource({ boards: [board], sleep: pacing.sleep }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(4);
    expect(pacing.waits).toHaveLength(3);
    for (const w of pacing.waits) expect(w).toBeGreaterThan(900);
  });

  it('a site that does not match its slug, or a slug with another host in it, is refused', async () => {
    const http = new FakeHttpClient(() => respond(wdPage(0, 1)));
    const report = await createWorkdaySource({
      boards: [{ slug: board.slug, ref: 'OtherSite' }, { slug: board.slug, ref: null }, { slug: 'a.wd1.myworkdayjobs.com.evil', ref: 'evil' }],
      ...fast,
    }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(0);
    expect(report.errors.map((e) => e.kind)).toEqual(['invalid_input', 'invalid_input', 'invalid_input']);
  });

  it('404 -> not_found', async () => {
    const http = new FakeHttpClient(() => respond({ errorCode: 'NOT_FOUND' }, 404));
    const report = await createWorkdaySource({ boards: [board], ...fast }).fetchWithReport(makeCtx(http));
    expect(report.errors[0]).toMatchObject({ kind: 'not_found', target: board.slug });
  });
});
