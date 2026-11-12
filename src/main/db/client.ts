/**
 * Encrypted SQLite (SQLCipher via `better-sqlite3-multiple-ciphers`) + Drizzle (SECURITY §4.1,
 * SYSTEM_DESIGN §2 "Data stores").
 *
 * - The 256-bit key is random, created on first run and stored only wrapped (`db.key.enc`).
 * - It is applied as a raw key (`x'…'`, no passphrase KDF) with SQLCipher 4 parameters.
 * - A wrong or missing key fails cleanly with `DatabaseOpenError`, before migrations run.
 * - WAL journal, `foreign_keys=ON`, `secure_delete=ON`; migrations from `src/main/db/migrations`.
 *
 * Note: `drizzle-orm/better-sqlite3` imports `better-sqlite3`; the build (electron-vite, vitest) and
 * tsconfig alias that name to `better-sqlite3-multiple-ciphers`, so the unencrypted driver is never
 * installed or loaded. See docs/loop/M1/NOTES-security-core.md.
 */
import { existsSync } from 'node:fs';
import Database from 'better-sqlite3-multiple-ciphers';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { makeFilePrivate, type AppPaths } from '../paths';
import type { KeyWrapper } from '../secrets/key-wrapper';
import { KEY_BYTES, loadOrCreateWrappedKey } from '../secrets/wrapped-key';
import { schema } from './schema';

export type RozgarOrm = BetterSQLite3Database<typeof schema>;
export type SqliteConnection = InstanceType<typeof Database>;

export interface RozgarDb {
  orm: RozgarOrm;
  /** Raw connection, for pragmas and tests. Repositories should use `orm`. */
  sqlite: SqliteConnection;
  close(): void;
}

/** Why the database could not be opened. Messages are user-facing and contain no key material. */
export class DatabaseOpenError extends Error {
  constructor(
    readonly reason: 'wrong_key' | 'key_missing' | 'corrupt' | 'migration_failed',
    message: string,
  ) {
    super(message);
    this.name = 'DatabaseOpenError';
  }
}

export interface OpenDatabaseOptions {
  file: string;
  key: Uint8Array;
  migrationsFolder: string;
}

function applyKey(sqlite: SqliteConnection, key: Uint8Array): void {
  if (key.length !== KEY_BYTES) throw new DatabaseOpenError('wrong_key', 'Database key has the wrong size');
  sqlite.pragma(`cipher='sqlcipher'`);
  sqlite.pragma('legacy=4');
  // Raw 256-bit key: hex only, so no quoting issue can arise.
  sqlite.pragma(`key="x'${Buffer.from(key).toString('hex')}'"`);
}

/** Opens (creating if needed) the encrypted database and applies pending migrations. */
export function openDatabase({ file, key, migrationsFolder }: OpenDatabaseOptions): RozgarDb {
  const sqlite = new Database(file);
  try {
    applyKey(sqlite, key);
    try {
      // Any read forces decryption of page 1; a wrong key surfaces here as SQLITE_NOTADB.
      sqlite.prepare('SELECT count(*) FROM sqlite_master').get();
    } catch (err) {
      const code = (err as { code?: string }).code;
      throw code === 'SQLITE_NOTADB'
        ? new DatabaseOpenError('wrong_key', 'The database could not be unlocked with the stored key')
        : new DatabaseOpenError('corrupt', 'The database file could not be read');
    }
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');
    sqlite.pragma('secure_delete = ON');
    sqlite.pragma('busy_timeout = 5000');

    const orm = drizzle({ client: sqlite, schema });
    try {
      migrate(orm, { migrationsFolder });
    } catch (err) {
      const kind = err instanceof Error ? err.name : typeof err;
      throw new DatabaseOpenError('migration_failed', `Database migration failed (${kind})`);
    }
    for (const f of [file, `${file}-wal`, `${file}-shm`]) makeFilePrivate(f);
    return { orm, sqlite, close: () => sqlite.close() };
  } catch (err) {
    sqlite.close();
    throw err;
  }
}

export interface InitDatabaseOptions {
  paths: Pick<AppPaths, 'dbFile' | 'dbKeyFile'>;
  keyWrapper: KeyWrapper;
  migrationsFolder: string;
}

/**
 * Loads (or on first run creates) the wrapped DB key and opens the database. If the database exists
 * but its key file is gone, nothing is created: a fresh key could never open the existing data.
 */
export async function initDatabase({ paths, keyWrapper, migrationsFolder }: InitDatabaseOptions): Promise<RozgarDb> {
  const dbExists = existsSync(paths.dbFile);
  if (dbExists && !existsSync(paths.dbKeyFile)) {
    throw new DatabaseOpenError('key_missing', 'The database key file is missing');
  }
  const key = await loadOrCreateWrappedKey(paths.dbKeyFile, keyWrapper, { create: !dbExists });
  try {
    return openDatabase({ file: paths.dbFile, key, migrationsFolder });
  } finally {
    key.fill(0);
  }
}
