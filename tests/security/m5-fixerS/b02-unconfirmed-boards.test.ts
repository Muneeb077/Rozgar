/**
 * M5 Fixer S — B5-B02: boards found in aggregator job ads. Fixed-host types grow enabled as before;
 * per-company-host types (Recruitee, Workday) join switched off as `needs_review` / `unconfirmed_board`
 * and are never polled until the user turns them on, which sets them back to `ok`. Migration 0011
 * widens the `watch_status_reason` CHECK without rebuilding `company` (a FK parent of `job`).
 */
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initDatabase, type RozgarDb } from '../../../src/main/db/client';
import { createAppPaths, preparePrivateDirs } from '../../../src/main/paths';
import { createBoardBacklogRepo, createDiscoveryRepos, createJobRepo, createWatchlistRepos } from '../../../src/main/repos';
import { addBoardsWithinBudget, drainBacklog, createGrowthBudget, growFromJobs } from '../../../src/main/discovery/registry';
import { createWatchlistService } from '../../../src/main/watchlist/service';
import { CompanySchema, WATCH_STATUS_REASONS } from '../../../src/shared/contracts';
import { REASON_SHORT, REASON_TEXT } from '../../../src/renderer/src/screens/watchlist/model';
import { makeJob, openTestDb, type TestDb } from '../../helpers/discovery-db';
import { fakeKeyWrapper, MIGRATIONS_FOLDER, tempDir } from '../../helpers/security-core';

let t: TestDb;
beforeEach(async () => {
  t = await openTestDb('rozgar-m5-fs-b02-');
});
afterEach(() => t.cleanup());

const adJobs = () => [
  makeJob({ source: 'adzuna', externalId: 'a1', atsType: 'greenhouse', boardSlug: 'goodco', url: 'https://boards.greenhouse.io/goodco/jobs/1', applyUrl: 'https://boards.greenhouse.io/goodco/jobs/1' }),
  makeJob({ source: 'adzuna', externalId: 'a2', atsType: 'recruitee', boardSlug: 'tenant', url: 'https://tenant.recruitee.com/o/dev', applyUrl: 'https://tenant.recruitee.com/o/dev' }),
  makeJob({ source: 'jooble', externalId: 'a3', atsType: 'workday', boardSlug: 'acme.wd3.ext', url: 'https://acme.wd3.myworkdayjobs.com/Ext/job/x', applyUrl: 'https://acme.wd3.myworkdayjobs.com/Ext/job/x' }),
];

describe('B5-B02: aggregator growth', () => {
  it('fixed-host boards grow enabled; Recruitee / Workday join switched off as unconfirmed_board', () => {
    const repos = createDiscoveryRepos(t.db.orm);
    growFromJobs(repos.companies, adJobs(), 'adzuna');
    const gh = repos.companies.findBoard('greenhouse', 'goodco')!;
    expect([gh.enabled, gh.watchStatus, gh.watchStatusReason]).toEqual([true, 'ok', null]);
    for (const [ats, slug] of [['recruitee', 'tenant'], ['workday', 'acme.wd3.ext']] as const) {
      const c = repos.companies.findBoard(ats, slug)!;
      expect([c.enabled, c.watchStatus, c.watchStatusReason]).toEqual([false, 'needs_review', 'unconfirmed_board']);
      expect(repos.companies.listActiveBoards(ats)).toEqual([]);
    }
    expect(repos.companies.listActiveBoards('greenhouse').map((b) => b.slug)).toEqual(['goodco']);
  });

  it('a Recruitee board that waited in the backlog still joins switched off', () => {
    const repos = createDiscoveryRepos(t.db.orm);
    const backlog = createBoardBacklogRepo(t.db.orm);
    addBoardsWithinBudget(repos.companies, [{ name: 'T', atsType: 'recruitee', boardSlug: 'later', discoveredVia: 'jooble' }], { budget: createGrowthBudget(0), backlog });
    expect(repos.companies.findBoard('recruitee', 'later')).toBeNull();
    drainBacklog(repos.companies, backlog, { budget: createGrowthBudget(10) });
    expect(repos.companies.findBoard('recruitee', 'later')).toMatchObject({ enabled: false, watchStatusReason: 'unconfirmed_board' });
    expect(repos.companies.listActiveBoards('recruitee')).toEqual([]);
  });

  it('turning one on in the Watchlist confirms it (enabled, ok); turning it off again keeps ok', () => {
    const repos = createDiscoveryRepos(t.db.orm);
    growFromJobs(repos.companies, adJobs(), 'adzuna');
    const id = repos.companies.findBoard('recruitee', 'tenant')!.id;
    const service = createWatchlistService({ orm: t.db.orm, companies: repos.companies, repos: createWatchlistRepos(t.db.orm) });
    const on = service.update({ companyId: id, enabled: true });
    expect([on.enabled, on.watchStatus, on.watchStatusReason]).toEqual([true, 'ok', null]);
    expect(repos.companies.listActiveBoards('recruitee').map((b) => b.slug)).toEqual(['tenant']);
    const off = service.update({ companyId: id, enabled: false });
    expect([off.enabled, off.watchStatus, off.watchStatusReason]).toEqual([false, 'ok', null]);
  });

  it('the Watchlist has a short label and a full sentence for every reason', () => {
    for (const r of WATCH_STATUS_REASONS) {
      expect(REASON_SHORT[r]).toBeTruthy();
      expect(REASON_TEXT[r]).toBeTruthy();
    }
    expect(REASON_TEXT.unconfirmed_board).toMatch(/job ad/);
  });
});

describe('B5-B02: migration 0011_m5_fix_unconfirmed_board', () => {
  let tmp: { dir: string; cleanup(): void };
  const open: RozgarDb[] = [];
  beforeEach(() => {
    tmp = tempDir('rozgar-m5-fs-mig-');
  });
  afterEach(() => {
    for (const d of open.splice(0)) d.close();
    tmp.cleanup();
  });
  const wrapper = fakeKeyWrapper();
  async function openDb(userData: string, migrationsFolder = MIGRATIONS_FOLDER): Promise<RozgarDb> {
    const paths = createAppPaths(userData);
    preparePrivateDirs(paths);
    const db = await initDatabase({ paths, keyWrapper: wrapper, migrationsFolder });
    open.push(db);
    return db;
  }
  /** The migrations folder as M5 shipped it before this fix (0000–0010). */
  function m5Migrations(): string {
    const out = join(tmp.dir, 'migrations-m5');
    mkdirSync(join(out, 'meta'), { recursive: true });
    for (const f of readdirSync(MIGRATIONS_FOLDER).filter((n) => /^00(0\d|10)_.*\.sql$/.test(n))) copyFileSync(join(MIGRATIONS_FOLDER, f), join(out, f));
    const journal = JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')) as { entries: Array<{ idx: number; tag: string }> };
    expect(journal.entries.map((e) => e.tag)).toContain('0011_m5_fix_unconfirmed_board');
    journal.entries = journal.entries.filter((e) => e.idx <= 10);
    writeFileSync(join(out, 'meta', '_journal.json'), JSON.stringify(journal));
    return out;
  }

  it('upgrades a 0010 database with companies and jobs: reasons and rows kept, unconfirmed_board accepted, junk refused', async () => {
    const userData = join(tmp.dir, 'u');
    const old = await openDb(userData, m5Migrations());
    const ins = old.sqlite.prepare(
      'INSERT INTO company (name, name_key, ats_type, board_slug, discovered_via, watch_mode, enabled, watch_status, watch_status_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const acme = Number(ins.run('Acme', 'acme', 'greenhouse', 'acme', 'seed', 'board', 1, 'ok', null).lastInsertRowid);
    ins.run('Page Co', 'page co', 'other', null, 'import', 'page', 0, 'needs_review', 'shared_link');
    expect(() => ins.run('X', 'x', 'recruitee', 'x', 'adzuna', 'board', 0, 'needs_review', 'unconfirmed_board')).toThrow(/CHECK/);
    createJobRepo(old.orm).upsertMany([{ job: makeJob({ externalId: 'm1' }), companyId: acme }], '2026-12-01T00:00:00.000Z');
    const before = old.sqlite.prepare('SELECT * FROM company ORDER BY id').all();
    old.close();
    open.splice(open.indexOf(old), 1);

    const db = await openDb(userData);
    // 0012 (remove from the watchlist) adds `removed_at`, null for every existing company.
    const after = db.sqlite.prepare('SELECT * FROM company ORDER BY id').all() as Array<Record<string, unknown>>;
    expect(after.every((r) => r.removed_at === null)).toBe(true);
    expect(after.map(({ removed_at: _r, ...rest }) => rest)).toEqual(before);
    expect(db.sqlite.prepare('SELECT count(*) AS n FROM job WHERE company_id = ?').get(acme)).toEqual({ n: 1 });
    expect(db.sqlite.pragma('foreign_key_check')).toEqual([]);
    const cols = (db.sqlite.prepare("SELECT name FROM pragma_table_info('company')").all() as Array<{ name: string }>).map((r) => r.name);
    expect(cols).toContain('watch_status_reason');
    expect(cols).not.toContain('watch_status_reason_m5fix');
    const ins2 = db.sqlite.prepare("INSERT INTO company (name, name_key, ats_type, board_slug, discovered_via, enabled, watch_status, watch_status_reason) VALUES ('T', 't', 'recruitee', ?, 'adzuna', 0, 'needs_review', ?)");
    ins2.run('t1', 'unconfirmed_board');
    expect(() => ins2.run('t2', 'nope')).toThrow(/CHECK/);
    const repos = createDiscoveryRepos(db.orm);
    expect(CompanySchema.safeParse(repos.companies.findBoard('recruitee', 't1')).success).toBe(true);
  });
});
