/**
 * M2-1 security: hostile source data and failures never leak secrets into run history, never steer
 * requests off the board / aggregator hosts, and never crash a run.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BoardSlugSchema, type Settings } from '../../../src/shared/contracts';
import { createDiscoveryService, slugGuesses } from '../../../src/main/discovery';
import { createDiscoveryRepos, type DiscoveryRepos } from '../../../src/main/repos';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { FIXTURE_SECRETS, JOBBANK_CSV_URL, discoverySettings, fixtureWeb, type FixtureWeb } from '../../helpers/discovery-fixtures';
import { fixtureJson } from '../../unit/sources/helpers';

let t: TestDb;
let repos: DiscoveryRepos;
let web: FixtureWeb;
let settings: Settings;

beforeEach(async () => {
  t = await openTestDb('rozgar-disc-sec-');
  repos = createDiscoveryRepos(t.db.orm);
  web = fixtureWeb();
  settings = discoverySettings();
});
afterEach(() => t.cleanup());

const service = () =>
  createDiscoveryService({
    repos,
    settings: { get: () => settings },
    secrets: { getForUse: (n) => Promise.resolve(FIXTURE_SECRETS[n] ?? null) },
    http: web.http,
    scoreJobs: () => Promise.resolve([]),
    jobBankCsvUrl: () => JOBBANK_CSV_URL,
    now: () => new Date('2026-11-12T15:00:00.000Z'),
  });

const ALLOWED = /^https:\/\/(boards-api\.greenhouse\.io|api\.lever\.co|api\.ashbyhq\.com|api\.adzuna\.com|jooble\.org|open\.canada\.ca)\//;

describe('discovery with hostile inputs', () => {
  it('errors that echo the request URL (with keys) are redacted in run history', async () => {
    const leak = (url: string) => {
      throw new Error(`connect failed for ${url} app_key=${FIXTURE_SECRETS['adzuna_app_key']}`);
    };
    web.override('api.adzuna.com', (req) => leak(req.url));
    web.override('jooble.org', (req) => leak(req.url));
    const summary = (await service().start('manual').done)!;
    const text = JSON.stringify(summary) + JSON.stringify(repos.runs.history(5));
    for (const secret of Object.values(FIXTURE_SECRETS)) expect(text).not.toContain(secret);
    expect(text).not.toMatch(/https?:\/\/[^\s"]*api/);
    expect(summary.state).toBe('succeeded');
  });

  it('hostile board payloads and employer names never steer requests off the allowlisted hosts', async () => {
    web.override('boards/ada18/', () => ({ status: 200, headers: { etag: 'x'.repeat(5000) }, body: fixtureJson('synthetic/greenhouse-hostile.json') }));
    repos.companies.upsertEmployers(
      ['../../admin', 'evil.com/x?y=', '%2e%2e%2fsecret', 'a\u0000b corp', '<script>alert(1)</script>', 'Ünïcødé Ltd', 'x'.repeat(300)].map((name) => ({
        name,
        discoveredVia: 'jobbank' as const,
      })),
    );
    const summary = (await service().start('manual').done)!;
    expect(summary.state).toBe('succeeded');
    for (const r of web.http.requests) expect(r.url).toMatch(ALLOWED);
    // Board probes only ever use slugs that are valid board slugs (no path / query characters).
    for (const r of web.http.requests.filter((x) => /boards\/|postings\/|job-board\//.test(x.url))) {
      const slug = decodeURIComponent(/(?:boards|postings|job-board)\/([^/?]+)/.exec(r.url)![1]!);
      expect(BoardSlugSchema.safeParse(slug).success).toBe(true);
    }
    // An oversized ETag is not stored (validators are capped by the adapter).
    const ada = repos.companies.findBoard('greenhouse', 'ada18')!;
    expect(repos.validators.getMany([ada.id]).get(ada.id)?.etag ?? '').not.toHaveLength(5000);
  });

  it('slug guesses from hostile names are plain [a-z0-9-] slugs', () => {
    for (const name of ['../../etc/passwd', 'a/b?c#d', '%2F%2E', 'İstanbul Ltd', 'ﬁnance Inc', 'drop table; --']) {
      for (const g of slugGuesses(name)) expect(g).toMatch(/^[a-z0-9][a-z0-9-]*$/);
    }
  });
});
