import { describe, expect, it } from 'vitest';
import { IngestError, fetchPortfolioCandidates, parsePortfolioHtml } from '../../../src/main/ingest';
import { ContentItemSchema } from '../../../src/shared/contracts/content';
import type { FakeReply, FakeRoute } from '../../helpers/fake-transport';
import { PORTFOLIO_HOST, fixture, html, testClient } from './helpers';

const ORIGIN = `https://${PORTFOLIO_HOST}`;

function site(overrides: Record<string, FakeRoute | FakeReply> = {}) {
  return testClient(
    {
      [`${PORTFOLIO_HOST}/robots.txt`]: { status: 200, headers: { 'content-type': 'text/plain' }, body: fixture('portfolio/robots.txt') },
      [`${PORTFOLIO_HOST}/`]: html(fixture('portfolio/index.html')),
      [`${PORTFOLIO_HOST}/projects/weather.html`]: html(fixture('portfolio/weather.html')),
      [`${PORTFOLIO_HOST}/private/notes.html`]: html('<h2>Private</h2><p>Robots disallow this page so it must never be fetched.</p>'),
      ...overrides,
    },
    [PORTFOLIO_HOST],
  );
}

async function rejects(p: Promise<unknown>): Promise<IngestError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(IngestError);
    return err as IngestError;
  }
  throw new Error('expected a rejection');
}

describe('fetchPortfolioCandidates', () => {
  it('extracts project-like sections from same-origin pages and honours robots.txt', async () => {
    const { http, requests } = site();
    const out = await fetchPortfolioCandidates(http, { url: `${ORIGIN}/` });

    expect(out.source).toBe('portfolio');
    const projects = out.items.filter((i) => i.parentId === null);
    expect(projects.map((i) => i.fields.title)).toEqual([
      'Weather Dashboard',
      'Budget & Expense Tracker',
      'Weather Dashboard – case study',
    ]);
    for (const item of out.items) expect(ContentItemSchema.safeParse(item).success).toBe(true);
    const [weather, budget, study] = projects;
    // B1-A05: each project's description is also its rendered summary bullet (at most 300 chars).
    expect(out.items.find((i) => i.parentId === weather!.id)).toMatchObject({
      id: `${weather!.id}.b1`,
      section: 'project',
      text: weather!.text,
      source: weather!.source,
    });
    expect(out.items.filter((i) => i.parentId !== null)).toHaveLength(3);
    expect(weather).toMatchObject({
      id: 'pf-portfolio-example-com-weather-dashboard',
      section: 'project',
      parentId: null,
      source: { kind: 'portfolio', ref: `${ORIGIN}/` },
      fields: { url: 'https://github.com/example/weather-dashboard' },
    });
    expect(weather!.text).toBe(
      'A React and TypeScript dashboard that shows hourly forecasts from a public weather API, with offline caching and accessible charts.',
    );
    expect(budget!.text).toContain('Handles 10k transactions in under a second');
    expect(budget!.fields.url).toBe(`${ORIGIN}/`);
    expect(study).toMatchObject({
      source: { kind: 'portfolio', ref: `${ORIGIN}/projects/weather.html` },
      fields: { url: 'https://weather.example.app/' },
    });

    const all = JSON.stringify(out.items);
    for (const banned of ['SCRIPT TEXT', 'STYLE TEXT', 'Injected', 'someone@example.com', 'Too short', 'Contact']) {
      expect(all).not.toContain(banned);
    }
    // Same origin only, never the robots-disallowed page, the PDF, mailto/javascript or other hosts.
    expect(requests.map((r) => r.url.pathname)).toEqual(['/robots.txt', '/', '/projects/weather.html']);
    expect(requests.every((r) => r.url.hostname === PORTFOLIO_HOST)).toBe(true);
    expect(out.warnings).toContain('Portfolio: skipped 1 page(s) that robots.txt disallows');
  });

  it('warns clearly on a JavaScript single-page-app shell instead of importing garbage', async () => {
    const { http } = site({ [`${PORTFOLIO_HOST}/`]: html(fixture('portfolio/spa-shell.html')) });
    const out = await fetchPortfolioCandidates(http, { url: `${ORIGIN}/` });
    expect(out.items).toEqual([]);
    expect(out.warnings.join('\n')).toMatch(/looks like a JavaScript single-page app.*text file instead/);
  });

  it('warns when a server-rendered page has no project-like sections', async () => {
    const body = `<p>${'Plain paragraph text without any heading at all. '.repeat(10)}</p>`;
    const { http } = site({ [`${PORTFOLIO_HOST}/`]: html(body) });
    const out = await fetchPortfolioCandidates(http, { url: `${ORIGIN}/` });
    expect(out.items).toEqual([]);
    expect(out.warnings.join('\n')).toContain('no project-like sections');
  });

  it('stays under the start path', async () => {
    const page = '<h2>Sub project</h2><p>Description long enough to count as a section of this portfolio.</p><a href="/other/">x</a><a href="/folio/b">b</a>';
    const { http, requests } = site({
      [`${PORTFOLIO_HOST}/folio`]: html(page),
      [`${PORTFOLIO_HOST}/folio/b`]: html('<p>b</p>'),
    });
    await fetchPortfolioCandidates(http, { url: `${ORIGIN}/folio` });
    expect(requests.map((r) => r.url.pathname)).toEqual(['/robots.txt', '/folio', '/folio/b']);
  });

  it('respects a robots.txt that disallows everything', async () => {
    const { http, requests } = site({
      [`${PORTFOLIO_HOST}/robots.txt`]: { status: 200, body: 'User-agent: *\nDisallow: /\n' },
    });
    const out = await fetchPortfolioCandidates(http, { url: `${ORIGIN}/` });
    expect(out.items).toEqual([]);
    expect(out.warnings[0]).toContain('robots.txt');
    expect(requests).toHaveLength(1);
  });

  it('treats a missing robots.txt as allow-all and a 5xx robots.txt as disallow-all', async () => {
    const missing = site({ [`${PORTFOLIO_HOST}/robots.txt`]: { status: 404 } });
    expect((await fetchPortfolioCandidates(missing.http, { url: `${ORIGIN}/` })).items.length).toBeGreaterThan(0);
    const broken = site({ [`${PORTFOLIO_HOST}/robots.txt`]: { status: 503 } });
    const out = await fetchPortfolioCandidates(broken.http, { url: `${ORIGIN}/` });
    expect(out.items).toEqual([]);
    expect(out.warnings.join('\n')).toContain('robots.txt is unavailable');
  });

  it('blocks a redirect to another host and says which host', async () => {
    const { http, requests } = site({
      [`${PORTFOLIO_HOST}/`]: { status: 302, headers: { location: 'https://evil.example.net/landing' } },
    });
    const err = await rejects(fetchPortfolioCandidates(http, { url: `${ORIGIN}/` }));
    expect(err.code).toBe('blocked');
    expect(err.message).toContain('evil.example.net');
    expect(requests.some((r) => r.url.hostname === 'evil.example.net')).toBe(false);
  });

  it('skips a sub-page that redirects off-site but keeps the rest', async () => {
    const { http } = site({
      [`${PORTFOLIO_HOST}/projects/weather.html`]: { status: 301, headers: { location: 'https://other.example.org/x' } },
    });
    const out = await fetchPortfolioCandidates(http, { url: `${ORIGIN}/` });
    expect(out.items.filter((i) => i.parentId === null)).toHaveLength(2);
    expect(out.warnings.join('\n')).toContain('other.example.org');
  });

  it('follows a same-host redirect', async () => {
    const { http } = site({
      [`${PORTFOLIO_HOST}/old`]: { status: 301, headers: { location: '/' } },
    });
    const out = await fetchPortfolioCandidates(http, { url: `${ORIGIN}/old` });
    expect(out.items.length).toBeGreaterThan(0);
  });

  it('limits pages and bytes', async () => {
    const many = Array.from({ length: 30 }, (_, i) => `<a href="/p${i}">p${i}</a>`).join('');
    const routes: Record<string, FakeReply> = { [`${PORTFOLIO_HOST}/`]: html(`<h2>Hub page</h2><p>${'word '.repeat(50)}</p>${many}`) };
    for (let i = 0; i < 30; i++) routes[`${PORTFOLIO_HOST}/p${i}`] = html(`<h2>Project ${i}</h2><p>${'detail '.repeat(20)}</p>`);
    const { http, requests } = site(routes);
    const out = await fetchPortfolioCandidates(http, { url: `${ORIGIN}/`, maxPages: 4 });
    expect(requests.filter((r) => r.url.pathname !== '/robots.txt')).toHaveLength(4);
    expect(out.warnings).toContain('Portfolio: read the first 4 pages only');

    const big = site({ [`${PORTFOLIO_HOST}/`]: html(`<p>${'x'.repeat(100_000)}</p>`) });
    expect((await rejects(fetchPortfolioCandidates(big.http, { url: `${ORIGIN}/`, maxBytes: 65_536 }))).code).toBe('too_large');
  });

  it('maps a missing page, a non-HTML page and invalid URLs to IngestError codes', async () => {
    const gone = site({ [`${PORTFOLIO_HOST}/`]: { status: 404 } });
    expect((await rejects(fetchPortfolioCandidates(gone.http, { url: `${ORIGIN}/` }))).code).toBe('not_found');

    const pdf = site({ [`${PORTFOLIO_HOST}/`]: { status: 200, headers: { 'content-type': 'application/pdf' }, body: '%PDF' } });
    expect((await rejects(fetchPortfolioCandidates(pdf.http, { url: `${ORIGIN}/` }))).code).toBe('unsupported');

    for (const url of ['http://portfolio.example.com/', 'https://localhost/', 'https://user:pw@portfolio.example.com/', 'javascript:alert(1)', 'https://10.0.0.1/']) {
      expect((await rejects(fetchPortfolioCandidates(gone.http, { url }))).code).toBe('invalid_input');
    }
  });

  it('fails as blocked when the caller forgot to allow the host', async () => {
    const { http } = testClient({});
    const err = await rejects(fetchPortfolioCandidates(http, { url: `${ORIGIN}/` }));
    expect(err.code).toBe('blocked');
  });
});

describe('parsePortfolioHtml', () => {
  it('keeps heading text on one line and collects links per section', () => {
    const page = parsePortfolioHtml(
      '<h2>My <em>great</em>\n project</h2><p>Body</p><a href="https://github.com/x/y">code</a><h3>Next</h3><p>Other</p>',
      new URL(`${ORIGIN}/`),
    );
    expect(page.sections.map((s) => s.title)).toEqual(['My great project', 'Next']);
    expect(page.sections[0]!.links).toEqual(['https://github.com/x/y']);
    expect(page.sections[0]!.body).toEqual(['Body']);
  });

  it('ignores markers smuggled into the page', () => {
    const page = parsePortfolioHtml('<p>2Fake https://evil.example.net/</p>', new URL(`${ORIGIN}/`));
    expect(page.sections.every((s) => s.title === '')).toBe(true);
    expect(page.links).toEqual([]);
  });
});
