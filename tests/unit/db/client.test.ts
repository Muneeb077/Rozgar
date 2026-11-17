import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import Database from 'better-sqlite3-multiple-ciphers';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseOpenError, initDatabase, openDatabase, type RozgarDb } from '../../../src/main/db/client';
import { appSetting } from '../../../src/main/db/schema';
import { createAppPaths, preparePrivateDirs, type AppPaths } from '../../../src/main/paths';
import { MIGRATIONS_FOLDER, fakeKeyWrapper, tempDir } from '../../helpers/security-core';

let tmp: ReturnType<typeof tempDir>;
let paths: AppPaths;
const open: RozgarDb[] = [];

async function init(wrapper = fakeKeyWrapper()): Promise<RozgarDb> {
  const db = await initDatabase({ paths, keyWrapper: wrapper, migrationsFolder: MIGRATIONS_FOLDER });
  open.push(db);
  return db;
}
const closeAll = () => {
  for (const db of open.splice(0)) {
    try {
      db.close();
    } catch {
      /* already closed */
    }
  }
};

beforeEach(() => {
  tmp = tempDir();
  paths = createAppPaths(tmp.dir);
  preparePrivateDirs(paths);
});
afterEach(() => {
  closeAll();
  tmp.cleanup();
});

describe('encrypted database', () => {
  it('creates a wrapped key and an encrypted file on first run, and applies migrations', async () => {
    const db = await init();
    db.orm.insert(appSetting).values({ key: 'probe', value: { canary: 'PLAINTEXT-CANARY-123' } }).run();
    db.sqlite.pragma('wal_checkpoint(TRUNCATE)');

    expect(existsSync(paths.dbKeyFile)).toBe(true);
    const header = readFileSync(paths.dbFile).subarray(0, 16).toString('latin1');
    expect(header).not.toBe('SQLite format 3\u0000');
    expect(readFileSync(paths.dbFile).includes('PLAINTEXT-CANARY-123')).toBe(false);
    expect(readFileSync(paths.dbFile).includes('app_setting')).toBe(false);

    const tables = db.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r) => (r as { name: string }).name);
    for (const t of ['company', 'job', 'application', 'profile', 'app_setting', '__drizzle_migrations']) {
      expect(tables).toContain(t);
    }
  });

  it('enables WAL, foreign keys and secure_delete', async () => {
    const db = await init();
    expect(db.sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.sqlite.pragma('secure_delete', { simple: true })).toBe(1);
    // FK enforcement: a job pointing at a missing company is rejected.
    expect(() =>
      db.sqlite
        .prepare(
          "INSERT INTO job (company_id, source, external_id, url, apply_url, ats_type, title, role_family, dedupe_hash) VALUES (999, 'lever', 'x', 'https://a.ca', 'https://a.ca', 'lever', 'T', 'tech', 'h')",
        )
        .run(),
    ).toThrow(/FOREIGN KEY/);
    expect(db.orm.all(sql`SELECT 1 AS one`)).toEqual([{ one: 1 }]);
  });

  it('reopens with the same OS key and keeps data; migrations are idempotent', async () => {
    const wrapper = fakeKeyWrapper();
    const db = await init(wrapper);
    db.orm.insert(appSetting).values({ key: 'k', value: 42 }).run();
    db.close();
    const again = await init(wrapper);
    expect(again.orm.select().from(appSetting).all()).toEqual([
      expect.objectContaining({ key: 'k', value: 42 }),
    ]);
    const n = again.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number };
    // One row per migration in the journal, not one per open (M2 adds migrations).
    const journal = JSON.parse(readFileSync(`${MIGRATIONS_FOLDER}/meta/_journal.json`, 'utf8')) as { entries: unknown[] };
    expect(n.n).toBe(journal.entries.length);
  });

  it('the key file never contains the raw key', async () => {
    const db = await init();
    db.close();
    const blob = readFileSync(paths.dbKeyFile);
    // The fake wrapper's output is ciphertext; there is no 64-hex-char run in it.
    expect(/[0-9a-f]{64}/.test(blob.toString('latin1'))).toBe(false);
  });

  it('fails cleanly with a different OS keychain (another user / machine)', async () => {
    (await init()).close();
    await expect(init(fakeKeyWrapper())).rejects.toThrow();
  });

  it('fails cleanly with the wrong raw key (DatabaseOpenError wrong_key)', async () => {
    (await init()).close();
    let error: unknown;
    try {
      openDatabase({ file: paths.dbFile, key: randomBytes(32), migrationsFolder: MIGRATIONS_FOLDER });
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(DatabaseOpenError);
    expect((error as DatabaseOpenError).reason).toBe('wrong_key');
    expect((error as Error).message).not.toMatch(/[0-9a-f]{32}/);
  });

  it('is unreadable without any key (plain SQLite drivers)', async () => {
    const db = await init();
    db.orm.insert(appSetting).values({ key: 'k', value: 1 }).run();
    db.close();
    const plain = new Database(paths.dbFile);
    expect(() => plain.prepare('SELECT * FROM app_setting').all()).toThrow(/not a database/);
    plain.close();
    type NodeSqlite = { DatabaseSync: new (p: string) => { exec(s: string): void; close(): void } };
    let nodeSqlite: NodeSqlite | null;
    try {
      nodeSqlite = await import('node:sqlite');
    } catch {
      nodeSqlite = null;
    }
    if (nodeSqlite) {
      const { DatabaseSync } = nodeSqlite;
      expect(() => {
        const d = new DatabaseSync(paths.dbFile);
        try {
          d.exec('SELECT * FROM app_setting');
        } finally {
          d.close();
        }
      }).toThrow();
    }
  });

  it('refuses to create a new key when the DB exists but its key file is gone', async () => {
    (await init()).close();
    rmSync(paths.dbKeyFile);
    await expect(init()).rejects.toMatchObject({ name: 'DatabaseOpenError', reason: 'key_missing' });
    expect(existsSync(paths.dbKeyFile)).toBe(false);
  });

  it('fails when the OS keychain is unavailable, without creating files', async () => {
    const w = fakeKeyWrapper();
    w.available = false;
    await expect(init(w)).rejects.toMatchObject({ name: 'KeyWrapperError' });
    expect(existsSync(paths.dbKeyFile)).toBe(false);
  });

  it('rejects a tampered key file', async () => {
    (await init()).close();
    writeFileSync(paths.dbKeyFile, 'garbage');
    await expect(init()).rejects.toThrow();
  });

  it('re-wraps the key when the OS reports a rotated key', async () => {
    const w = fakeKeyWrapper();
    (await init(w)).close();
    const before = readFileSync(paths.dbKeyFile);
    w.rotate = true;
    (await init(w)).close();
    expect(readFileSync(paths.dbKeyFile).equals(before)).toBe(false);
    w.rotate = false;
    await expect(init(w)).resolves.toBeTruthy();
  });

  it.skipIf(process.platform === 'win32')('keeps the DB, WAL and key files owner-only (0600)', async () => {
    const db = await init();
    db.orm.insert(appSetting).values({ key: 'k', value: 1 }).run();
    for (const f of [paths.dbFile, `${paths.dbFile}-wal`, paths.dbKeyFile]) {
      expect(statSync(f).mode & 0o777, f).toBe(0o600);
    }
    expect(statSync(paths.dataDir).mode & 0o777).toBe(0o700);
  });
});
