import { describe, expect, it } from 'vitest';
import {
  IngestError,
  decodeReadme,
  fetchGithubCandidates,
  languageShares,
  nextPageUrl,
} from '../../../src/main/ingest';
import { ContentItemSchema } from '../../../src/shared/contracts/content';
import type { FakeReply, FakeRoute } from '../../helpers/fake-transport';
import { fixture, json, noSleep, testClient } from './helpers';

/** Repository items; `items` also holds each one's summary bullet (B1-A05). */
const top = <T extends { parentId: string | null }>(items: T[]) => items.filter((i) => i.parentId === null);

const page1 = JSON.parse(fixture('github/repos-octocat-page1.json')) as unknown[];
const page2 = JSON.parse(fixture('github/repos-octocat-page2.json')) as unknown[];
const readme = JSON.parse(fixture('github/readme-spoon-knife.json')) as Record<string, unknown>;
const languages = JSON.parse(fixture('github/languages-spoon-knife.json')) as Record<string, number>;

const NEXT = '<https://api.github.com/user/583231/repos?type=owner&sort=pushed&per_page=100&page=2>; rel="next", <https://api.github.com/user/583231/repos?type=owner&sort=pushed&per_page=100&page=2>; rel="last"';

function rate(remaining: number): Record<string, string> {
  return { 'x-ratelimit-limit': '60', 'x-ratelimit-remaining': String(remaining), 'x-ratelimit-reset': '1794375225' };
}

function octocatRoutes(overrides: Record<string, FakeRoute | FakeReply> = {}): Record<string, FakeRoute | FakeReply> {
  return {
    'api.github.com/users/octocat/repos': json(page1, { ...rate(59), link: NEXT }),
    'api.github.com/user/583231/repos': json(page2, rate(58)),
    'api.github.com/repos/octocat/Spoon-Knife/languages': json(languages, rate(57)),
    'api.github.com/repos/octocat/Spoon-Knife/readme': json(readme, rate(56)),
    ...overrides,
  };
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

describe('fetchGithubCandidates', () => {
  it('imports public, non-fork repositories across pages with languages and README', async () => {
    const { http, requests } = testClient(octocatRoutes());
    const out = await fetchGithubCandidates(http, { user: 'octocat', retry: noSleep });

    expect(out.source).toBe('github');
    expect(top(out.items).map((i) => i.fields.title)).toEqual([
      'Spoon-Knife',
      'Hello-World',
      'octocat.github.io',
      'git-consortium',
      'hello-worId',
      'test-repo1',
    ]);
    for (const item of out.items) expect(ContentItemSchema.safeParse(item).success).toBe(true);
    const spoon = top(out.items)[0]!;
    expect(spoon).toMatchObject({
      id: 'gh-octocat-spoon-knife',
      parentId: null,
      section: 'project',
      locked: false,
      source: { kind: 'github', ref: 'octocat/Spoon-Knife' },
      fields: { title: 'Spoon-Knife', url: 'https://github.com/octocat/Spoon-Knife', endDate: '2024-08' },
    });
    expect(spoon.text).toContain('This repo is for demonstration purposes only.');
    expect(spoon.text).toContain('Languages: HTML 58%, CSS 42%');
    expect(spoon.text).toContain('Stars: 14195 · Last push: 2024-08-21');
    expect(spoon.text).toContain('README:\nWell hello there!');
    expect(spoon.text).toContain('submit a Pull Request as practice');
    expect(spoon.text).not.toContain('](');
    expect(spoon.text).not.toContain('###');
    // B1-A05: the description is the rendered summary bullet; the README stays in the parent text.
    expect(out.items.find((i) => i.parentId === spoon.id)).toMatchObject({
      id: 'gh-octocat-spoon-knife.b1',
      section: 'project',
      text: 'This repo is for demonstration purposes only.',
      source: { kind: 'github', ref: 'octocat/Spoon-Knife' },
      order: 0,
    });
    expect(out.items.filter((i) => i.parentId !== null).every((b) => b.text.length <= 300 && !b.text.includes('\n'))).toBe(true);
    // Hello-World has no languages / README in the fixtures: falls back to the list data.
    expect(top(out.items)[1]!.text).not.toContain('README');
    expect(out.warnings).toContain('GitHub: skipped 2 fork(s)');

    // Only api.github.com, with GitHub's media type, never a credential without a token.
    expect(new Set(requests.map((r) => r.url.hostname))).toEqual(new Set(['api.github.com']));
    expect(requests[0]!.headers['accept']).toBe('application/vnd.github+json');
    expect(requests[0]!.headers['x-github-api-version']).toBe('2022-11-28');
    expect(requests.every((r) => r.headers['authorization'] === undefined)).toBe(true);
    expect(requests[1]!.url.pathname).toBe('/user/583231/repos');
  });

  it('sends an optional token as a bearer credential', async () => {
    const { http, requests } = testClient(octocatRoutes());
    await fetchGithubCandidates(http, { user: 'octocat', token: 'github_pat_test', retry: noSleep });
    expect(requests.every((r) => r.headers['authorization'] === 'Bearer github_pat_test')).toBe(true);
  });

  it('skips the profile README repository (user/user)', async () => {
    const profile = { ...(page1[0] as object), name: 'OctoCat' };
    const { http } = testClient({ 'api.github.com/users/octocat/repos': json([profile, page1[1]]) });
    const out = await fetchGithubCandidates(http, { user: 'octocat', retry: noSleep });
    expect(top(out.items).map((i) => i.fields.title)).toEqual(['Hello-World']);
    expect(out.warnings).toContain('GitHub: skipped the profile README repository (octocat/octocat); it is not a project');
  });

  it('includes forks and archived repositories only when asked', async () => {
    const archived = [{ ...(page1[0] as object), name: 'Old', archived: true }];
    const { http } = testClient({ 'api.github.com/users/octocat/repos': json([...page1, ...archived]) });
    const def = await fetchGithubCandidates(http, { user: 'octocat', retry: noSleep });
    expect(def.items.map((i) => i.fields.title)).not.toContain('linguist');
    expect(def.items.map((i) => i.fields.title)).not.toContain('Old');
    expect(def.warnings).toContain('GitHub: skipped 1 archived repository');
    const all = await fetchGithubCandidates(http, { user: 'octocat', includeForks: true, includeArchived: true, retry: noSleep });
    expect(all.items.map((i) => i.fields.title)).toEqual(expect.arrayContaining(['linguist', 'Old']));
  });

  it('caps the number of repositories and stops paginating', async () => {
    const { http, requests } = testClient(octocatRoutes());
    const out = await fetchGithubCandidates(http, { user: 'octocat', maxRepos: 2, retry: noSleep });
    expect(top(out.items)).toHaveLength(2);
    expect(requests.some((r) => r.url.pathname === '/user/583231/repos')).toBe(false);
    expect(out.warnings).toContain('GitHub: imported the 2 most recently pushed repositories only');
  });

  it('does not follow a pagination link off api.github.com', async () => {
    const evil = '<https://evil.example.net/steal?page=2>; rel="next"';
    const { http, requests } = testClient({ 'api.github.com/users/octocat/repos': json(page1, { link: evil }) });
    await fetchGithubCandidates(http, { user: 'octocat', retry: noSleep });
    expect(requests.every((r) => r.url.hostname === 'api.github.com')).toBe(true);
    expect(nextPageUrl(evil)).toBeNull();
    expect(nextPageUrl('<http://api.github.com/x>; rel="next"')).toBeNull();
  });

  it('degrades to list data when the rate budget runs low, with the reset time', async () => {
    const { http, requests } = testClient(
      octocatRoutes({
        'api.github.com/users/octocat/repos': json(page1, { ...rate(4), link: NEXT }),
        'api.github.com/user/583231/repos': json(page2, rate(3)),
        'api.github.com/repos/octocat/Spoon-Knife/languages': json(languages, rate(2)),
        'api.github.com/repos/octocat/Spoon-Knife/readme': json(readme, rate(1)),
      }),
    );
    const out = await fetchGithubCandidates(http, { user: 'octocat', retry: noSleep });
    expect(top(out.items)).toHaveLength(6);
    // Two detail calls for the first repository; then the budget (1 left) is too small.
    expect(requests.filter((r) => r.url.pathname.startsWith('/repos/'))).toHaveLength(2);
    expect(out.warnings.find((w) => w.includes('rate limit'))).toMatch(
      /resets at \d\d:\d\d UTC.*5 repositories were imported without languages or README/,
    );
    expect(top(out.items)[1]!.text).toBe('My first repository on GitHub!\nStars: 4229 · Last push: 2024-08-20');
  });

  it('stops detail calls when GitHub answers 403 rate-limited mid-run', async () => {
    const limited: FakeReply = json({ message: 'API rate limit exceeded' }, rate(0), 403);
    const { http } = testClient(
      octocatRoutes({ 'api.github.com/repos/octocat/Spoon-Knife/languages': limited }),
    );
    const out = await fetchGithubCandidates(http, { user: 'octocat', retry: noSleep });
    expect(top(out.items)).toHaveLength(6);
    expect(out.warnings.some((w) => w.includes('6 repositories were imported without languages or README'))).toBe(true);
  });

  it('fails clearly on a rate limit before anything was read', async () => {
    const { http } = testClient({
      'api.github.com/users/octocat/repos': json({ message: 'API rate limit exceeded' }, rate(0), 403),
    });
    const err = await rejects(fetchGithubCandidates(http, { user: 'octocat', retry: noSleep }));
    expect(err.code).toBe('rate_limited');
    expect(err.message).toMatch(/resets at \d\d:\d\d UTC/);
  });

  it('maps 404, 401, bad input and network failures to IngestError codes', async () => {
    const missing = testClient({});
    expect((await rejects(fetchGithubCandidates(missing.http, { user: 'nobody-here', retry: noSleep }))).code).toBe('not_found');

    const unauthorized = testClient({ 'api.github.com/users/octocat/repos': json({ message: 'Bad credentials' }, {}, 401) });
    const e401 = await rejects(fetchGithubCandidates(unauthorized.http, { user: 'octocat', token: 'bad', retry: noSleep }));
    expect(e401.code).toBe('unauthorized');
    expect(e401.message).not.toContain('bad');

    for (const user of ['', '-x', 'a/b', '../x', 'a b', 'x'.repeat(40), 'octocat?x=1']) {
      expect((await rejects(fetchGithubCandidates(missing.http, { user }))).code).toBe('invalid_input');
    }
    expect((await rejects(fetchGithubCandidates(missing.http, { user: 'octocat', token: 'a\r\nb' }))).code).toBe('invalid_input');

    const down = testClient({
      'api.github.com/users/octocat/repos': () => {
        throw new Error('ECONNRESET');
      },
    });
    expect((await rejects(fetchGithubCandidates(down.http, { user: 'octocat', retry: noSleep }))).code).toBe('network');
  });

  it('retries transient 5xx responses', async () => {
    let calls = 0;
    const { http } = testClient({
      'api.github.com/users/octocat/repos': () => (++calls === 1 ? { status: 502 } : json(page2)),
    });
    const out = await fetchGithubCandidates(http, { user: 'octocat', retry: noSleep });
    expect(calls).toBe(2);
    expect(top(out.items)).toHaveLength(2);
  });

  it('keeps the summary when a detail call fails', async () => {
    const { http } = testClient(
      octocatRoutes({
        'api.github.com/repos/octocat/Spoon-Knife/languages': () => {
          throw new Error('ECONNRESET');
        },
      }),
    );
    const out = await fetchGithubCandidates(http, { user: 'octocat', retry: noSleep });
    expect(top(out.items)[0]!.text).toContain('Language: HTML');
    expect(out.warnings).toContain('GitHub: could not read details of Spoon-Knife; imported the summary only');
  });

  it('honours cancellation', async () => {
    const ac = new AbortController();
    ac.abort();
    const { http } = testClient(octocatRoutes());
    const err = await rejects(fetchGithubCandidates(http, { user: 'octocat', signal: ac.signal, retry: noSleep }));
    expect(err.code).toBe('aborted');
  });

  it('skips repositories with unexpected names and keeps ids unique', async () => {
    const odd = [
      { ...(page2[1] as object), name: '../../etc' },
      { ...(page2[1] as object), name: 'foo.bar' },
      { ...(page2[1] as object), name: 'foo-bar' },
      'not an object',
    ];
    const { http, requests } = testClient({ 'api.github.com/users/octocat/repos': json(odd) });
    const out = await fetchGithubCandidates(http, { user: 'octocat', retry: noSleep });
    expect(top(out.items).map((i) => i.id)).toEqual(['gh-octocat-foo-bar', 'gh-octocat-foo-bar-2']);
    expect(requests.every((r) => !r.url.pathname.includes('..') && !r.url.pathname.includes('etc'))).toBe(true);
  });
});

describe('languageShares', () => {
  it('turns bytes into rounded percentages, largest first', () => {
    expect(languageShares({ CSS: 256, HTML: 355 })).toEqual(['HTML 58%', 'CSS 42%']);
    expect(languageShares({ Ruby: 204865, Shell: 910 })).toEqual(['Ruby 100%']);
    expect(languageShares({})).toEqual([]);
    expect(languageShares(null)).toEqual([]);
    expect(languageShares({ A: -1, B: 'x', C: Number.NaN })).toEqual([]);
  });
});

describe('decodeReadme', () => {
  it('decodes base64 Markdown to plain text', () => {
    const out = decodeReadme(readme, 65536, 3000);
    expect(out).toMatchObject({ truncated: false });
    expect('text' in out && out.text.startsWith('Well hello there!')).toBe(true);
  });

  it('rejects non-base64 payloads', () => {
    expect(decodeReadme({ encoding: 'none', content: '' }, 1000, 1000)).toEqual({ error: 'unsupported' });
    expect(decodeReadme({ encoding: 'base64', content: '***' }, 1000, 1000)).toEqual({ error: 'not_text' });
    expect(decodeReadme('x', 1000, 1000)).toEqual({ error: 'unsupported' });
  });
});
