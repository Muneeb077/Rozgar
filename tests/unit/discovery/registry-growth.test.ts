/**
 * B2-B11 (Fixer M2-B): registry growth is bounded per run (FIFO backlog), a 404-archived board is not
 * re-added for 30 days, and board names come from the board API / registry, not aggregator labels.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ARCHIVED_BOARD_COOLDOWN_DAYS,
  MAX_NEW_BOARDS_PER_RUN,
  createDiscoveryService,
  createGrowthBudget,
  drainBacklog,
  growFromJobs,
  importJobBankEmployers,
  registryNameForBoard,
  renameFromBoardApi,
} from '../../../src/main/discovery';
import { createDiscoveryRepos, type DiscoveryRepos } from '../../../src/main/repos';
import type { Settings } from '../../../src/shared/contracts';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { FIXTURE_SECRETS, discoverySettings, fixtureWeb } from '../../helpers/discovery-fixtures';
import { fixtureJob } from '../../helpers/tailoring';

let t: TestDb;
let repos: DiscoveryRepos;
const NOW = new Date('2026-11-12T15:00:00.000Z');
const DAY = 86_400_000;

beforeEach(async () => {
  t = await openTestDb('rozgar-b11-');
  repos = createDiscoveryRepos(t.db.orm);
});
afterEach(() => t.cleanup());

const aggJob = (slug: string, name: string, ats: 'greenhouse' | 'lever' | 'ashby' = 'greenhouse') =>
  fixtureJob({ source: 'adzuna', atsType: ats, boardSlug: slug, companyName: name });
const slugs = (n: number, prefix = 'board') => Array.from({ length: n }, (_, i) => `${prefix}-${i}`);

describe('growth budget and FIFO backlog', () => {
  it(`adds at most ${MAX_NEW_BOARDS_PER_RUN} boards per run; the rest wait in the backlog in arrival order`, () => {
    const budget = createGrowthBudget();
    const r = growFromJobs(repos.companies, slugs(250).map((s) => aggJob(s, s)), 'adzuna', { budget, backlog: repos.backlog, now: NOW });
    expect(r).toEqual({ created: MAX_NEW_BOARDS_PER_RUN, restored: 0, backlogged: 150 });
    expect(repos.companies.count().boards).toBe(MAX_NEW_BOARDS_PER_RUN);
    expect(budget.remaining).toBe(0);
    // A second source in the same run shares the exhausted budget.
    const r2 = growFromJobs(repos.companies, [aggJob('late-board', 'Late')], 'jooble', { budget, backlog: repos.backlog, now: NOW });
    expect(r2.created).toBe(0);
    expect(repos.backlog.count()).toBe(151);
    expect(repos.backlog.oldest(2).map((e) => e.boardSlug)).toEqual(['board-100', 'board-101']);
  });

  it('the next run drains the backlog first (oldest first) before new growth', () => {
    growFromJobs(repos.companies, slugs(130).map((s) => aggJob(s, s)), 'adzuna', { budget: createGrowthBudget(), backlog: repos.backlog, now: NOW });
    const next = createGrowthBudget(20);
    const drained = drainBacklog(repos.companies, repos.backlog, { budget: next, now: NOW });
    expect(drained.created).toBe(20);
    expect(repos.companies.findBoard('greenhouse', 'board-100')).not.toBeNull();
    expect(repos.companies.findBoard('greenhouse', 'board-119')).not.toBeNull();
    expect(repos.companies.findBoard('greenhouse', 'board-120')).toBeNull();
    expect(repos.backlog.oldest(1)[0]!.boardSlug).toBe('board-120');
    // Fresh growth in the same run has no budget left: it queues behind the older entries.
    growFromJobs(repos.companies, [aggJob('fresh', 'Fresh')], 'adzuna', { budget: next, backlog: repos.backlog, now: NOW });
    expect(repos.backlog.oldest(100).at(-1)!.boardSlug).toBe('fresh');
  });

  it('backlog entries already in the registry cost nothing and are dropped', () => {
    repos.backlog.add([{ name: 'A', atsType: 'lever', boardSlug: 'already', discoveredVia: 'adzuna' }, { name: 'B', atsType: 'lever', boardSlug: 'waiting', discoveredVia: 'adzuna' }], NOW.toISOString(), 100);
    repos.companies.upsertBoard({ name: 'A', atsType: 'lever', boardSlug: 'already', discoveredVia: 'seed' });
    const budget = createGrowthBudget(1);
    expect(drainBacklog(repos.companies, repos.backlog, { budget, now: NOW }).created).toBe(1);
    expect(repos.companies.findBoard('lever', 'waiting')).not.toBeNull();
    expect(repos.backlog.count()).toBe(0);
  });

  it('the backlog itself is bounded (newest dropped) and deduplicated', () => {
    const entries = slugs(10).map((s) => ({ name: s, atsType: 'ashby' as const, boardSlug: s, discoveredVia: 'adzuna' as const }));
    expect(repos.backlog.add(entries, NOW.toISOString(), 4)).toBe(4);
    expect(repos.backlog.add(entries, NOW.toISOString(), 100)).toBe(6);
    expect(repos.backlog.count()).toBe(10);
  });

  it('Job Bank CSV boards share the same budget', () => {
    const budget = createGrowthBudget(3);
    const cands = slugs(5, 'jb').map((s) => ({ name: s, atsType: 'greenhouse' as const, boardSlug: s }));
    expect(importJobBankEmployers(repos.companies, cands, 100, { budget, backlog: repos.backlog, now: NOW }).boards).toBe(3);
    expect(repos.backlog.count()).toBe(2);
  });
});

describe('404-archived boards', () => {
  function archivedBoard(daysAgo: number) {
    const r = repos.companies.upsertBoard({ name: 'Gone', atsType: 'lever', boardSlug: 'gone-co', discoveredVia: 'seed' });
    repos.companies.archive([r.id], new Date(NOW.getTime() - daysAgo * DAY).toISOString());
    return r.id;
  }

  it(`stay archived for ${ARCHIVED_BOARD_COOLDOWN_DAYS} days whatever an aggregator shows, and are not queued`, () => {
    const id = archivedBoard(ARCHIVED_BOARD_COOLDOWN_DAYS - 1);
    const r = growFromJobs(repos.companies, [aggJob('gone-co', 'Gone', 'lever')], 'adzuna', { backlog: repos.backlog, now: NOW });
    expect(r).toEqual({ created: 0, restored: 0, backlogged: 0 });
    expect(repos.companies.get(id)!.archivedAt).not.toBeNull();
    expect(repos.backlog.count()).toBe(0);
  });

  it(`are restored by an aggregator mention after ${ARCHIVED_BOARD_COOLDOWN_DAYS} days (counts against the budget)`, () => {
    const id = archivedBoard(ARCHIVED_BOARD_COOLDOWN_DAYS + 1);
    const budget = createGrowthBudget(1);
    expect(growFromJobs(repos.companies, [aggJob('gone-co', 'Gone', 'lever')], 'adzuna', { budget, now: NOW }).restored).toBe(1);
    expect(repos.companies.get(id)!.archivedAt).toBeNull();
    expect(budget.remaining).toBe(0);
  });
});

describe('board names', () => {
  it.each([
    ['Google', 'acme-careers', 'Acme Careers'],
    ['Geotab Inc.', 'geotab', 'Geotab Inc.'],
    ['PointClickCare', 'pointclickcare', 'PointClickCare'],
    ['Wealthsimple Technologies', 'wealthsimple', 'Wealthsimple'],
    ['1Password', '1password', '1Password'],
  ])('aggregator label %j for slug %j -> registry name %j', (label, slug, expected) => {
    expect(registryNameForBoard(label, slug)).toBe(expected);
  });

  it('an aggregator label never names a board after another employer; later labels do not change it', () => {
    growFromJobs(repos.companies, [aggJob('acme-careers', 'Google')], 'adzuna', { now: NOW });
    growFromJobs(repos.companies, [aggJob('acme-careers', 'Microsoft')], 'adzuna', { now: NOW });
    expect(repos.companies.findBoard('greenhouse', 'acme-careers')!.name).toBe('Acme Careers');
  });

  it('the board API name replaces the registry name', () => {
    const r = repos.companies.upsertBoard({ name: 'Acme Careers', atsType: 'greenhouse', boardSlug: 'acme-careers', discoveredVia: 'adzuna' });
    expect(renameFromBoardApi(repos.companies, [{ id: r.id, name: 'Acme Careers' }], new Map([[r.id, 'Acme Corp']]))).toBe(1);
    expect(repos.companies.get(r.id)!.name).toBe('Acme Corp');
    // Blank API names are ignored.
    renameFromBoardApi(repos.companies, [{ id: r.id, name: 'Acme Corp' }], new Map([[r.id, '  ']]));
    expect(repos.companies.get(r.id)!.name).toBe('Acme Corp');
  });
});

describe('discovery run', () => {
  const boardsOnly = (): Settings =>
    discoverySettings({
      sources: { greenhouse: { enabled: true }, lever: { enabled: false }, ashby: { enabled: false }, adzuna: { enabled: false }, jooble: { enabled: false }, jobbank: { enabled: false }, smartrecruiters: { enabled: false }, workable: { enabled: false }, recruitee: { enabled: false }, workday: { enabled: false } },
    });

  function run(seed: { name: string; atsType: 'greenhouse' | 'lever' | 'ashby'; slug: string }[], maxNewBoardsPerRun = MAX_NEW_BOARDS_PER_RUN) {
    const web = fixtureWeb();
    const settings = boardsOnly();
    return createDiscoveryService({
      repos,
      settings: { get: () => settings },
      secrets: { getForUse: (n) => Promise.resolve(FIXTURE_SECRETS[n] ?? null) },
      http: web.http,
      scoreJobs: () => Promise.resolve([]),
      now: () => NOW,
      seed,
      limits: { maxNewBoardsPerRun },
    }).start('manual').done;
  }

  it('a polled Greenhouse board takes the company name its API reports', async () => {
    await run([{ name: 'Not Ada', atsType: 'greenhouse', slug: 'ada18' }]);
    expect(repos.companies.findBoard('greenhouse', 'ada18')!.name).toBe('Ada');
  });

  it('each run moves at most maxNewBoardsPerRun backlog boards into the registry', async () => {
    repos.backlog.add(
      ['geotab', 'hootsuite', 'thinkific'].map((s) => ({ name: s, atsType: 'greenhouse' as const, boardSlug: s, discoveredVia: 'adzuna' as const })),
      NOW.toISOString(),
      100,
    );
    await run([], 2);
    expect(repos.companies.findBoard('greenhouse', 'geotab')).not.toBeNull();
    expect(repos.companies.findBoard('greenhouse', 'hootsuite')).not.toBeNull();
    expect(repos.companies.findBoard('greenhouse', 'thinkific')).toBeNull();
    // The drained boards were polled in that same run, and named by their API.
    expect(repos.companies.findBoard('greenhouse', 'geotab')!.lastPolledAt).not.toBeNull();
    expect(repos.backlog.count()).toBe(1);
  });
});
