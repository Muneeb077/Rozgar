/**
 * Fixture "internet" for M2-1 discovery tests: every source answers from recorded / synthetic
 * fixtures (tests/fixtures/sources), boards send ETags and answer 304 to a matching If-None-Match.
 * Nothing reaches a socket: unknown URLs throw.
 */
import type { HttpResponse, Settings } from '../../src/shared/contracts';
import { defaultSettings } from '../../src/shared/contracts';
import { FakeHttpClient, fixtureJson, fixtureText, respond, type FakeRequest } from '../unit/sources/helpers';

export interface FixtureWeb {
  http: FakeHttpClient;
  /** Override one URL substring (checked before the defaults). */
  override(pattern: string | RegExp, reply: (req: FakeRequest) => HttpResponse<unknown>): void;
  clearOverrides(): void;
  requestsTo(pattern: string | RegExp): FakeRequest[];
}

const BOARD_FIXTURES: Record<string, unknown> = {
  'boards/ada18/': 'recorded/greenhouse-ada18.json',
  'boards/geotab/': 'recorded/greenhouse-geotab.json',
  'boards/hootsuite/': 'recorded/greenhouse-hootsuite.json',
  'boards/thinkific/': { jobs: [] },
  'postings/pointclickcare': 'recorded/lever-pointclickcare.json',
  'postings/fullscript': 'recorded/lever-fullscript.json',
  'postings/waveapps': 'recorded/lever-waveapps.json',
  'postings/d2l': 'recorded/lever-d2l.json',
  'postings/northwind-pay': [],
  'job-board/wealthsimple': 'recorded/ashby-wealthsimple.json',
  'job-board/cohere': 'recorded/ashby-cohere.json',
  'job-board/1password': 'recorded/ashby-1password.json',
  // Found by probing the Job Bank employer "Northwind Analytics".
  'boards/northwindanalytics/': {
    jobs: [
      {
        id: 99001,
        title: 'Data Analyst',
        absolute_url: 'https://boards.greenhouse.io/northwindanalytics/jobs/99001',
        location: { name: 'Toronto, Ontario, Canada' },
        content: '&lt;p&gt;Analyse data with SQL.&lt;/p&gt;',
        company_name: 'Northwind Analytics',
        first_published: '2026-11-01T00:00:00Z',
      },
    ],
  },
};

const resolve = (f: unknown) => (typeof f === 'string' ? fixtureJson(f) : f);

/** Default settings with every source enabled and one saved search. */
export function discoverySettings(patch: Partial<Settings['discovery']> = {}): Settings {
  const s = defaultSettings();
  s.discovery = {
    ...s.discovery,
    sources: { greenhouse: { enabled: true }, lever: { enabled: true }, ashby: { enabled: true }, adzuna: { enabled: true }, jooble: { enabled: true }, jobbank: { enabled: true }, smartrecruiters: { enabled: false }, workable: { enabled: false }, recruitee: { enabled: false }, workday: { enabled: false } },
    searches: [{ label: 'Dev', keywords: ['developer'], roleFamily: 'tech', provinces: ['ON'], remoteCanadaOk: true }],
    ...patch,
  };
  return s;
}

export const FIXTURE_SECRETS: Record<string, string> = {
  adzuna_app_id: 'abc123',
  adzuna_app_key: 'def456secret',
  jooble_api_key: 'k-1234-5678-secret',
};

export const JOBBANK_CSV_URL = 'https://open.canada.ca/data/dataset/jobbank/resource/2026-10.csv';

export function fixtureWeb(): FixtureWeb {
  const overrides: Array<[string | RegExp, (req: FakeRequest) => HttpResponse<unknown>]> = [];
  const match = (p: string | RegExp, url: string) => (typeof p === 'string' ? url.includes(p) : p.test(url));
  const http = new FakeHttpClient((req) => {
    for (const [p, reply] of overrides) if (match(p, req.url)) return reply(req);
    if (req.url.startsWith(JOBBANK_CSV_URL)) return { status: 200, headers: {}, body: fixtureText('synthetic/jobbank-sample.csv') };
    for (const [key, fixture] of Object.entries(BOARD_FIXTURES)) {
      if (!req.url.includes(key)) continue;
      const etag = `"${key.replace(/\W/g, '')}-v1"`;
      if (req.options?.headers?.['if-none-match'] === etag) return { status: 304, headers: { etag }, body: null };
      return respond(resolve(fixture), 200, { etag });
    }
    if (/api\.adzuna\.com.*\/1\?/.test(req.url)) return respond(fixtureJson('synthetic/adzuna-page1.json'), 200, { 'x-ratelimit-remaining': '240' });
    if (/api\.adzuna\.com/.test(req.url)) return respond({ results: [], count: 0 });
    if (req.url.startsWith('https://jooble.org/api/')) {
      // Short pages, so one page per search: the "remote" search gets the second fixture page.
      const keywords = (req.body as { keywords?: unknown } | undefined)?.keywords;
      const remote = typeof keywords === 'string' && keywords.includes('remote');
      return respond(fixtureJson(remote ? 'synthetic/jooble-page2.json' : 'synthetic/jooble-page1.json'));
    }
    // Every other board (removed slugs, probe guesses) does not exist.
    if (/boards-api\.greenhouse\.io|api\.lever\.co|api\.ashbyhq\.com/.test(req.url)) return respond({ message: 'not found' }, 404);
    throw new Error(`unexpected request in test: ${req.method} ${req.url}`);
  });
  return {
    http,
    override: (p, reply) => void overrides.unshift([p, reply]),
    clearOverrides: () => void overrides.splice(0),
    requestsTo: (p) => http.requests.filter((r) => match(p, r.url)),
  };
}
