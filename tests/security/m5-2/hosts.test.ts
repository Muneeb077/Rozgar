/**
 * M5-2 host safety (SECURITY §4.9): only two fixed hosts join the default allowlist; Recruitee and
 * Workday hosts are built only from strictly validated slugs, so a slug that tries to escape can
 * never name another host; the per-run client allows exactly the run's board hosts; and the real
 * HttpClient still refuses every other host.
 */
import { describe, expect, it } from 'vitest';
import { boardApiHost, parseWorkdaySlug } from '../../../src/shared/contracts';
import { createHttpClient, DEFAULT_ALLOWED_HOSTS, HttpClientError } from '../../../src/main/net';
import { createRecruiteeSource, createSmartRecruitersSource, createWorkableSource, createWorkdaySource } from '../../../src/main/sources';
import { FakeHttpClient, makeCtx, respond } from '../../unit/sources/helpers';
import { fakeResolver, fakeTransport } from '../../helpers/fake-transport';

const RECRUITEE_HOST = /^[a-z0-9][a-z0-9-]{0,62}\.recruitee\.com$/;
const WORKDAY_HOST = /^[a-z0-9][a-z0-9-]{0,62}\.wd[1-9]\d{0,2}\.myworkdayjobs\.com$/;
const FIXED_HOSTS = new Set(['api.smartrecruiters.com', 'apply.workable.com']);

const ESCAPES = [
  'evil.com#',
  'evil.com',
  'evil.com/',
  'a.wd1.myworkdayjobs.com.evil',
  'a.wd1.myworkdayjobs.com',
  'ACME',
  'Acme.wd1.Careers',
  '..',
  '.',
  '%2e',
  '%2e%2e',
  'a/../b',
  'a@evil.com',
  'a:443',
  'a?x=1',
  'a\\b',
  'a b',
  'xn--80ak6aa92e.com',
  '127.0.0.1',
  '',
  '-a',
  'a'.repeat(101),
  'acme.wd0.careers',
  'acme.wd1000.careers',
  'acme.wd1.',
  'acme..wd1.careers',
];

describe('DEFAULT_ALLOWED_HOSTS (M5-2)', () => {
  it('adds the two fixed API hosts, no per-company host and no wildcard', () => {
    expect(DEFAULT_ALLOWED_HOSTS).toContain('api.smartrecruiters.com');
    expect(DEFAULT_ALLOWED_HOSTS).toContain('apply.workable.com');
    for (const h of DEFAULT_ALLOWED_HOSTS) {
      expect(h).not.toMatch(/[*]|recruitee\.com$|myworkdayjobs\.com$|linkedin/);
    }
  });
});

describe('per-company hosts come only from strict slugs', () => {
  it('boardApiHost never returns a host for an escaping slug', () => {
    for (const slug of ESCAPES) {
      expect(boardApiHost('recruitee', slug), `recruitee ${slug}`).toBeNull();
      expect(boardApiHost('workday', slug), `workday ${slug}`).toBeNull();
      expect(boardApiHost('workable', slug), `workable ${slug}`).toBeNull();
    }
    // Whatever the slug, a host is either refused or one label under the ATS's own domain.
    for (const slug of [...ESCAPES, 'localhost', 'www', 'api', 'acme', 'acme.wd1.x']) {
      const r = boardApiHost('recruitee', slug);
      if (r !== null) expect(r).toMatch(RECRUITEE_HOST);
      const w = boardApiHost('workday', slug);
      if (w !== null) expect(w).toMatch(WORKDAY_HOST);
    }
    expect(boardApiHost('recruitee', 'northwind')).toBe('northwind.recruitee.com');
    expect(boardApiHost('workday', 'acme.wd5.careers')).toBe('acme.wd5.myworkdayjobs.com');
    expect(parseWorkdaySlug('acme.wd5.careers', 'CAREERS')).toMatchObject({ host: 'acme.wd5.myworkdayjobs.com', site: 'CAREERS' });
    expect(parseWorkdaySlug('acme.wd5.careers', 'Other')).toBeNull();
    expect(parseWorkdaySlug('acme.wd5.careers', '../x')).toBeNull();
  });

  it('every adapter refuses escaping slugs before any request, and only ever calls its own hosts', async () => {
    const http = new FakeHttpClient((req) => {
      const host = new URL(req.url).hostname;
      if (host === 'api.smartrecruiters.com') return respond({ totalFound: 0, content: [] });
      if (host === 'apply.workable.com') return respond({ jobs: [] });
      if (host.endsWith('.recruitee.com')) return respond({ offers: [] });
      return respond({ total: 0, jobPostings: [] });
    });
    const boards = [...ESCAPES.map((slug) => ({ slug, ref: slug })), { slug: 'northwind', ref: 'Northwind' }];
    const wdBoards = [...ESCAPES.map((slug) => ({ slug, ref: 'Careers' })), { slug: 'acme.wd5.careers', ref: 'Careers' }];
    const ctx = makeCtx(http);
    const opts = { minIntervalMs: 0 };
    await createSmartRecruitersSource({ boards, ...opts }).fetchWithReport(ctx);
    await createWorkableSource({ boards, ...opts }).fetchWithReport(ctx);
    await createRecruiteeSource({ boards, ...opts }).fetchWithReport(ctx);
    await createWorkdaySource({ boards: wdBoards, ...opts }).fetchWithReport(ctx);
    const hosts = new Set(http.requests.map((r) => new URL(r.url).hostname));
    for (const h of ['acme.wd5.myworkdayjobs.com', 'api.smartrecruiters.com', 'apply.workable.com', 'northwind.recruitee.com']) expect(hosts).toContain(h);
    // Upper-case slugs are the same board in lower case; nothing ever leaves the ATS's own domains.
    for (const h of hosts) expect(FIXED_HOSTS.has(h) || RECRUITEE_HOST.test(h) || WORKDAY_HOST.test(h), h).toBe(true);
    expect([...hosts].filter((h) => h.endsWith('.recruitee.com')).sort()).toEqual(['acme.recruitee.com', 'northwind.recruitee.com']);
    // `Acme.wd1.Careers` is the valid board `acme.wd1.careers` in upper case.
    expect([...hosts].filter((h) => h.endsWith('.myworkdayjobs.com')).sort()).toEqual(['acme.wd1.myworkdayjobs.com', 'acme.wd5.myworkdayjobs.com']);
    for (const r of http.requests) {
      const u = new URL(r.url);
      expect(u.protocol).toBe('https:');
      expect(u.port).toBe('');
      expect(u.username + u.password).toBe('');
    }
  });

  it('SmartRecruiters / Workable path segments are encoded, never interpreted', async () => {
    const http = new FakeHttpClient(() => respond({ totalFound: 0, content: [] }));
    // `BoardRefSchema`-style refs only: anything else is refused outright.
    const report = await createSmartRecruitersSource({ boards: [{ slug: 'a', ref: '../../v2/admin' }], minIntervalMs: 0 }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(0);
    expect(report.errors[0]?.kind).toBe('invalid_input');
  });
});

describe('the real HttpClient with per-run board hosts', () => {
  it('allows exactly the hosts added for the run and refuses look-alikes', async () => {
    const t = fakeTransport({
      'northwind.recruitee.com/api/offers/': { status: 200, headers: { 'content-type': 'application/json' }, body: '{"offers":[]}' },
    });
    const resolver = fakeResolver({
      'northwind.recruitee.com': '104.18.2.2',
      'evil.recruitee.com': '104.18.2.3',
      'northwind.recruitee.com.evil.com': '104.18.2.4',
      'acme.wd5.myworkdayjobs.com': '104.18.2.5',
    });
    const base = createHttpClient({ version: '0.0.0-test', resolver, transport: t.transport });
    const host = boardApiHost('recruitee', 'northwind')!;
    const run = base.withAllowedHosts([host]);
    expect((await run.getJson('https://northwind.recruitee.com/api/offers/')).status).toBe(200);
    for (const url of ['https://evil.recruitee.com/api/offers/', 'https://northwind.recruitee.com.evil.com/api/offers/', 'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/x/jobs']) {
      await expect(run.getJson(url)).rejects.toBeInstanceOf(HttpClientError);
    }
    // The base client (and so the next run) never learned the host.
    await expect(base.getJson('https://northwind.recruitee.com/api/offers/')).rejects.toBeInstanceOf(HttpClientError);
    // A wildcard can never be added.
    expect(() => base.withAllowedHosts(['*.recruitee.com'])).toThrow();
  });
});
