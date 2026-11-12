import { describe, expect, it } from 'vitest';
import { JobSchema, type Job, type RawJob } from '../../../src/shared/contracts';
import {
  createAshbySource,
  createGreenhouseSource,
  createLeverSource,
  normalizeAshby,
  normalizeGreenhouse,
  normalizeLever,
  type ReportingJobSource,
} from '../../../src/main/sources';
import { FakeHttpClient, fixtureJson, makeCtx, respond, routes, timeoutError, type FakeRequest } from './helpers';

function recordedClient() {
  return new FakeHttpClient(
    routes([
      ['/v1/boards/ada18/jobs', respond(fixtureJson('recorded/greenhouse-ada18.json'), 200, { etag: 'W/"ada-1"' })],
      ['/v1/boards/hootsuite/jobs', respond(fixtureJson('recorded/greenhouse-hootsuite.json'))],
      ['/v1/boards/geotab/jobs', respond(fixtureJson('recorded/greenhouse-geotab.json'))],
      ['/v1/boards/contosoapps/jobs', respond(fixtureJson('synthetic/greenhouse-hostile.json'))],
      ['/v0/postings/pointclickcare', respond(fixtureJson('recorded/lever-pointclickcare.json'))],
      ['/v0/postings/fullscript', respond(fixtureJson('recorded/lever-fullscript.json'))],
      ['/v0/postings/waveapps', respond(fixtureJson('recorded/lever-waveapps.json'))],
      ['/v0/postings/d2l', respond(fixtureJson('recorded/lever-d2l.json'))],
      ['/job-board/wealthsimple', respond(fixtureJson('recorded/ashby-wealthsimple.json'))],
      ['/job-board/cohere', respond(fixtureJson('recorded/ashby-cohere.json'))],
      ['/job-board/1password', respond(fixtureJson('recorded/ashby-1password.json'))],
    ]),
  );
}

async function fetchAndNormalize(source: ReportingJobSource, http: FakeHttpClient) {
  const report = await source.fetchWithReport(makeCtx(http));
  const jobs = report.jobs.map((r) => source.normalize(r)).filter((j): j is Job => j !== null);
  return { report, jobs };
}

const byTitle = (jobs: Job[], prefix: string) => {
  const j = jobs.find((x) => x.title.startsWith(prefix));
  if (!j) throw new Error(`no job ${prefix}`);
  return j;
};

describe('Greenhouse adapter (recorded fixtures)', () => {
  it('fetches each board once with the documented URL and normalizes Canadian postings', async () => {
    const http = recordedClient();
    const source = createGreenhouseSource({ slugs: ['ada18', { slug: 'Hootsuite', companyName: 'Hootsuite' }, 'geotab'] });
    const { report, jobs } = await fetchAndNormalize(source, http);

    expect(http.requests.map((r) => r.url)).toEqual([
      'https://boards-api.greenhouse.io/v1/boards/ada18/jobs?content=true',
      'https://boards-api.greenhouse.io/v1/boards/hootsuite/jobs?content=true',
      'https://boards-api.greenhouse.io/v1/boards/geotab/jobs?content=true',
    ]);
    expect(report.errors).toEqual([]);
    expect(report.targets.map((t) => [t.target, t.outcome, t.postings])).toEqual([
      ['ada18', 'ok', 3],
      ['hootsuite', 'ok', 5],
      ['geotab', 'ok', 4],
    ]);
    expect(report.targets[0]?.validators).toEqual({ etag: 'W/"ada-1"' });
    for (const j of jobs) expect(JobSchema.safeParse(j).success).toBe(true);

    const titles = jobs.map((j) => j.title);
    // UK, Tokyo, Mexico City and Remote - US postings are dropped.
    expect(titles).not.toContain('Customer Solutions Consultant, Ada Accelerate');
    expect(titles.some((t) => t.startsWith('Senior Account Manager (Japanese'))).toBe(false);
    expect(titles).not.toContain('Field Hardware Engineer');
    expect(jobs).toHaveLength(8);

    const ada = byTitle(jobs, 'Account Manager, Ada Accelerate');
    expect(ada).toMatchObject({
      source: 'greenhouse',
      externalId: '5248458007',
      atsType: 'greenhouse',
      boardSlug: 'ada18',
      companyName: 'Ada',
      url: 'https://job-boards.greenhouse.io/ada18/jobs/5248458007',
      applyUrl: 'https://job-boards.greenhouse.io/ada18/jobs/5248458007',
      applyEmail: null,
      remote: 'remote_ca',
      roleFamily: 'sales',
      lang: 'en',
      postedAt: '2026-09-25T11:19:33.000Z',
    });
    expect(ada.description).toContain('Ada is an AI customer service company');
    expect(ada.description).not.toMatch(/<|&lt;/);

    expect(byTitle(jobs, 'Co-op/Intern, Software Development')).toMatchObject({ level: 'intern', roleFamily: 'tech', city: 'Vancouver', province: 'BC' });
    expect(byTitle(jobs, 'Junior Software Developer')).toMatchObject({ level: 'junior', city: 'Toronto', province: 'ON' });
    expect(byTitle(jobs, 'Lead Software Developer')).toMatchObject({ level: 'senior', city: 'Oakville', province: 'ON' });
  });

  it('handles the hostile fixture: scripts stripped, invalid and US-only postings dropped', async () => {
    const http = recordedClient();
    const { report, jobs } = await fetchAndNormalize(createGreenhouseSource({ slugs: ['contosoapps'] }), http);
    // Postings without an id and non-objects never become RawJobs.
    expect(report.jobs.map((r) => r.externalId)).toEqual(['9000001', '9000002', '9000003', '9000004', '9000005', '9000006', '9000007', '9000008']);
    expect(jobs.map((j) => j.externalId)).toEqual(['9000001', '9000007', '9000008']);

    const eng = jobs[0];
    expect(eng?.title).toBe('Software Engineer');
    expect(eng?.description).toBe('Build things.\n\nClick here\n\nWe use TypeScript & Node.');
    expect(eng?.url).toBe('https://job-boards.greenhouse.io/contosoapps/jobs/9000001');

    const fr = jobs[1];
    expect(fr).toMatchObject({ lang: 'fr', city: 'Montréal', province: 'QC', remote: 'hybrid', roleFamily: 'tech', level: 'senior' });

    const qa = jobs[2];
    // http is upgraded; offices fill a missing location; a garbage date becomes null.
    expect(qa).toMatchObject({ url: 'https://job-boards.greenhouse.io/contosoapps/jobs/9000008', city: 'Halifax', province: 'NS', postedAt: null });
    for (const j of jobs) {
      expect(j.description).not.toMatch(/<[a-z/!]/i);
      expect(j.description).not.toMatch(/alert|evil\.example|display:none/);
    }
  });

  it('caps a huge description and still produces a valid Job', () => {
    const raw: RawJob = {
      source: 'greenhouse',
      externalId: '1',
      boardSlug: 'big',
      fetchedAt: '2026-11-10T00:00:00.000Z',
      payload: {
        board: { slug: 'big', companyName: 'Big Co' },
        posting: {
          id: 1,
          title: 'Software Developer',
          absolute_url: 'https://job-boards.greenhouse.io/big/jobs/1',
          location: { name: 'Toronto, ON' },
          content: '&lt;p&gt;' + 'We build software for you. '.repeat(60_000) + '&lt;/p&gt;',
        },
      },
    };
    const job = normalizeGreenhouse(raw);
    expect(job).not.toBeNull();
    expect(job!.description.length).toBeLessThanOrEqual(100_000);
    expect(JobSchema.safeParse(job).success).toBe(true);
  });

  it('normalize rejects malformed payloads and other sources', () => {
    const base = { externalId: '1', boardSlug: 'x', fetchedAt: '2026-11-10T00:00:00.000Z' };
    expect(normalizeGreenhouse({ ...base, source: 'lever', payload: {} })).toBeNull();
    expect(normalizeGreenhouse({ ...base, source: 'greenhouse', payload: null })).toBeNull();
    expect(normalizeGreenhouse({ ...base, source: 'greenhouse', payload: { board: { slug: 'x', companyName: null }, posting: 42 } })).toBeNull();
    expect(normalizeGreenhouse({ ...base, source: 'greenhouse', payload: { board: { slug: 'BAD SLUG!', companyName: null }, posting: {} } })).toBeNull();
  });
});

describe('Lever adapter (recorded fixtures)', () => {
  it('normalizes postings using country/workplaceType hints and drops US postings', async () => {
    const http = recordedClient();
    const source = createLeverSource({
      slugs: [
        { slug: 'pointclickcare', companyName: 'PointClickCare' },
        { slug: 'fullscript', companyName: 'Fullscript' },
        { slug: 'waveapps', companyName: 'Wave' },
        { slug: 'd2l', companyName: 'D2L' },
      ],
    });
    const { report, jobs } = await fetchAndNormalize(source, http);
    expect(http.requests[0]?.url).toBe('https://api.lever.co/v0/postings/pointclickcare?mode=json');
    expect(report.errors).toEqual([]);
    expect(report.jobs).toHaveLength(12);
    for (const j of jobs) expect(JobSchema.safeParse(j).success).toBe(true);

    const titles = jobs.map((j) => j.title);
    expect(titles).not.toContain('(US) Principal ML System Engineer');
    expect(titles).not.toContain('Intermediate AI-Enabled DevOps Engineer'); // Salt Lake City, UT
    expect(titles.some((t) => t.startsWith('Warehouse Associate'))).toBe(false); // Ashland, VA
    // D2L's San Francisco, CA posting: CA is California, and Lever says country US.
    expect(jobs.some((j) => j.companyName === 'D2L')).toBe(false);

    const ml = byTitle(jobs, '(Canada) Principal ML System Engineer');
    expect(ml).toMatchObject({ companyName: 'PointClickCare', city: 'Mississauga', province: 'ON', remote: 'remote_ca', level: 'senior', roleFamily: 'tech', lang: 'en' });
    expect(ml.applyUrl).toMatch(/^https:\/\/jobs\.lever\.co\/pointclickcare\/.+\/apply$/);
    expect(ml.postedAt).toBe('2026-08-13T04:28:39.518Z');
    expect(byTitle(jobs, 'General Accountant')).toMatchObject({ remote: 'hybrid', roleFamily: 'business_other' });
    expect(byTitle(jobs, 'Machine Learning Engineer')).toMatchObject({ companyName: 'Wave', remote: 'remote_ca', city: null });
    expect(byTitle(jobs, 'Senior Technical Writer')).toMatchObject({ city: 'Ottawa', province: 'ON', remote: 'hybrid' });
  });

  it('includes lists and additional sections in the description', () => {
    const job = normalizeLever({
      source: 'lever',
      externalId: 'abc',
      boardSlug: 'contoso',
      fetchedAt: '2026-11-10T00:00:00.000Z',
      payload: {
        board: { slug: 'contoso', companyName: null },
        posting: {
          id: 'abc',
          text: 'Backend Developer',
          hostedUrl: 'https://jobs.lever.co/contoso/abc',
          categories: { location: 'Toronto, ON', department: 'Engineering' },
          description: '<div>Intro</div>',
          lists: [{ text: 'Requirements', content: '<li>Go</li><li>SQL</li>' }],
          additional: '<div>Benefits</div>',
          createdAt: 1762780800000,
        },
      },
    });
    expect(job).toMatchObject({ companyName: 'Contoso', applyUrl: 'https://jobs.lever.co/contoso/abc' });
    expect(job?.description).toBe('Intro\n\nRequirements\n\n- Go\n- SQL\n\nBenefits');
  });
});

describe('Ashby adapter (recorded fixtures)', () => {
  it('normalizes postings, detects French, keeps Canadian secondary locations', async () => {
    const http = recordedClient();
    const source = createAshbySource({
      slugs: [
        { slug: 'wealthsimple', companyName: 'Wealthsimple' },
        { slug: 'cohere', companyName: 'Cohere' },
        { slug: '1password', companyName: '1Password' },
      ],
    });
    const { report, jobs } = await fetchAndNormalize(source, http);
    expect(http.requests[0]?.url).toBe('https://api.ashbyhq.com/posting-api/job-board/wealthsimple');
    expect(report.errors).toEqual([]);
    expect(report.jobs).toHaveLength(14);
    for (const j of jobs) expect(JobSchema.safeParse(j).success).toBe(true);

    const titles = jobs.map((j) => j.title);
    expect(titles).not.toContain('Staff/Senior Product Designer, Growth'); // Remote (US)
    expect(titles).not.toContain('Solutions Architect - Public Sector'); // Washington, DC
    expect(titles).not.toContain('Account Executive, SMB - Austin');

    const french = jobs.filter((j) => j.title.startsWith('Agent(e)'));
    expect(french).toHaveLength(2);
    for (const j of french) expect(j.lang).toBe('fr');
    expect(byTitle(jobs, '(Bilingual) Senior Advisor').lang).toBe('en');
    expect(byTitle(jobs, 'Agent(e), Opérations de l\'expérience client - Toronto')).toMatchObject({ city: 'Toronto', province: 'ON', remote: 'hybrid' });

    // Primary London (UK address), secondary Toronto: kept as a Toronto posting.
    expect(byTitle(jobs, 'Member of Technical Staff, Modeling')).toMatchObject({ city: 'Toronto', province: 'ON', remote: 'remote_ca' });
    expect(byTitle(jobs, 'Principal Engineer, Product Engineering')).toMatchObject({ remote: 'remote_ca', level: 'senior' });
    expect(byTitle(jobs, 'Senior Workplace Technology Engineer')).toMatchObject({ remote: 'onsite', city: 'Toronto' });
    const treasury = byTitle(jobs, 'Manager, Treasury Cash');
    expect(treasury.applyUrl).toBe('https://jobs.ashbyhq.com/wealthsimple/a3468f20-38fb-45cd-9ec7-2937b00d9815/application');
    expect(treasury.externalId).toBe('a3468f20-38fb-45cd-9ec7-2937b00d9815');
  });

  it('skips unlisted postings and falls back to the jobUrl id', async () => {
    const http = new FakeHttpClient(
      routes([
        [
          '/job-board/contoso',
          respond({
            jobs: [
              { title: 'Hidden', jobUrl: 'https://jobs.ashbyhq.com/contoso/u1', isListed: false, location: 'Toronto' },
              { title: 'Developer', jobUrl: 'https://jobs.ashbyhq.com/contoso/u2', location: 'Toronto' },
            ],
          }),
        ],
      ]),
    );
    const source = createAshbySource({ slugs: ['contoso'] });
    const report = await source.fetchWithReport(makeCtx(http));
    expect(report.jobs.map((r) => r.externalId)).toEqual(['u2']);
    expect(normalizeAshby(report.jobs[0]!)).toMatchObject({ title: 'Developer', city: 'Toronto' });
  });
});

describe('board adapters: HTTP status handling and error isolation', () => {
  const ghBody = (id: number) => ({
    jobs: [{ id, title: 'Developer', absolute_url: `https://job-boards.greenhouse.io/b/jobs/${id}`, location: { name: 'Toronto, ON' } }],
  });

  it('sends stored validators and treats 304 as not modified', async () => {
    const http = new FakeHttpClient(
      routes([
        ['/boards/fresh/', respond(null, 304, { etag: 'W/"v2"' })],
        ['/boards/stale/', respond(ghBody(1), 200, { etag: 'W/"s2"', 'last-modified': 'Mon, 09 Nov 2026 10:00:00 GMT' })],
      ]),
    );
    const source = createGreenhouseSource({
      slugs: ['fresh', 'stale'],
      validators: { fresh: { etag: 'W/"v1"', lastModified: 'Sun, 08 Nov 2026 10:00:00 GMT' } },
    });
    const report = await source.fetchWithReport(makeCtx(http));
    expect(http.requests[0]?.options?.headers).toMatchObject({ 'if-none-match': 'W/"v1"', 'if-modified-since': 'Sun, 08 Nov 2026 10:00:00 GMT' });
    expect(http.requests[1]?.options?.headers?.['if-none-match']).toBeUndefined();
    expect(report.targets).toEqual([
      { target: 'fresh', outcome: 'not_modified', postings: 0, requests: 1, validators: { etag: 'W/"v2"' } },
      { target: 'stale', outcome: 'ok', postings: 1, requests: 1, validators: { etag: 'W/"s2"', lastModified: 'Mon, 09 Nov 2026 10:00:00 GMT' } },
    ]);
    expect(report.errors).toEqual([]);
  });

  it('one bad board never fails the fetch: 404, 5xx, timeout, network error, bad shape', async () => {
    const http = new FakeHttpClient(
      routes([
        ['/boards/gone/', respond({ status: 404, error: 'Job not found' }, 404)],
        ['/boards/broken/', respond('<html>oops</html>', 503)],
        [
          '/boards/slow/',
          () => {
            throw timeoutError();
          },
        ],
        [
          '/boards/offline/',
          () => {
            throw Object.assign(new Error('getaddrinfo ENOTFOUND boards-api.greenhouse.io'), { code: 'ENOTFOUND' });
          },
        ],
        ['/boards/weird/', respond({ unexpected: true })],
        ['/boards/good/', respond(ghBody(7))],
      ]),
    );
    const source = createGreenhouseSource({ slugs: ['gone', 'broken', 'slow', 'offline', 'weird', 'good'], concurrency: 1 });
    const report = await source.fetchWithReport(makeCtx(http));
    expect(report.jobs.map((j) => j.externalId)).toEqual(['7']);
    expect(report.errors.map((e) => [e.target, e.kind, e.status, e.retryable])).toEqual([
      ['gone', 'not_found', 404, false],
      ['broken', 'server', 503, true],
      ['slow', 'timeout', null, true],
      ['offline', 'network', null, true],
      ['weird', 'invalid_response', 200, true],
    ]);
    expect(report.targets.map((t) => t.outcome)).toEqual(['failed', 'failed', 'failed', 'failed', 'failed', 'ok']);
    // `fetchJobs` (the frozen contract) resolves with the good board's postings.
    expect((await source.fetchJobs(makeCtx(http))).map((j) => j.externalId)).toEqual(['7']);
  });

  it('429 stops the source for the run, with Retry-After, and skips the remaining boards', async () => {
    const http = new FakeHttpClient(
      routes([
        ['/postings/one', respond([{ id: 'a', text: 'Dev', hostedUrl: 'https://jobs.lever.co/one/a', categories: { location: 'Toronto' } }])],
        ['/postings/two', respond({ message: 'slow down' }, 429, { 'retry-after': '120' })],
        ['/postings/', respond([])],
      ]),
    );
    const source = createLeverSource({ slugs: ['one', 'two', 'three', 'four'], concurrency: 1 });
    const report = await source.fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(2);
    expect(report.errors).toEqual([
      { source: 'lever', target: 'two', kind: 'rate_limited', status: 429, retryAfterSeconds: 120, retryable: true, message: 'HTTP 429: rate limited' },
    ]);
    expect(report.targets.map((t) => [t.target, t.outcome])).toEqual([
      ['one', 'ok'],
      ['two', 'failed'],
      ['three', 'skipped'],
      ['four', 'skipped'],
    ]);
    expect(report.jobs).toHaveLength(1);
  });

  it('parses an HTTP-date Retry-After', async () => {
    const http = new FakeHttpClient(routes([['/job-board/x', respond(null, 429, { 'retry-after': 'Tue, 10 Nov 2026 12:05:00 GMT' })]]));
    const report = await createAshbySource({ slugs: ['x'] }).fetchWithReport(makeCtx(http));
    expect(report.errors[0]?.retryAfterSeconds).toBe(300);
  });

  it('invalid and duplicate slugs are reported without any request', async () => {
    const http = new FakeHttpClient(routes([['/boards/acme/', respond(ghBody(1))]]));
    const source = createGreenhouseSource({ slugs: ['acme', 'ACME', ' acme ', '../etc', 'a/b', '', 'x'.repeat(101), { slug: 'bad slug' }] });
    const report = await source.fetchWithReport(makeCtx(http));
    expect(http.requests.map((r) => r.url)).toEqual(['https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true']);
    expect(report.errors.map((e) => e.kind)).toEqual(['invalid_input', 'invalid_input', 'invalid_input', 'invalid_input', 'invalid_input']);
    for (const e of report.errors) expect(e.target).not.toMatch(/[/<>]/);
  });

  it('cancellation stops new requests and marks the report cancelled', async () => {
    const controller = new AbortController();
    const http = new FakeHttpClient((req: FakeRequest) => {
      if (req.url.includes('/boards/b1/')) controller.abort();
      return respond(ghBody(1));
    });
    const report = await createGreenhouseSource({ slugs: ['b1', 'b2', 'b3'], concurrency: 1 }).fetchWithReport(makeCtx(http, controller.signal));
    expect(http.requests).toHaveLength(1);
    expect(report.cancelled).toBe(true);
    expect(report.targets.map((t) => t.outcome)).toEqual(['ok', 'skipped', 'skipped']);
    expect(report.errors).toEqual([]);
  });

  it('a request rejected by cancellation is not reported as an error', async () => {
    const controller = new AbortController();
    const http = new FakeHttpClient(() => {
      controller.abort();
      throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    });
    const report = await createGreenhouseSource({ slugs: ['b1'] }).fetchWithReport(makeCtx(http, controller.signal));
    expect(report.cancelled).toBe(true);
    expect(report.errors).toEqual([]);
  });

  it('respects the concurrency limit and passes signal + timeout to the client', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const http = new FakeHttpClient(async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return respond({ jobs: [] });
    });
    const ctx = makeCtx(http);
    const slugs = Array.from({ length: 12 }, (_, i) => `board${i}`);
    const report = await createGreenhouseSource({ slugs, concurrency: 3, timeoutMs: 5000 }).fetchWithReport(ctx);
    expect(maxInFlight).toBe(3);
    expect(report.targets.every((t) => t.outcome === 'ok')).toBe(true);
    expect(http.requests[0]?.options?.signal).toBe(ctx.signal);
    expect(http.requests[0]?.options?.timeoutMs).toBe(5000);
  });

  it('caps postings per board and de-duplicates ids', async () => {
    const jobs = Array.from({ length: 50 }, (_, i) => ({ id: i % 10, title: 'Dev', absolute_url: `https://job-boards.greenhouse.io/b/jobs/${i}` }));
    const http = new FakeHttpClient(routes([['/boards/b/', respond({ jobs })]]));
    const report = await createGreenhouseSource({ slugs: ['b'], maxPostingsPerBoard: 25 }).fetchWithReport(makeCtx(http));
    expect(report.jobs).toHaveLength(10);
  });
});
