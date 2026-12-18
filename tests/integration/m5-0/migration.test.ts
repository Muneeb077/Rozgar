/**
 * M5-0: migration `0010_m5_0_watchlist` on a fresh database and on a database at `0009` that already
 * holds companies, jobs and backlog boards (old rows become board / enabled / ok; nothing lost).
 */
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initDatabase, type RozgarDb } from '../../../src/main/db/client';
import { createAppPaths, preparePrivateDirs } from '../../../src/main/paths';
import { createDiscoveryRepos, createJobRepo } from '../../../src/main/repos';
import { CompanySchema } from '../../../src/shared/contracts';
import { makeJob } from '../../helpers/discovery-db';
import { fakeKeyWrapper, MIGRATIONS_FOLDER, tempDir, type FakeKeyWrapper } from '../../helpers/security-core';

/** The migrations folder as it was before M5 (0000–0009). */
function m4Migrations(dir: string): string {
  const out = join(dir, 'migrations-m4');
  mkdirSync(join(out, 'meta'), { recursive: true });
  for (const f of readdirSync(MIGRATIONS_FOLDER).filter((n) => /^000\d_.*\.sql$/.test(n))) copyFileSync(join(MIGRATIONS_FOLDER, f), join(out, f));
  const journal = JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')) as { entries: Array<{ idx: number; tag: string }> };
  expect(journal.entries.map((e) => e.tag)).toContain('0010_m5_0_watchlist');
  journal.entries = journal.entries.filter((e) => e.idx <= 9);
  writeFileSync(join(out, 'meta', '_journal.json'), JSON.stringify(journal));
  return out;
}

let tmp: { dir: string; cleanup(): void };
let wrapper: FakeKeyWrapper;
const open: RozgarDb[] = [];

beforeEach(() => {
  tmp = tempDir('rozgar-m5-0-mig-');
  wrapper = fakeKeyWrapper();
});
afterEach(() => {
  for (const d of open.splice(0)) d.close();
  tmp.cleanup();
});

async function openDb(userData: string, migrationsFolder = MIGRATIONS_FOLDER): Promise<RozgarDb> {
  const paths = createAppPaths(userData);
  preparePrivateDirs(paths);
  const db = await initDatabase({ paths, keyWrapper: wrapper, migrationsFolder });
  open.push(db);
  return db;
}

const tables = (db: RozgarDb) =>
  (db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((r) => r.name);
const indexes = (db: RozgarDb) =>
  (db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{ name: string }>).map((r) => r.name);

describe('0010_m5_0_watchlist', () => {
  it('applies on a fresh database: new tables, columns, indexes and CHECKs', async () => {
    const db = await openDb(join(tmp.dir, 'fresh'));
    expect(tables(db)).toEqual(expect.arrayContaining(['import_batch', 'watch_page', 'watch_alert', 'robots_cache']));
    expect(indexes(db)).toEqual(expect.arrayContaining(['company_enabled_mode_idx', 'watch_alert_dismissed_detected_idx']));
    const cols = (db.sqlite.prepare("SELECT name FROM pragma_table_info('company')").all() as Array<{ name: string }>).map((r) => r.name);
    expect(cols).toEqual(expect.arrayContaining(['board_ref', 'careers_url', 'website', 'province', 'city', 'link_type_hint', 'watch_mode', 'enabled', 'watch_status', 'watch_status_reason', 'import_batch_id']));
    expect((db.sqlite.prepare("SELECT name FROM pragma_table_info('board_backlog')").all() as Array<{ name: string }>).map((r) => r.name)).toContain('board_ref');

    const insert = (extra: string, values: string) =>
      db.sqlite.prepare(`INSERT INTO company (name, name_key, ats_type, discovered_via${extra}) VALUES ('A', 'a', 'other', 'import'${values})`).run();
    expect(() => insert(', watch_mode', ", 'rss'")).toThrow(/CHECK/);
    expect(() => insert(', watch_status', ", 'broken'")).toThrow(/CHECK/);
    expect(() => insert(', watch_status_reason', ", 'nope'")).toThrow(/CHECK/);
    expect(() => insert(', enabled', ', 2')).toThrow(/CHECK/);
    insert(', watch_mode, watch_status, watch_status_reason', ", 'page', 'needs_review', 'shared_link'");
    const row = db.sqlite.prepare('SELECT watch_mode, enabled, watch_status FROM company').get();
    expect(row).toEqual({ watch_mode: 'page', enabled: 1, watch_status: 'needs_review' });
  });

  it('applies on a 0009 database with companies: old rows become board / enabled / ok and nothing is lost', async () => {
    const userData = join(tmp.dir, 'm4');
    const old = await openDb(userData, m4Migrations(tmp.dir));
    expect(tables(old)).not.toContain('watch_page');
    const ins = old.sqlite.prepare('INSERT INTO company (name, name_key, ats_type, board_slug, discovered_via, archived_at) VALUES (?, ?, ?, ?, ?, ?)');
    const acme = Number(ins.run('Acme', 'acme', 'greenhouse', 'acme', 'seed', null).lastInsertRowid);
    ins.run('Gone', 'gone', 'lever', 'gone', 'adzuna', '2026-11-01T00:00:00.000Z');
    ins.run('Beta Corp', 'beta corp', 'other', null, 'jobbank', null);
    const jobs = createJobRepo(old.orm);
    jobs.upsertMany([{ job: makeJob({ externalId: 'm1' }), companyId: acme }], '2026-11-20T00:00:00.000Z');
    old.sqlite.prepare("INSERT INTO board_backlog (ats_type, board_slug, name, discovered_via, queued_at) VALUES ('ashby', 'queued', 'Queued', 'adzuna', '2026-11-20T00:00:00.000Z')").run();
    const before = old.sqlite.prepare('SELECT id, name, name_key, ats_type, board_slug, discovered_via, last_polled_at, archived_at, created_at FROM company ORDER BY id').all();
    old.close();
    open.splice(open.indexOf(old), 1);

    const db = await openDb(userData);
    expect(db.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({ n: 12 });
    expect(db.sqlite.prepare('SELECT id, name, name_key, ats_type, board_slug, discovered_via, last_polled_at, archived_at, created_at FROM company ORDER BY id').all()).toEqual(before);
    const watch = db.sqlite.prepare('SELECT watch_mode, enabled, watch_status, watch_status_reason, board_ref, careers_url, import_batch_id FROM company').all();
    expect(watch).toHaveLength(3);
    for (const w of watch) expect(w).toEqual({ watch_mode: 'board', enabled: 1, watch_status: 'ok', watch_status_reason: null, board_ref: null, careers_url: null, import_batch_id: null });
    expect(db.sqlite.prepare('SELECT count(*) AS n FROM job WHERE company_id = ?').get(acme)).toEqual({ n: 1 });
    expect(db.sqlite.pragma('foreign_key_check')).toEqual([]);
    expect(db.sqlite.pragma('integrity_check', { simple: true })).toBe('ok');

    // The current repos read the migrated rows as valid contracts.
    const repos = createDiscoveryRepos(db.orm);
    expect(CompanySchema.safeParse(repos.companies.get(acme)).success).toBe(true);
    expect(repos.companies.listActiveBoards('greenhouse').map((b) => b.slug)).toEqual(['acme']);
    expect(repos.companies.listActiveBoards('lever')).toEqual([]);
    expect(repos.backlog.oldest(10)).toEqual([{ atsType: 'ashby', boardSlug: 'queued', boardRef: null, name: 'Queued', discoveredVia: 'adzuna' }]);
  });
});
