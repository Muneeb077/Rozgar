/**
 * Locations of Rozgar's private files inside the per-user app-data folder, and helpers that keep
 * them owner-only (SECURITY §4.1). Pure Node: `userData` is injected (prod: `app.getPath('userData')`).
 *
 * POSIX (macOS): directories 0700, files 0600, and a process umask of 077 so files created by
 * SQLite (WAL/SHM), Chromium or anything else also start owner-only.
 * Windows: `chmod` only toggles the read-only bit, so these calls are deliberate no-ops there. The
 * per-user `%APPDATA%` folder already carries a user-only ACL inherited from the profile directory.
 */
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface AppPaths {
  userData: string;
  /** Holds the SQLCipher database and its WAL/SHM files. */
  dataDir: string;
  dbFile: string;
  /** SQLCipher key, wrapped by the OS keychain (`safeStorage`). */
  dbKeyFile: string;
  /** AES-256-GCM key for field-level encryption (`profile.value_encrypted`), wrapped likewise. */
  fieldKeyFile: string;
  /** API keys / tokens, each value wrapped by `safeStorage`. */
  secretsFile: string;
  logsDir: string;
}

export function createAppPaths(userData: string): AppPaths {
  const dataDir = join(userData, 'data');
  return {
    userData,
    dataDir,
    dbFile: join(dataDir, 'rozgar.db'),
    dbKeyFile: join(userData, 'db.key.enc'),
    fieldKeyFile: join(userData, 'field.key.enc'),
    secretsFile: join(userData, 'secrets.enc.json'),
    logsDir: join(userData, 'logs'),
  };
}

export const PRIVATE_DIR_MODE = 0o700;
export const PRIVATE_FILE_MODE = 0o600;

const isPosix = (platform: NodeJS.Platform = process.platform) => platform !== 'win32';

/** Sets the process umask to 077 on POSIX (every new file/dir is owner-only). No-op on Windows. */
export function applyPrivateUmask(platform: NodeJS.Platform = process.platform): void {
  if (isPosix(platform)) process.umask(0o077);
}

/** Creates `dir` (recursively) and makes it 0700 on POSIX. */
export function ensurePrivateDir(dir: string, platform: NodeJS.Platform = process.platform): void {
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
  if (isPosix(platform)) chmodSync(dir, PRIVATE_DIR_MODE);
}

/** Makes an existing file 0600 on POSIX; ignores a missing file. */
export function makeFilePrivate(file: string, platform: NodeJS.Platform = process.platform): void {
  if (!isPosix(platform)) return;
  try {
    chmodSync(file, PRIVATE_FILE_MODE);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/**
 * Atomically writes `data` to `file` with mode 0600: write a sibling temp file, fsync, rename. A crash
 * mid-write leaves the old file intact, never a truncated key or secrets file.
 */
export function writePrivateFileAtomic(
  file: string,
  data: string | Uint8Array,
  platform: NodeJS.Platform = process.platform,
): void {
  ensurePrivateDir(dirname(file), platform);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    const fd = openSync(tmp, 'w', PRIVATE_FILE_MODE);
    try {
      writeSync(fd, typeof data === 'string' ? Buffer.from(data, 'utf8') : data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    makeFilePrivate(tmp, platform);
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** Creates userData and every private subdirectory with owner-only permissions. */
export function preparePrivateDirs(paths: AppPaths, platform: NodeJS.Platform = process.platform): void {
  ensurePrivateDir(paths.userData, platform);
  ensurePrivateDir(paths.dataDir, platform);
  ensurePrivateDir(paths.logsDir, platform);
}
