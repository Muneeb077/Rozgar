/**
 * M5-2 SmartRecruiters adapter on synthetic fixtures: paging and `totalFound`, details only for new
 * ids within the caps, pre-filter, bad / huge fields, HTML sanitising, Canada mapping, French
 * postings, 404 -> not_found (archive), 429 -> rate limited with Retry-After.
 */
import { describe, expect, it } from 'vitest';
import { JobSchema, type RawJob } from '../../../src/shared/contracts';
import { createSmartRecruitersSource, normalizeSmartRecruiters, normalizeRawJob } from '../../../src/main/sources';
import { FakeHttpClient, makeCtx, respond, timeoutError, type FakeRequest } from '../sources/helpers';
import { m52Fixture, recordingSleep, srDetail, srPage, srPosting } from './helpers';

const API = 'https://api.smartrecruiters.com/v1/companies';
const board = { slug: 'northwindco1', ref: 'NorthwindCo1', companyName: 'Northwind' };
const fast = { minIntervalMs: 0 };

const isDetail = (r: FakeRequest) => /\/postings\/[^/?]+$/.test(r.url);
const isList = (r: FakeRequest) => /\/postings\?/.test(r.url);

function fixtureHttp(detail: (id: string) => unknown = (id) => (id === '743999900000001' ? m52Fixture('smartrecruiters-detail.json') : srDetail(id))) {
  return new FakeHttpClient((req) => {
    if (isList(req)) return respond(m52Fixture('smartrecruiters-list.json'));
    const id = /\/postings\/([^/?]+)$/.exec(req.url)?.[1];
    if (id) return respond(detail(id));
    throw new Error(`unexpected ${req.url}`);
  });
}

describe('SmartRecruiters listing and details', () => {
  it('lists the board, fetches details for Canadian postings only, and normalizes them', async () => {
    const http = fixtureHttp();
    const report = await createSmartRecruitersSource({ boards: [board], ...fast }).fetchWithReport(makeCtx(http));
    expect(http.requests[0]).toMatchObject({ method: 'getJson', url: `${API}/NorthwindCo1/postings?limit=100&offset=0` });
    // The US posting is dropped from list data alone: no detail request for it.
    expect(http.requests.filter(isDetail).map((r) => r.url.split('/').pop())).toEqual(['743999900000001', '743999900000002', '743999900000004']);
    expect(report.errors).toEqual([]);
    expect(report.targets[0]).toMatchObject({ target: 'northwindco1', outcome: 'ok', postings: 4, complete: true });
    expect(report.targets[0]?.listedIds).toHaveLength(4);

    const jobs = report.jobs.map((r) => normalizeRawJob(r)).filter((j) => j !== null);
    expect(jobs).toHaveLength(3);
    for (const j of jobs) expect(JobSchema.safeParse(j).success).toBe(true);
    const senior = jobs.find((j) => j.externalId === '743999900000001')!;
    expect(senior).toMatchObject({
      source: 'smartrecruiters',
      atsType: 'smartrecruiters',
      companyName: 'Northwind',
      boardSlug: 'northwindco1',
      title: 'Senior Software Developer',
      city: 'Toronto',
      province: 'ON',
      lang: 'en',
      url: 'https://jobs.smartrecruiters.com/NorthwindCo1/743999900000001-senior-software-developer',
      postedAt: '2026-11-20T14:03:11.000Z',
    });
    expect(senior.applyUrl).toMatch(/^https:\/\/jobs\.smartrecruiters\.com\/oneclick-ui\//);
    // Sanitised through the existing normalize path: text kept, script dropped, entities decoded.
    expect(senior.description).toContain('Build TypeScript services.');
    expect(senior.description).toContain('Node.js & PostgreSQL');
    expect(senior.description).not.toMatch(/alert|<script|<p>/);
    const remote = jobs.find((j) => j.externalId === '743999900000004')!;
    expect(remote.remote).toBe('remote_ca');
  });

  it('flags a French posting (language code and French text)', async () => {
    const fr = '<p>Vous développerez nos services avec notre équipe à Montréal. Nous cherchons une personne curieuse et rigoureuse pour concevoir des interfaces et améliorer la qualité du code.</p>';
    const http = fixtureHttp((id) => ({ ...srDetail(id, fr), location: { city: 'Montréal', region: 'QC', country: 'ca' } }));
    const report = await createSmartRecruitersSource({ boards: [board], ...fast }).fetchWithReport(makeCtx(http));
    const job = report.jobs.map((r) => normalizeSmartRecruiters(r)).find((j) => j?.externalId === '743999900000002');
    expect(job?.lang).toBe('fr');
    expect(job?.province).toBe('QC');
    // From list data alone (no description yet), the language code still marks it French.
    const listOnly: RawJob = {
      source: 'smartrecruiters',
      externalId: 'x1',
      boardSlug: 'northwindco1',
      fetchedAt: '2026-12-08T00:00:00.000Z',
      payload: { board: { slug: 'northwindco1', ref: 'NorthwindCo1', companyName: null, apiCompanyName: null }, posting: srPosting('x1', { name: 'Analyste', language: { code: 'fr-CA' } }) },
    };
    expect(normalizeSmartRecruiters(listOnly)?.lang).toBe('fr');
    expect(normalizeSmartRecruiters(listOnly)?.companyName).toBe('Northwindco1');
  });

  it('pages with limit/offset and stops at totalFound', async () => {
    const http = new FakeHttpClient((req) => {
      const offset = Number(new URL(req.url).searchParams.get('offset'));
      return isList(req) ? respond(srPage(offset, 250)) : respond(srDetail('x'));
    });
    const report = await createSmartRecruitersSource({ boards: [board], maxDetailsPerBoard: 0, ...fast }).fetchWithReport(makeCtx(http));
    expect(http.requests.filter(isList).map((r) => new URL(r.url).searchParams.get('offset'))).toEqual(['0', '100', '200']);
    expect(report.targets[0]).toMatchObject({ postings: 250, complete: true });
    expect(report.jobs).toEqual([]); // no detail budget: nothing new is returned without its detail
  });

  it('stops after 1,000 postings per board and marks the listing incomplete', async () => {
    const http = new FakeHttpClient((req) => respond(srPage(Number(new URL(req.url).searchParams.get('offset')), 5000)));
    const report = await createSmartRecruitersSource({ boards: [board], maxDetailsPerBoard: 0, ...fast }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(10);
    expect(report.targets[0]).toMatchObject({ postings: 1000, complete: false });
  });

  it('a short page ends the listing even when totalFound is missing or wrong', async () => {
    const http = new FakeHttpClient(() => respond({ content: [srPosting('a'), srPosting('b')] }));
    const report = await createSmartRecruitersSource({ boards: [board], maxDetailsPerBoard: 0, ...fast }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(1);
    expect(report.targets[0]).toMatchObject({ postings: 2, complete: true });
  });

  it('fetches details only for ids not stored yet, within the per-board and per-run caps', async () => {
    const list = { totalFound: 6, content: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => srPosting(id)) };
    const http = new FakeHttpClient((req) => (isList(req) ? respond(list) : respond(srDetail(req.url.split('/').pop()!))));
    const report = await createSmartRecruitersSource({
      boards: [board],
      knownIds: { northwindco1: new Set(['a', 'b']) },
      maxDetailsPerBoard: 3,
      ...fast,
    }).fetchWithReport(makeCtx(http));
    expect(http.requests.filter(isDetail).map((r) => r.url.split('/').pop())).toEqual(['c', 'd', 'e']);
    expect(report.jobs.map((j) => j.externalId)).toEqual(['c', 'd', 'e']);
    // Stored and deferred postings are still listed (they stay open), just not returned as jobs.
    expect(report.targets[0]?.listedIds).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);

    // The run budget is shared between boards.
    const budget = { remaining: 4 };
    const two = new FakeHttpClient((req) => (isList(req) ? respond(list) : respond(srDetail(req.url.split('/').pop()!))));
    await createSmartRecruitersSource({
      boards: [board, { slug: 'otherco', ref: 'OtherCo' }],
      detailBudget: budget,
      ...fast,
    }).fetchWithReport(makeCtx(two));
    expect(two.requests.filter(isDetail)).toHaveLength(4);
    expect(budget.remaining).toBe(0);
  });

  it('skips the detail of a posting the pre-filter drops', async () => {
    const http = fixtureHttp();
    const report = await createSmartRecruitersSource({ boards: [board], prefilter: (j) => j.title.includes('Data'), ...fast }).fetchWithReport(makeCtx(http));
    expect(http.requests.filter(isDetail).map((r) => r.url.split('/').pop())).toEqual(['743999900000004']);
    expect(report.jobs.map((j) => j.externalId)).toEqual(['743999900000004']);
  });

  it('skips bad postings, survives missing and huge fields, and reports bad bodies', async () => {
    const list = {
      totalFound: 6,
      content: [
        srPosting('ok1'),
        { name: 'no id' },
        srPosting('../evil'),
        srPosting('huge', { name: 'x'.repeat(5000) }),
        srPosting('noloc', { location: null, language: null }),
        'not an object',
      ],
    };
    const http = new FakeHttpClient((req) => {
      if (isList(req)) return respond(list);
      if (req.url.endsWith('/huge')) return respond(srDetail('huge'));
      return respond(srDetail(req.url.split('/').pop()!));
    });
    const report = await createSmartRecruitersSource({ boards: [board], ...fast }).fetchWithReport(makeCtx(http));
    expect(report.targets[0]?.listedIds).toEqual(['ok1', 'huge', 'noloc']);
    // `huge` fails the title schema, so it is never normalized and no detail is fetched for it.
    expect(http.requests.filter(isDetail).map((r) => r.url.split('/').pop())).toEqual(['ok1', 'noloc']);
    const jobs = report.jobs.map((r) => normalizeSmartRecruiters(r));
    expect(jobs.every((j) => j !== null)).toBe(true);

    for (const body of [{ content: 'x' }, '<html>', null, { totalFound: 3 }]) {
      const bad = new FakeHttpClient(() => respond(body));
      const r = await createSmartRecruitersSource({ boards: [board], ...fast }).fetchWithReport(makeCtx(bad));
      expect(r.targets[0]?.outcome).toBe('failed');
      expect(r.errors[0]?.kind).toBe('invalid_response');
    }
  });

  it('a detail with the wrong shape or a failed request is skipped and reported once', async () => {
    const list = { totalFound: 3, content: [srPosting('a'), srPosting('b'), srPosting('c')] };
    const http = new FakeHttpClient((req) => {
      if (isList(req)) return respond(list);
      if (req.url.endsWith('/a')) return respond({ jobAd: 'nope', location: 7 });
      if (req.url.endsWith('/b')) throw timeoutError();
      return respond(srDetail('c'));
    });
    const report = await createSmartRecruitersSource({ boards: [board], ...fast }).fetchWithReport(makeCtx(http));
    expect(report.jobs.map((j) => j.externalId)).toEqual(['c']);
    expect(report.targets[0]?.outcome).toBe('ok');
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]?.message).toMatch(/^2 posting detail/);
  });

  it('404 -> not_found (the board is archived by discovery); invalid slugs never make a request', async () => {
    const http = new FakeHttpClient(() => respond({ message: 'not found' }, 404));
    const report = await createSmartRecruitersSource({ boards: [board, { slug: 'Bad Slug!' }, { slug: 'x', ref: 'Different' }], ...fast }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(1);
    expect(report.errors.map((e) => e.kind).sort()).toEqual(['invalid_input', 'invalid_input', 'not_found']);
    expect(report.targets).toEqual([expect.objectContaining({ target: 'northwindco1', outcome: 'failed' })]);
  });

  it('an explicit "no such company" 2xx body counts as not found', async () => {
    const http = new FakeHttpClient(() => respond({ code: 'COMPANY_NOT_FOUND', message: 'Company not found' }));
    const report = await createSmartRecruitersSource({ boards: [board], ...fast }).fetchWithReport(makeCtx(http));
    expect(report.errors[0]?.kind).toBe('not_found');
  });

  it('429 stops the whole source (shared host) and keeps Retry-After', async () => {
    const http = new FakeHttpClient(() => respond({}, 429, { 'retry-after': '120' }));
    const report = await createSmartRecruitersSource({ boards: [board, { slug: 'b2' }, { slug: 'b3' }], concurrency: 1, ...fast }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(1);
    expect(report.errors).toEqual([expect.objectContaining({ kind: 'rate_limited', retryAfterSeconds: 120, retryable: true })]);
    expect(report.targets.map((t) => t.outcome)).toEqual(['failed', 'skipped', 'skipped']);
  });

  it('requests to the shared host are sequential and spaced', async () => {
    const pacing = recordingSleep();
    const http = fixtureHttp();
    await createSmartRecruitersSource({ boards: [board, { slug: 'b2', ref: 'B2' }], concurrency: 4, sleep: pacing.sleep }).fetchWithReport(makeCtx(http));
    // Every request after the first waited for the gap.
    expect(pacing.waits.length).toBe(http.requests.length - 1);
    for (const w of pacing.waits) expect(w).toBeGreaterThan(200);
  });
});
