/**
 * Startup of the security core, free of Electron imports (the caller injects the `KeyWrapper` and
 * `userData`): private dirs → logger → encrypted DB + migrations → field key (+ the one-time answer
 * encryption, B4-X01) → secrets → settings →
 * HttpClient. Errors become one clear, user-facing message (`describeStartupError`).
 */
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createHttpClient, createRateLimiter, type RozgarHttpClient } from '../net';
import { createLogger, type Logger } from '../log/logger';
import { applyPrivateUmask, createAppPaths, preparePrivateDirs, type AppPaths } from '../paths';
import { KeyWrapperError, type KeyWrapper } from '../secrets/key-wrapper';
import { SecretsStoreError, createSecretsStore, type SecretsStore } from '../secrets/store';
import { loadOrCreateWrappedKey } from '../secrets/wrapped-key';
import { createSettingsStore, type SettingsStore } from '../settings/store';
import { DatabaseOpenError, initDatabase, type RozgarDb } from './client';
import { encryptPlaintextAnswers } from './answer-crypto';
import { createFieldCipher, type FieldCipher } from './field-crypto';

export interface CoreOptions {
  userData: string;
  keyWrapper: KeyWrapper;
  migrationsFolder: string;
  version: string;
  /** Mirror logs to stderr (development). */
  consoleLog?: boolean;
}

export interface Core {
  paths: AppPaths;
  log: Logger;
  db: RozgarDb;
  /** For `profile.value_encrypted` (AAD = field name) and the `answer` table (B4-X01). */
  fieldCipher: FieldCipher;
  /** Full store: `getForUse` is for main-process services only, never for IPC handlers. */
  secrets: SecretsStore;
  settings: SettingsStore;
  /** Shared outbound client (allowlist, DNS checks, caps, per-host rate limit). */
  http: RozgarHttpClient;
  /** The OS key wrapper the core was started with (wipe uses `destroy`). */
  keyWrapper: KeyWrapper;
  close(): void;
}

export async function initCore(options: CoreOptions): Promise<Core> {
  applyPrivateUmask();
  const paths = createAppPaths(options.userData);
  preparePrivateDirs(paths);
  const log = createLogger({ dir: paths.logsDir, console: options.consoleLog ?? false });
  log.info('starting', { version: options.version, platform: process.platform });

  let db: RozgarDb;
  try {
    db = await initDatabase({ paths, keyWrapper: options.keyWrapper, migrationsFolder: options.migrationsFolder });
  } catch (err) {
    log.error('database open failed', { error: err });
    throw err;
  }
  try {
    const fieldKey = await loadOrCreateWrappedKey(paths.fieldKeyFile, options.keyWrapper);
    const fieldCipher = createFieldCipher(fieldKey);
    fieldKey.fill(0);
    // B4-X01 (migration 0008): one-time, idempotent encryption of answers stored as plain text.
    const converted = encryptPlaintextAnswers(db.sqlite, fieldCipher);
    if (converted > 0) log.info('screening answers encrypted', { rows: converted });
    const secrets = createSecretsStore({
      file: paths.secretsFile,
      keyWrapper: options.keyWrapper,
      onSecretValue: (v) => log.redactor.addSecret(v),
    });
    // Fail early on an unreadable secrets file rather than on first use.
    secrets.configured();
    const settings = createSettingsStore(db.orm, log.child('settings'));
    settings.get();
    const http = createHttpClient({
      version: options.version,
      rateLimiter: createRateLimiter(),
      log: log.child('net'),
    });
    log.info('database opened', { migrations: 'applied' });
    return {
      paths,
      log,
      db,
      fieldCipher,
      secrets,
      settings,
      http,
      keyWrapper: options.keyWrapper,
      close: () => db.close(),
    };
  } catch (err) {
    log.error('startup failed', { error: err });
    db.close();
    throw err;
  }
}

export interface StartupErrorMessage {
  title: string;
  detail: string;
  /**
   * The existing data cannot be opened with the key now in the keychain: offer "Start fresh", which
   * moves the old data aside (never deletes it) and sets Rozgar up again.
   */
  startFresh?: true;
}

/** Explains a stored key that no longer opens, and what "Start fresh" does. */
const KEY_REPLACED_DETAIL =
  'Rozgar could not unlock your saved data with the key in your macOS keychain ("rozgar Safe Storage"). ' +
  'If macOS just asked for keychain access and you clicked Deny, choose Quit, open Rozgar again and click Always Allow. ' +
  'If the keychain item was deleted or replaced (for example by a reinstall, a keychain reset, or a copy from another Mac), ' +
  'the saved data can no longer be opened. Start fresh moves it into a backup folder next to it (nothing is deleted) and runs the first-time setup again. ' +
  'Your resume file and Tracker.xlsx are not affected.';

/** User-facing text for a startup failure. Never includes paths, keys or secret values. */
export function describeStartupError(err: unknown): StartupErrorMessage {
  const title = 'Rozgar could not start';
  if (err instanceof DatabaseOpenError) {
    switch (err.reason) {
      case 'wrong_key':
        return {
          title,
          startFresh: true,
          detail:
            'Your local database could not be unlocked with the key stored in this computer’s keychain. ' +
            'This happens if the data was copied from another user account or computer. Your data was not changed.',
        };
      case 'key_missing':
        return {
          title,
          startFresh: true,
          detail: 'The key for your local database is missing, so the database cannot be opened. Your data was not changed.',
        };
      case 'migration_failed':
        return { title, detail: 'Your local database could not be upgraded to this version of Rozgar. Your data was not changed.' };
      default:
        return { title, detail: 'Your local database file could not be read. It may be damaged.' };
    }
  }
  if (err instanceof KeyWrapperError) {
    if (err.reason === 'unwrap' || err.reason === 'malformed' || err.reason === 'missing') return { title, detail: KEY_REPLACED_DETAIL, startFresh: true };
    return {
      title,
      detail: 'Rozgar needs the system keychain (macOS Keychain / Windows Data Protection) to protect your data, and it is not available.',
    };
  }
  if (err instanceof SecretsStoreError) {
    return { title, detail: 'The file holding your saved API keys could not be read.' };
  }
  return { title, detail: 'An unexpected error occurred while opening your local data. Details are in the log file.' };
}

/** What a wipe deletes, in words for the confirmation dialog (SECURITY §4.12 "shows exactly what"). */
export const WIPE_DESCRIPTION: readonly string[] = [
  'Your local database (profile, content pool, jobs, applications, settings)',
  'The encryption keys for the database and protected profile fields',
  'All saved API keys and tokens',
  'All log files',
  'Browser storage and caches kept by the app window',
  'The app’s key in the system keychain (packaged app on macOS)',
];

/**
 * Chromium's single-instance lock files in userData (`SingletonLock`, `SingletonCookie`,
 * `SingletonSocket`). They hold only a host name and PID, and the running app still needs them.
 */
const KEEP_IN_USER_DATA = /^Singleton(Lock|Cookie|Socket)$/;

/**
 * "Start fresh" after an unreadable-data startup error: moves everything in userData (except the
 * single-instance lock files) into a new owner-only sibling folder `<userData>-unreadable-<time>` and
 * returns its path. Nothing is deleted, so the data can still be restored if the old keychain item
 * comes back (for example from a Time Machine backup of the login keychain).
 */
export function moveAsideLocalData(userData: string, now: Date = new Date()): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, '-');
  let dest = `${userData}-unreadable-${stamp}`;
  for (let n = 2; ; n++) {
    try {
      mkdirSync(dest, { mode: 0o700 });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || n > 100) throw e;
      dest = `${userData}-unreadable-${stamp}-${n}`;
    }
  }
  for (const name of readdirSync(userData).filter((n) => !KEEP_IN_USER_DATA.test(n))) renameSync(join(userData, name), join(dest, name));
  return dest;
}

export interface WipeOptions {
  /** Removes the OS key that wraps Rozgar's keys (`KeyWrapper.destroy`); skipped when absent. */
  keyWrapper?: Pick<KeyWrapper, 'destroy'>;
}

/**
 * Deletes everything the app holds today (SECURITY §4.12): secrets, the DB folder, both wrapped keys,
 * logs, then every other entry in userData (crash-orphaned `*.tmp` atomic-write files, Chromium
 * profile data such as `Local Storage`, `Session Storage`, caches, `Cookies`, `Local State`), except
 * the single-instance lock files. Finally the OS keychain item, when the key wrapper can remove it.
 * The caller closes the core (and clears the Electron session) first, and restarts the app afterwards.
 * Returns what was removed; an entry that cannot be removed (Windows file locks) is reported as
 * `"<label> (not removed)"` and the wipe continues.
 */
export async function wipeLocalData(
  paths: AppPaths,
  secrets: Pick<SecretsStore, 'clearAll'>,
  options: WipeOptions = {},
): Promise<string[]> {
  await secrets.clearAll();
  const removed: string[] = ['secrets'];
  const remove = (label: string, p: string): void => {
    try {
      rmSync(p, { recursive: true, force: true, maxRetries: 2 });
      if (!removed.includes(label)) removed.push(label);
    } catch {
      removed.push(`${label} (not removed)`);
    }
  };
  const targets: [string, string][] = [
    ['secrets', paths.secretsFile],
    ['database', paths.dataDir],
    ['database key', paths.dbKeyFile],
    ['field key', paths.fieldKeyFile],
    ['logs', paths.logsDir],
  ];
  for (const [label, p] of targets) remove(label, p);

  let rest: string[] = [];
  try {
    rest = readdirSync(paths.userData).filter((name) => !KEEP_IN_USER_DATA.test(name));
  } catch {
    // userData is gone already.
  }
  for (const name of rest) remove(name.endsWith('.tmp') ? 'unfinished writes' : 'app window data', join(paths.userData, name));

  if (options.keyWrapper?.destroy) {
    try {
      removed.push((await options.keyWrapper.destroy()) ? 'keychain item' : 'keychain item (not removed)');
    } catch {
      removed.push('keychain item (not removed)');
    }
  }
  return removed;
}
