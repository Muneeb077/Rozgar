/**
 * M5 Tester B — hostile JSON from the four new board APIs (SmartRecruiters, Workable, Recruitee,
 * Workday): lying totals, wrong types, oversize fields, off-site URLs and HTML descriptions.
 * A scripted `HttpClient` answers every request; no network.
 */
import { describe, expect, it } from 'vitest';
import type { HttpClient, HttpResponse, Job, RawJob, SourceContext } from '../../../src/shared/contracts';
import {
  createRecruiteeSource,
  createSmartRecruitersSource,
  createWorkdaySource,
  normalizeRecruitee,
  normalizeSmartRecruiters,
  normalizeWorkable,
  normalizeWorkday,
} from '../../../src/main/sources';
import { srDetail, srPosting, wdPosting } from '../../unit/m5-2/helpers';

type Handler = (method: string, url: string, body: unknown) => unknown;

function scripted(handler: Handler) {
  const calls: Array<{ method: string; url: string }> = [];
  const reply = (method: string, url: string, body: unknown): Promise<HttpResponse<unknown>> => {
    calls.push({ method, url });
    const r = handler(method, url, body);
    if (r !== null && typeof r === 'object' && 'status' in r && 'body' in r) return Promise.resolve({ headers: {}, ...(r as { status: number; body: unknown }) });
    return Promise.resolve({ status: 200, headers: {}, body: r });
  };
  const http: HttpClient = {
    getJson: (url) => reply('GET', url, undefined),
    postJson: (url, body) => reply('POST', url, body),
    postForm: () => Promise.reject(new Error('unused')),
    getText: () => Promise.reject(new Error('unused')),
  };
  const ctx: SourceContext = { http, now: () => new Date('2026-12-08T12:00:00Z'), signal: new AbortController().signal };
  return { calls, ctx };
}

const noSleep = { sleep: () => Promise.resolve() };
const board = (slug: string, ref: string | null = null) => ({ board: { slug, ref, companyName: 'Acme', apiCompanyName: null } });
const raw = (source: string, slug: string, posting: unknown, extra: Record<string, unknown> = {}, ref: string | null = null): RawJob =>
  ({ source, externalId: 'x1', boardSlug: slug, fetchedAt: '2026-12-08T00:00:00.000Z', payload: { ...board(slug, ref), posting, ...extra } }) as unknown as RawJob;

const hostOf = (u: string | null | undefined) => (u ? new URL(u).hostname : null);

describe('lying totals and endless paging stop at the caps', () => {
  it('SmartRecruiters: totalFound = 10,000,000 with full pages stops at 1,000 postings (10 requests)', async () => {
    let n = 0;
    const { calls, ctx } = scripted((_m, url) => {
      if (!url.includes('/postings?')) return srDetail('x');
      const off = Number(new URL(url).searchParams.get('offset'));
      return { offset: off, limit: 100, totalFound: 10_000_000, content: Array.from({ length: 100 }, () => srPosting(`p${n++}`)) };
    });
    const report = await createSmartRecruitersSource({ boards: [{ slug: 'acme', ref: 'Acme', companyName: 'Acme' }], maxDetailsPerBoard: 0, ...noSleep }).fetchWithReport(ctx);
    expect(calls.filter((c) => c.url.includes('/postings?'))).toHaveLength(10);
    expect(report.targets[0]!.postings).toBe(1000);
  });

  it('Workday: the same 20 postings on every page (offset ignored) stop after 50 pages', async () => {
    const { calls, ctx } = scripted((m) => (m === 'POST' ? { total: 999_999, jobPostings: Array.from({ length: 20 }, (_, i) => wdPosting(i)) } : { status: 404, body: null }));
    const report = await createWorkdaySource({ boards: [{ slug: 'acme.wd1.ext', ref: 'Ext', companyName: 'Acme' }], maxDetailsPerBoard: 0, ...noSleep }).fetchWithReport(ctx);
    expect(calls.filter((c) => c.method === 'POST').length).toBeLessThanOrEqual(50);
    expect(report.targets[0]!.postings).toBe(20);
  });

  it('wrong types (total as string / negative / NaN, postings as object) never loop or throw', async () => {
    for (const body of [{ total: '9999', jobPostings: [wdPosting(1)] }, { total: -1, jobPostings: {} }, { total: Number.NaN, jobPostings: null }, 'x', null, [1, 2]]) {
      const { calls, ctx } = scripted(() => body);
      const report = await createWorkdaySource({ boards: [{ slug: 'acme.wd1.ext', ref: 'Ext', companyName: 'Acme' }], maxDetailsPerBoard: 0, ...noSleep }).fetchWithReport(ctx);
      expect(calls.length).toBeLessThanOrEqual(1);
      expect(Array.isArray(report.jobs)).toBe(true);
    }
  });
});

describe('detail-request caps hold', () => {
  it('per board (60) and per run (shared budget) across SmartRecruiters and Workday', async () => {
    const budget = { remaining: 70 };
    const sr = scripted((_m, url) => {
      if (url.includes('/postings?')) {
        const off = Number(new URL(url).searchParams.get('offset'));
        return { offset: off, limit: 100, totalFound: 300, content: Array.from({ length: off < 300 ? 100 : 0 }, (_, i) => srPosting(`s${off + i}`)) };
      }
      return srDetail('x');
    });
    await createSmartRecruitersSource({ boards: [{ slug: 'acme', ref: 'Acme', companyName: 'Acme' }], detailBudget: budget, ...noSleep }).fetchWithReport(sr.ctx);
    expect(sr.calls.filter((c) => !c.url.includes('/postings?'))).toHaveLength(60);
    const wd = scripted((m) => (m === 'POST' ? { total: 40, jobPostings: Array.from({ length: 20 }, (_, i) => wdPosting(`${Math.random()}`.slice(2, 8) + i)) } : { jobPostingInfo: { jobDescription: '<p>x</p>' } }));
    await createWorkdaySource({ boards: [{ slug: 'acme.wd1.ext', ref: 'Ext', companyName: 'Acme' }], detailBudget: budget, ...noSleep }).fetchWithReport(wd.ctx);
    expect(wd.calls.filter((c) => c.method === 'GET')).toHaveLength(10);
    expect(budget.remaining).toBe(0);
  });

  it('Workday: a hostile externalPath never becomes a detail request off the board path', async () => {
    const paths = ['/job/../../wday/cxs/other/Site/jobs', '/job/%2e%2e/x', '/job/a%2fb', 'https://evil.example/job/x', '//evil.example/job/x', '/job/x?y=1', '/job/x#y', '/job/a\\b', '/jobx', '/job/\u0000'];
    const { calls, ctx } = scripted((m) => (m === 'POST' ? { total: paths.length, jobPostings: paths.map((p, i) => wdPosting(i, { externalPath: p })) } : { jobPostingInfo: {} }));
    await createWorkdaySource({ boards: [{ slug: 'acme.wd1.ext', ref: 'Ext', companyName: 'Acme' }], ...noSleep }).fetchWithReport(ctx);
    expect(calls.filter((c) => c.method === 'GET')).toEqual([]);
    expect(calls.every((c) => c.url.startsWith('https://acme.wd1.myworkdayjobs.com/wday/cxs/acme/Ext/'))).toBe(true);
  });
});

describe('posting and apply links never point off the board', () => {
  const EVIL = 'https://evil.example/phish';

  it('SmartRecruiters ignores off-site postingUrl / applyUrl', () => {
    const job = normalizeSmartRecruiters(raw('smartrecruiters', 'acme', srPosting('p1'), { detail: { ...srDetail('p1'), postingUrl: EVIL, applyUrl: EVIL } }, 'Acme'));
    expect([hostOf(job?.url), hostOf(job?.applyUrl)]).toEqual(['jobs.smartrecruiters.com', 'jobs.smartrecruiters.com']);
  });

  it('Workable ignores off-site url / shortlink / application_url (and another account)', () => {
    const job = normalizeWorkable(
      raw('workable', 'acme', { shortcode: 'ABC123', title: 'Software Developer', url: EVIL, shortlink: 'https://other.workable.com/j/x', application_url: EVIL, country: 'Canada', city: 'Toronto', state: 'Ontario' }),
    );
    expect(job).not.toBeNull();
    expect([hostOf(job?.url), hostOf(job?.applyUrl)]).toEqual(['apply.workable.com', 'apply.workable.com']);
  });

  it('Workday ignores an off-site externalUrl', () => {
    const job = normalizeWorkday(
      raw('workday', 'acme.wd1.ext', wdPosting(1), { detail: { jobPostingInfo: { jobDescription: '<p>x</p>', location: 'Calgary, AB', externalUrl: EVIL, country: { descriptor: 'Canada' } } } }, 'Ext'),
    );
    expect([hostOf(job?.url), hostOf(job?.applyUrl)]).toEqual(['acme.wd1.myworkdayjobs.com', 'acme.wd1.myworkdayjobs.com']);
  });

  // B5-B01: Recruitee takes `careers_url` / `careers_apply_url` from the API as-is (any https host), so a
  // hostile or compromised board makes Rozgar show and open an apply link on a foreign host.
  it('B5-B01: Recruitee ignores off-site careers_url / careers_apply_url', () => {
    const job = normalizeRecruitee(
      raw('recruitee', 'acme', { id: 1, slug: 'dev', title: 'Software Developer', status: 'published', description: '<p>x</p>', careers_url: EVIL, careers_apply_url: EVIL, location: 'Toronto, ON, Canada', country_code: 'CA' }),
    );
    expect(job).not.toBeNull();
    expect([hostOf(job?.url), hostOf(job?.applyUrl)]).toEqual(['acme.recruitee.com', 'acme.recruitee.com']);
  });
});

describe('hostile descriptions and fields', () => {
  const nasty = '<img src=x onerror=alert(1)><script>steal()</script><a href="javascript:alert(1)">Apply</a><iframe src="https://evil.example"></iframe><p>Real text</p>';
  const cases: Array<[string, () => Job | null]> = [
    ['smartrecruiters', () => normalizeSmartRecruiters(raw('smartrecruiters', 'acme', srPosting('p1'), { detail: srDetail('p1', nasty) }, 'Acme'))],
    ['workable', () => normalizeWorkable(raw('workable', 'acme', { shortcode: 'A1', title: 'Software Developer', description: nasty, country: 'Canada', city: 'Toronto' }))],
    ['recruitee', () => normalizeRecruitee(raw('recruitee', 'acme', { id: 1, slug: 'dev', title: 'Software Developer', description: nasty, requirements: nasty, location: 'Toronto, ON, Canada', country_code: 'CA' }))],
    ['workday', () => normalizeWorkday(raw('workday', 'acme.wd1.ext', wdPosting(1), { detail: { jobPostingInfo: { jobDescription: nasty, location: 'Calgary, AB', country: { descriptor: 'Canada' } } } }, 'Ext'))],
  ];
  for (const [name, make] of cases) {
    it(`${name}: HTML in the description goes through the existing text sanitising`, () => {
      const job = make();
      expect(job).not.toBeNull();
      expect(job!.description).toContain('Real text');
      expect(job!.description).not.toMatch(/<script|onerror|steal\(\)|javascript:|<iframe|<img/i);
    });
  }

  it('SmartRecruiters: HTML in a section title is sanitised too', () => {
    const job = normalizeSmartRecruiters(
      raw('smartrecruiters', 'acme', srPosting('p1'), { detail: { ...srDetail('p1'), jobAd: { sections: { jobDescription: { title: '<script>steal()</script>Title', text: '<p>Body</p>' } } } } }, 'Acme'),
    );
    expect(job!.description).not.toMatch(/<script|steal\(\)/);
  });

  it('oversize and wrong-typed fields drop the posting, not the board', async () => {
    const { ctx } = scripted(() => ({
      offers: [
        { id: 1, title: 'x'.repeat(5000), description: 'x' },
        { id: { evil: true }, title: 'Developer' },
        { id: 2, slug: 'dev-2', title: 'Software Developer', description: 'y'.repeat(3_000_000), location: 'Toronto, ON, Canada' },
        { id: 3, slug: 'dev-3', title: 'Software Developer', status: 'published', location: 'Toronto, ON, Canada', country_code: 'CA', description: '<p>ok</p>' },
        null,
        'junk',
      ],
    }));
    const src = createRecruiteeSource({ boards: [{ slug: 'acme', ref: null, companyName: 'Acme' }], ...noSleep });
    const report = await src.fetchWithReport(ctx);
    const jobs = report.jobs.map((r) => src.normalize(r)).filter((j): j is Job => j !== null);
    expect(jobs.map((j) => j.externalId)).toEqual(['3']);
  });
});
