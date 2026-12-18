import { describe, expect, it } from 'vitest';
import { JobSchema, type Job } from '../../../src/shared/contracts';
import { boardsFromJobs, createAdzunaSource, createJoobleSource, toDiscoveryErrors } from '../../../src/main/sources';
import { FakeHttpClient, fixtureJson, makeCtx, respond, routes, timeoutError, type FakeRequest } from './helpers';

const APP_ID = 'testappid01';
const APP_KEY = 'testappkey0123456789abcdef';
const JOOBLE_KEY = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

const page = (url: string) => Number(/\/search\/(\d+)\?/.exec(url)?.[1]);

describe('Adzuna adapter', () => {
  it('pages until a short page, with documented query parameters', async () => {
    const http = new FakeHttpClient((req: FakeRequest) =>
      respond(fixtureJson(page(req.url) === 1 ? 'synthetic/adzuna-page1.json' : 'synthetic/adzuna-page2.json'), 200, { 'x-ratelimit-remaining': '240' }),
    );
    const source = createAdzunaSource({ appId: APP_ID, appKey: APP_KEY, searches: [{ what: 'account manager', where: 'Canada', maxDaysOld: 7 }], resultsPerPage: 2 });
    const report = await source.fetchWithReport(makeCtx(http));

    expect(http.requests).toHaveLength(2);
    const first = new URL(http.requests[0]!.url);
    expect(`${first.origin}${first.pathname}`).toBe('https://api.adzuna.com/v1/api/jobs/ca/search/1');
    expect(Object.fromEntries(first.searchParams)).toEqual({
      app_id: APP_ID,
      app_key: APP_KEY,
      results_per_page: '2',
      what: 'account manager',
      where: 'Canada',
      max_days_old: '7',
      'content-type': 'application/json',
    });
    expect(page(http.requests[1]!.url)).toBe(2);
    expect(report.errors).toEqual([]);
    expect(report.requests).toBe(2);
    expect(report.quotaRemaining).toBe(240);
    // Results without an id and non-objects are skipped.
    expect(report.jobs.map((j) => j.externalId)).toEqual(['4901230001', '4901230002', '4901230003']);
    expect(report.jobs.every((j) => j.boardSlug === null && j.source === 'adzuna')).toBe(true);
    expect(report.targets).toEqual([{ target: 'account manager @ Canada', outcome: 'ok', postings: 3, requests: 2, validators: null }]);

    const jobs = report.jobs.map((r) => source.normalize(r)).filter((j): j is Job => j !== null);
    expect(jobs).toHaveLength(3);
    for (const j of jobs) expect(JobSchema.safeParse(j).success).toBe(true);
    const [ada, itSupport, ventes] = jobs;
    expect(ada).toMatchObject({ title: 'Account Manager, Ada Accelerate', companyName: 'Ada', atsType: 'other', boardSlug: null, roleFamily: 'sales', applyEmail: null });
    // Tracking parameters are removed from the canonical URL.
    expect(ada?.url).toBe('https://adzuna.ca/land/ad/4901230001?v=1A2B3C');
    expect(itSupport).toMatchObject({ roleFamily: 'tech', city: 'Mississauga', province: 'ON', applyEmail: 'hiring@northwind.example.ca' });
    expect(ventes).toMatchObject({ lang: 'fr', roleFamily: 'sales', city: 'Montréal', province: 'QC' });
  });

  it('stops at the total count even when pages are full', async () => {
    const http = new FakeHttpClient(() => respond({ count: 2, results: [{ id: 1, title: 'A', redirect_url: 'https://www.adzuna.ca/land/ad/1' }, { id: 2, title: 'B', redirect_url: 'https://www.adzuna.ca/land/ad/2' }] }));
    const report = await createAdzunaSource({ appId: APP_ID, appKey: APP_KEY, searches: [{ what: 'x' }], resultsPerPage: 2 }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(1);
    expect(report.jobs).toHaveLength(2);
  });

  it('respects maxPagesPerSearch and the request budget across searches', async () => {
    const full = { count: 1000, results: Array.from({ length: 2 }, (_, i) => ({ id: `${Math.random()}-${i}`, title: 'A', redirect_url: 'https://www.adzuna.ca/land/ad/1' })) };
    const http = new FakeHttpClient(() => respond(full));
    const report = await createAdzunaSource({
      appId: APP_ID,
      appKey: APP_KEY,
      searches: [{ what: 'a' }, { what: 'b' }, { what: 'c' }],
      resultsPerPage: 2,
      maxPagesPerSearch: 2,
      maxRequests: 3,
    }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(3);
    expect(report.budgetExhausted).toBe(true);
    expect(report.targets.map((t) => [t.target, t.outcome, t.requests])).toEqual([
      ['a', 'ok', 2],
      ['b', 'ok', 1],
      ['c', 'skipped', 0],
    ]);
  });

  it('401 stops every search and never leaks the key', async () => {
    const http = new FakeHttpClient(() => respond({ exception: 'AUTH_FAIL', display: `Authorisation failed for ${APP_KEY}` }, 401));
    const report = await createAdzunaSource({ appId: APP_ID, appKey: APP_KEY, searches: [{ what: 'a' }, { what: 'b' }] }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(1);
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]).toMatchObject({ kind: 'auth', status: 401, retryable: false });
    expect(report.targets.map((t) => t.outcome)).toEqual(['failed', 'skipped']);
    expect(JSON.stringify(report.errors)).not.toContain(APP_KEY);
  });

  it('429 is treated as quota exhausted: stops the source and reports quota 0', async () => {
    const http = new FakeHttpClient(() => respond({ exception: 'TOO_MANY_REQUESTS' }, 429, { 'retry-after': '3600' }));
    const report = await createAdzunaSource({ appId: APP_ID, appKey: APP_KEY, searches: [{ what: 'a' }, { what: 'b' }] }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(1);
    expect(report.errors[0]).toMatchObject({ kind: 'rate_limited', retryAfterSeconds: 3600 });
    expect(report.quotaRemaining).toBe(0);
  });

  it('a 200 with a usage-limit exception body is quota_exhausted', async () => {
    const http = new FakeHttpClient(() => respond({ __CLASS__: 'Adzuna::API::Exception', exception: 'USAGE_LIMIT_EXCEEDED', display: 'Usage limits exceeded' }));
    const report = await createAdzunaSource({ appId: APP_ID, appKey: APP_KEY, searches: [{ what: 'a' }, { what: 'b' }] }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(1);
    expect(report.errors[0]).toMatchObject({ kind: 'quota_exhausted' });
  });

  it('a failing page ends only its search; earlier pages are kept', async () => {
    let n = 0;
    const http = new FakeHttpClient((req) => {
      n++;
      if (req.url.includes('what=a') && page(req.url) === 2) return respond('Bad gateway', 502);
      if (req.url.includes('what=b')) throw timeoutError();
      return respond({ count: 100, results: [{ id: `${n}`, title: 'Dev', redirect_url: 'https://www.adzuna.ca/land/ad/1' }] });
    });
    const report = await createAdzunaSource({ appId: APP_ID, appKey: APP_KEY, searches: [{ what: 'a' }, { what: 'b' }, { what: 'c' }], resultsPerPage: 1, maxPagesPerSearch: 2 }).fetchWithReport(makeCtx(http));
    expect(report.errors.map((e) => [e.target, e.kind])).toEqual([
      ['a', 'server'],
      ['b', 'timeout'],
    ]);
    expect(report.targets.map((t) => [t.target, t.outcome, t.postings])).toEqual([
      ['a', 'failed', 1],
      ['b', 'failed', 0],
      ['c', 'ok', 2],
    ]);
  });

  it('malformed credentials make no request', async () => {
    const http = new FakeHttpClient(() => respond({ results: [] }));
    const report = await createAdzunaSource({ appId: '', appKey: 'has spaces & symbols', searches: [{ what: 'a' }] }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(0);
    expect(report.errors).toEqual([expect.objectContaining({ kind: 'invalid_input', target: 'credentials' })]);
    expect(toDiscoveryErrors(report.errors)).toEqual([{ component: 'adzuna', message: 'credentials: Adzuna app id / key missing or malformed' }]);
  });

  it('network error messages are redacted (no URL, no key)', async () => {
    const http = new FakeHttpClient((req) => {
      throw new Error(`connect ECONNREFUSED while fetching ${req.url} with app_key=${APP_KEY}`);
    });
    const report = await createAdzunaSource({ appId: APP_ID, appKey: APP_KEY, searches: [{ what: 'a' }] }).fetchWithReport(makeCtx(http));
    const text = JSON.stringify(report.errors);
    expect(report.errors[0]?.kind).toBe('network');
    expect(text).not.toContain(APP_KEY);
    expect(text).not.toContain('api.adzuna.com');
  });
});

describe('Jooble adapter', () => {
  it('POSTs the documented body to /api/{key} and pages by totalCount', async () => {
    const http = new FakeHttpClient(
      routes([
        [
          'jooble.org/api/',
          (req) => respond(fixtureJson((req.body as { page: string }).page === '1' ? 'synthetic/jooble-page1.json' : 'synthetic/jooble-page2.json')),
        ],
      ]),
    );
    const source = createJoobleSource({ apiKey: JOOBLE_KEY, searches: [{ keywords: 'developer', location: 'Canada' }], resultsPerPage: 2 });
    const report = await source.fetchWithReport(makeCtx(http));
    expect(http.requests.map((r) => [r.method, r.url, r.body])).toEqual([
      ['postJson', `https://jooble.org/api/${JOOBLE_KEY}`, { keywords: 'developer', location: 'Canada', page: '1', ResultOnPage: '2' }],
      ['postJson', `https://jooble.org/api/${JOOBLE_KEY}`, { keywords: 'developer', location: 'Canada', page: '2', ResultOnPage: '2' }],
    ]);
    expect(report.errors).toEqual([]);
    expect(report.jobs).toHaveLength(4);

    const jobs = report.jobs.map((r) => source.normalize(r)).filter((j): j is Job => j !== null);
    for (const j of jobs) expect(JobSchema.safeParse(j).success).toBe(true);
    // Austin, TX is dropped.
    expect(jobs.map((j) => j.title)).toEqual(['Junior Software Developer', 'Backend Engineer (Remote - Canada)', 'Integration Engineer']);
    const [junior, backend, solutions] = jobs;
    expect(junior).toMatchObject({ city: 'Toronto', province: 'ON', level: 'junior', postedAt: '2026-11-05T00:00:00.000Z', atsType: 'other' });
    // Apply URL on a fillable board -> slug extracted for the company registry.
    expect(backend).toMatchObject({ atsType: 'lever', boardSlug: 'northwind-pay', remote: 'remote_ca' });
    expect(solutions).toMatchObject({ atsType: 'greenhouse', boardSlug: 'contosoenergy', postedAt: null, roleFamily: 'tech' });
    expect(solutions?.description).not.toMatch(/alert|<|onerror/);
    expect(boardsFromJobs(jobs)).toEqual([
      { name: 'Northwind Pay', atsType: 'lever', boardSlug: 'northwind-pay' },
      { name: 'Contoso Energy', atsType: 'greenhouse', boardSlug: 'contosoenergy' },
    ]);
  });

  it('stops on an empty page', async () => {
    const http = new FakeHttpClient(() => respond({ totalCount: 100, jobs: [] }));
    const report = await createJoobleSource({ apiKey: JOOBLE_KEY, searches: [{ keywords: 'x' }] }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(1);
    expect(report.targets[0]?.outcome).toBe('ok');
  });

  it('403 stops the source and the key never appears in errors', async () => {
    const http = new FakeHttpClient((req) => respond(`Forbidden: ${req.url}`, 403));
    const report = await createJoobleSource({ apiKey: JOOBLE_KEY, searches: [{ keywords: 'a' }, { keywords: 'b' }] }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(1);
    expect(report.errors[0]).toMatchObject({ kind: 'auth', status: 403 });
    expect(JSON.stringify(report)).not.toContain(JOOBLE_KEY);
  });

  it('timeouts are reported per search and redact the key from the message', async () => {
    const http = new FakeHttpClient((req) => {
      const e = new Error(`request to ${req.url} timed out (key ${JOOBLE_KEY})`);
      e.name = 'TimeoutError';
      throw e;
    });
    const report = await createJoobleSource({ apiKey: JOOBLE_KEY, searches: [{ keywords: 'a' }, { keywords: 'b' }] }).fetchWithReport(makeCtx(http));
    expect(report.errors.map((e) => e.kind)).toEqual(['timeout', 'timeout']);
    expect(JSON.stringify(report.errors)).not.toContain(JOOBLE_KEY);
  });

  it('rejects a malformed key without a request (no path injection)', async () => {
    const http = new FakeHttpClient(() => respond({ jobs: [] }));
    const report = await createJoobleSource({ apiKey: '../../admin?x=', searches: [{ keywords: 'a' }] }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(0);
    expect(report.errors[0]).toMatchObject({ kind: 'invalid_input' });
  });

  it('respects maxRequests', async () => {
    const http = new FakeHttpClient(() => respond({ totalCount: 1000, jobs: [{ id: Math.random(), title: 'x', link: 'https://jooble.org/desc/1' }] }));
    const report = await createJoobleSource({ apiKey: JOOBLE_KEY, searches: [{ keywords: 'a' }], resultsPerPage: 1, maxPagesPerSearch: 10, maxRequests: 4 }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(4);
    expect(report.budgetExhausted).toBe(true);
  });
});
