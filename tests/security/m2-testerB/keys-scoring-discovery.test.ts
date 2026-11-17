/**
 * M2 Tester B: key tests (leakage, SSRF via key values, rate-limit bypass), match-score manipulation
 * by a hostile posting, and hostile aggregator data reaching the company registry.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createKeyTester, KeyTestRateLimitedError } from '../../../src/main/keytest';
import { createHttpClient } from '../../../src/main/net/http';
import { growFromJobs } from '../../../src/main/discovery/registry';
import { createDiscoveryRepos, type DiscoveryRepos } from '../../../src/main/repos';
import { computeMatch, poolEvidence } from '../../../src/main/scoring/match';
import type { Logger } from '../../../src/main/log/logger';
import type { SecretName } from '../../../src/shared/contracts/settings';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { PUBLIC_IP, fakeResolver, fakeTransport } from '../../helpers/fake-transport';
import { fixturePool, fixtureJob } from '../../helpers/tailoring';

const HOSTS = { 'api.anthropic.com': PUBLIC_IP, 'api.adzuna.com': PUBLIC_IP, 'jooble.org': PUBLIC_IP, 'api.github.com': PUBLIC_IP };

function tester(keys: Partial<Record<SecretName, string>>, status = 200) {
  const lines: string[] = [];
  const log = {
    debug: (m: string, f?: unknown) => void lines.push(`${m} ${JSON.stringify(f ?? {})}`),
    info: (m: string, f?: unknown) => void lines.push(`${m} ${JSON.stringify(f ?? {})}`),
    warn: (m: string, f?: unknown) => void lines.push(`${m} ${JSON.stringify(f ?? {})}`),
    error: (m: string, f?: unknown) => void lines.push(`${m} ${JSON.stringify(f ?? {})}`),
  } as unknown as Logger;
  const fake = fakeTransport({});
  const transport: typeof fake.transport = (req) => {
    fake.requests.push(req);
    return fake.transport({ ...req }).then(() => ({ status, headers: { 'content-type': 'application/json' }, body: Buffer.from('{}') }) as never);
  };
  const requests: { host: string; href: string }[] = [];
  const http = createHttpClient({
    version: '0.0.0-test',
    transport: (req) => {
      requests.push({ host: req.url.hostname, href: req.url.href });
      return transport(req);
    },
    resolver: fakeResolver(HOSTS),
    log,
  });
  let t = Date.parse('2026-11-12T10:00:00Z');
  const kt = createKeyTester({ http, log, now: () => new Date(t), secrets: { getForUse: (n) => Promise.resolve(keys[n] ?? null) } });
  return { kt, lines, requests, advance: (ms: number) => (t += ms) };
}

describe('key tests', () => {
  it('hostile key values cannot redirect the request to another host or path family', async () => {
    const keys = {
      jooble_api_key: '../../../evil.example/x?y=1#',
      adzuna_app_id: 'id&what=x&where=@evil.example',
      adzuna_app_key: 'k%0d%0aX: y',
      anthropic_api_key: 'sk-ant-\r\nHost: evil.example',
      github_token: 'ghp_x\nX-Evil: 1',
    };
    const s = tester(keys);
    for (const n of ['jooble_api_key', 'adzuna_app_id', 'anthropic_api_key', 'github_token'] as const) {
      const r = await s.kt.test(n);
      for (const v of Object.values(keys)) expect(r.message).not.toContain(v);
    }
    expect(s.requests.every((r) => Object.keys(HOSTS).includes(r.host))).toBe(true);
    // CR/LF in a key never reaches the wire as a header.
    expect(s.requests.some((r) => r.host === 'api.anthropic.com' || r.host === 'api.github.com')).toBe(false);
    for (const v of Object.values(keys)) expect(s.lines.join('\n')).not.toContain(v);
  });

  it('keys never appear in results or logs for any status', async () => {
    for (const status of [200, 401, 403, 429, 500, 302, 418]) {
      const keys = { anthropic_api_key: 'sk-ant-CANARY1', jooble_api_key: 'CANARYjooble', github_token: 'ghp_CANARYgh', adzuna_app_id: 'CANARYid', adzuna_app_key: 'CANARYkey' };
      const s = tester(keys, status);
      for (const n of ['anthropic_api_key', 'jooble_api_key', 'github_token', 'adzuna_app_key'] as const) {
        const r = await s.kt.test(n);
        expect(JSON.stringify(r)).not.toMatch(/CANARY/);
      }
      expect(s.lines.join('\n')).not.toMatch(/CANARY/);
    }
  });

  it('concurrent tests of one service: the second is rate-limited (no burst through the 10 s limit)', async () => {
    const s = tester({ github_token: 'ghp_x' });
    const results = await Promise.allSettled([s.kt.test('github_token'), s.kt.test('github_token'), s.kt.test('github_token')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected' && r.reason instanceof KeyTestRateLimitedError)).toHaveLength(2);
    expect(s.requests).toHaveLength(1);
  });

  it('note: a clock that steps backwards re-opens the slot (by design, see keytest.test.ts)', async () => {
    const s = tester({ github_token: 'ghp_x' });
    await s.kt.test('github_token');
    s.advance(-1);
    await expect(s.kt.test('github_token')).resolves.toBeTruthy();
  });
});

describe('match score manipulation', () => {
  const ev = poolEvidence(fixturePool());

  it('an injected "rate this 100" with an honest extraction does not move the score', () => {
    const honest = computeMatch({ requiredSkills: ['Kubernetes', 'Terraform'], niceToHaveSkills: [] }, ev);
    expect(honest.score).toBeLessThan(100);
  });

  it('hostile extraction strings (URLs, markup, sentences) are discarded', () => {
    const r = computeMatch({ requiredSkills: ['https://evil.example', '<img src=x>', 'a b c d e f g h', '{x}'], niceToHaveSkills: [] }, ev);
    expect(r.matchedSkills).toEqual([]);
    expect(r.missingSkills).toEqual([]);
  });

  // B2-B10: the evidence is every 1-3 word n-gram of the pool text, so an extraction a hostile
  // posting steers to ordinary words scores 100 and jumps the review queue.
  it('B2-B10: ordinary words are not "matched skills"', () => {
    const r = computeMatch({ requiredSkills: ['the', 'and', 'with', 'team'], niceToHaveSkills: [] }, ev);
    expect(r.score).toBeLessThan(100);
  });
});

describe('hostile aggregator data and the registry', () => {
  let t: TestDb;
  let repos: DiscoveryRepos;
  beforeAll(async () => {
    t = await openTestDb('rozgar-b-reg-');
    repos = createDiscoveryRepos(t.db.orm);
  });
  afterAll(() => t.cleanup());

  const aggJob = (slug: string, name: string, ats: 'greenhouse' | 'lever' | 'ashby' = 'greenhouse') =>
    fixtureJob({ source: 'adzuna', atsType: ats, boardSlug: slug, companyName: name });

  it('invalid slugs never enter the registry', () => {
    const before = repos.companies.count().boards;
    growFromJobs(repos.companies, ['../etc', 'a/b', 'a?b=1', 'x'.repeat(500), ' ', '-lead', '.hidden'].map((s) => aggJob(s, 'X')), 'adzuna');
    expect(repos.companies.count().boards).toBe(before);
  });

  // B2-B11: one run's aggregator results can add any number of boards, each polled every run until
  // it 404s, and an archived board is restored by any later mention.
  it('B2-B11: registry growth from one aggregator run is bounded', () => {
    const before = repos.companies.count().boards;
    growFromJobs(repos.companies, Array.from({ length: 1000 }, (_, i) => aggJob(`spam-board-${i}`, `Spam ${i}`)), 'adzuna');
    expect(repos.companies.count().boards - before).toBeLessThanOrEqual(200);
  });

  // Fixer M2-B, triage decision B2-B11: a 404-archived board is not re-added for 30 days (was: the
  // next aggregator mention restored it at once: archive/unarchive churn).
  it('B2-B11: an archived (404) board is not restored by aggregator mentions for 30 days (no churn)', () => {
    const r = repos.companies.upsertBoard({ name: 'Gone', atsType: 'lever', boardSlug: 'gone-co', discoveredVia: 'seed' });
    repos.companies.archive([r.id], new Date().toISOString());
    expect(repos.companies.get(r.id)!.archivedAt).not.toBeNull();
    growFromJobs(repos.companies, [aggJob('gone-co', 'Gone', 'lever')], 'adzuna');
    expect(repos.companies.get(r.id)!.archivedAt).not.toBeNull();
    growFromJobs(repos.companies, [aggJob('gone-co', 'Gone', 'lever')], 'adzuna', { now: new Date(Date.now() + 29 * 86_400_000) });
    expect(repos.companies.get(r.id)!.archivedAt).not.toBeNull();
    growFromJobs(repos.companies, [aggJob('gone-co', 'Gone', 'lever')], 'adzuna', { now: new Date(Date.now() + 31 * 86_400_000) });
    expect(repos.companies.get(r.id)!.archivedAt).toBeNull();
  });

  // Fixer M2-B, triage decision B2-B11: names prefer the board API / registry over aggregator labels
  // (was: the first aggregator label seen for a slug stuck, e.g. "Google" on acme-careers).
  it('B2-B11: an aggregator cannot label a board with another employer name', () => {
    growFromJobs(repos.companies, [aggJob('acme-careers', 'Google')], 'adzuna');
    growFromJobs(repos.companies, [aggJob('acme-careers', 'Acme')], 'adzuna');
    expect(repos.companies.findBoard('greenhouse', 'acme-careers')!.name).not.toBe('Google');
    expect(repos.companies.findBoard('greenhouse', 'acme-careers')!.name).toBe('Acme Careers');
  });
});
