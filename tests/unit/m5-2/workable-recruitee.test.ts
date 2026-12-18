/**
 * M5-2 Workable and Recruitee adapters on synthetic fixtures: one request per board (descriptions
 * included, no detail calls), bad ids skipped, hostile URLs replaced, HTML sanitised, Canada mapping,
 * French postings, 404 -> not_found, 429 -> Retry-After (Recruitee: that host only), pacing.
 */
import { describe, expect, it } from 'vitest';
import { JobSchema } from '../../../src/shared/contracts';
import { createRecruiteeSource, createWorkableSource, normalizeRawJob } from '../../../src/main/sources';
import { FakeHttpClient, makeCtx, respond } from '../sources/helpers';
import { m52Fixture } from './helpers';

const fast = { minIntervalMs: 0 };

describe('Workable', () => {
  const http = () => new FakeHttpClient(() => respond(m52Fixture('workable-account.json')));

  it('reads the widget account in one request and normalizes the jobs', async () => {
    const h = http();
    const report = await createWorkableSource({ boards: [{ slug: 'northwind' }], ...fast }).fetchWithReport(makeCtx(h));
    expect(h.requests).toEqual([expect.objectContaining({ method: 'getJson', url: 'https://apply.workable.com/api/v1/widget/accounts/northwind?details=true' })]);
    expect(report.targets[0]).toMatchObject({ outcome: 'ok', postings: 3, complete: true, listedIds: ['A1B2C3D4E5', 'F6G7H8J9K0', 'Z9Y8X7W6V5'] });
    expect(report.jobs).toHaveLength(3);

    const jobs = report.jobs.map((r) => normalizeRawJob(r));
    expect(jobs[2]).toBeNull(); // Austin, Texas: not in Canada
    const [fs, platform] = jobs;
    for (const j of [fs, platform]) expect(JobSchema.safeParse(j).success).toBe(true);
    expect(fs).toMatchObject({
      source: 'workable',
      atsType: 'workable',
      companyName: 'Northwind Labs', // no registry name: the account name from the API
      city: 'Vancouver',
      province: 'BC',
      url: 'https://apply.workable.com/j/A1B2C3D4E5',
      applyUrl: 'https://apply.workable.com/j/A1B2C3D4E5/apply',
      postedAt: '2026-11-18T00:00:00.000Z',
      roleFamily: 'tech',
    });
    expect(fs?.description).toContain('Work on React and Django.');
    expect(fs?.description).not.toMatch(/onerror|<img|<b>/);
    // A posting URL on a foreign host is never used: the board's own URL replaces it.
    expect(platform?.url).toBe('https://apply.workable.com/northwind/j/F6G7H8J9K0');
    expect(platform?.remote).toBe('remote_ca');
  });

  it('prefers the registry name and never makes detail requests', async () => {
    const h = http();
    const report = await createWorkableSource({ boards: [{ slug: 'northwind', companyName: 'Northwind (watchlist)' }], knownIds: { northwind: new Set(['A1B2C3D4E5']) }, ...fast }).fetchWithReport(makeCtx(h));
    expect(h.requests).toHaveLength(1);
    // Known ids are still returned: the list has the full posting, so the stored job is refreshed.
    expect(report.jobs.map((j) => j.externalId)).toContain('A1B2C3D4E5');
    expect(normalizeRawJob(report.jobs[0]!)?.companyName).toBe('Northwind (watchlist)');
  });

  it('404 or an error body -> not_found; a non-board body -> invalid_response; invalid slugs are refused', async () => {
    const notFound = await createWorkableSource({ boards: [{ slug: 'gone' }], ...fast }).fetchWithReport(makeCtx(new FakeHttpClient(() => respond({ error: 'Not found' }, 404))));
    expect(notFound.errors[0]).toMatchObject({ kind: 'not_found', target: 'gone' });
    const errorBody = await createWorkableSource({ boards: [{ slug: 'gone' }], ...fast }).fetchWithReport(makeCtx(new FakeHttpClient(() => respond({ error: 'Account not found' }))));
    expect(errorBody.errors[0]?.kind).toBe('not_found');
    const html = await createWorkableSource({ boards: [{ slug: 'odd' }], ...fast }).fetchWithReport(makeCtx(new FakeHttpClient(() => respond('<html>'))));
    expect(html.errors[0]?.kind).toBe('invalid_response');
    const h = http();
    const invalid = await createWorkableSource({ boards: [{ slug: 'has.dot' }, { slug: 'x_y' }], ...fast }).fetchWithReport(makeCtx(h));
    expect(h.requests).toHaveLength(0);
    expect(invalid.errors.map((e) => e.kind)).toEqual(['invalid_input', 'invalid_input']);
  });

  it('a huge or wrongly typed field drops only that posting', async () => {
    const body = {
      name: 'X',
      jobs: [
        { shortcode: 'OK1', title: 'Developer', country: 'Canada', city: 'Toronto', description: 'd' },
        { shortcode: 'BIG', title: 'y'.repeat(5000), country: 'Canada' },
        { shortcode: 'TYP', title: 'Dev', telecommuting: 'yes', country: 'Canada' },
      ],
    };
    const report = await createWorkableSource({ boards: [{ slug: 'x' }], ...fast }).fetchWithReport(makeCtx(new FakeHttpClient(() => respond(body))));
    expect(report.jobs.map((r) => normalizeRawJob(r)?.externalId ?? null)).toEqual(['OK1', null, null]);
  });
});

describe('Recruitee', () => {
  it('reads the offers of the company host and normalizes them', async () => {
    const h = new FakeHttpClient(() => respond(m52Fixture('recruitee-offers.json')));
    const report = await createRecruiteeSource({ boards: [{ slug: 'northwind', companyName: 'Northwind' }], ...fast }).fetchWithReport(makeCtx(h));
    expect(h.requests.map((r) => r.url)).toEqual(['https://northwind.recruitee.com/api/offers/']);
    // The closed offer is not listed.
    expect(report.targets[0]?.listedIds).toEqual(['1204001', '1204002']);
    const [dev, fr] = report.jobs.map((r) => normalizeRawJob(r));
    expect(dev).toMatchObject({
      source: 'recruitee',
      atsType: 'recruitee',
      companyName: 'Northwind',
      city: 'Halifax',
      province: 'NS',
      remote: 'hybrid',
      url: 'https://northwind.recruitee.com/o/senior-backend-developer',
      applyUrl: 'https://northwind.recruitee.com/o/senior-backend-developer/c/new',
      postedAt: '2026-11-25T10:00:00.000Z',
    });
    expect(dev?.description).toContain('Build Elixir and Go services.');
    expect(dev?.description).toContain('Postgres');
    expect(fr?.lang).toBe('fr');
    expect(fr?.province).toBe('QC');
  });

  it('a 429 stops only that company host; other hosts go on; Retry-After is kept', async () => {
    const h = new FakeHttpClient((req) =>
      req.url.startsWith('https://busy.') ? respond({}, 429, { 'retry-after': '30' }) : respond(m52Fixture('recruitee-offers.json')),
    );
    const report = await createRecruiteeSource({ boards: [{ slug: 'busy' }, { slug: 'northwind' }], concurrency: 1, ...fast }).fetchWithReport(makeCtx(h));
    expect(report.targets.map((t) => t.outcome)).toEqual(['failed', 'ok']);
    expect(report.errors).toEqual([expect.objectContaining({ kind: 'rate_limited', retryAfterSeconds: 30, target: 'busy' })]);
  });

  it('404 -> not_found; a slug that is not a DNS label is refused before any request', async () => {
    const h = new FakeHttpClient(() => respond({ error: 'not found' }, 404));
    const report = await createRecruiteeSource({ boards: [{ slug: 'gone' }, { slug: 'evil.com' }, { slug: 'a_b' }], ...fast }).fetchWithReport(makeCtx(h));
    expect(h.requests.map((r) => r.url)).toEqual(['https://gone.recruitee.com/api/offers/']);
    expect(report.errors.map((e) => e.kind).sort()).toEqual(['invalid_input', 'invalid_input', 'not_found']);
  });
});
