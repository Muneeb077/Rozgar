/**
 * The keychain item that unlocks Rozgar's data was deleted or replaced (2026-11-18: a packaged test
 * run deleted a user's real "rozgar Safe Storage" item). Startup must say what happened and offer
 * "Start fresh", which moves the unreadable data aside (never deletes it) so the next start is clean.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeStartupError, initCore, moveAsideLocalData } from '../../../src/main/db/bootstrap';
import { DatabaseOpenError } from '../../../src/main/db/client';
import { createSafeStorageKeyWrapper, KeyWrapperError, type SafeStorageLike } from '../../../src/main/secrets/key-wrapper';
import { MIGRATIONS_FOLDER, tempDir } from '../../helpers/security-core';

/** A stand-in for Electron's safeStorage whose OS key ("the keychain item") can be swapped. */
function fakeSafeStorage(osKey: Buffer): SafeStorageLike {
  return {
    isAsyncEncryptionAvailable: () => Promise.resolve(true),
    encryptStringAsync(plain: string) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', osKey, iv);
      const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return Promise.resolve(Buffer.concat([iv, c.getAuthTag(), body]));
    },
    decryptStringAsync(blob: Buffer) {
      const d = createDecipheriv('aes-256-gcm', osKey, blob.subarray(0, 12));
      d.setAuthTag(blob.subarray(12, 28));
      // Throws for another key, like macOS when the item was replaced.
      const result = Buffer.concat([d.update(blob.subarray(28)), d.final()]).toString('utf8');
      return Promise.resolve({ result, shouldReEncrypt: false });
    },
  };
}

let root: ReturnType<typeof tempDir>;
let userData: string;
beforeEach(() => {
  root = tempDir('rozgar-keyrepl-');
  userData = join(root.dir, 'rozgar');
  mkdirSync(userData, { mode: 0o700 });
});
afterEach(() => root.cleanup());

const start = (osKey: Buffer) =>
  initCore({ userData, keyWrapper: createSafeStorageKeyWrapper(fakeSafeStorage(osKey)), migrationsFolder: MIGRATIONS_FOLDER, version: '0.1.0' });

describe('a replaced keychain key', () => {
  it('fails with a "key replaced" reason, offers Start fresh, and Start fresh gives a clean start without deleting anything', async () => {
    const original = randomBytes(32);
    const core = await start(original);
    core.settings.set({ latex: { compiler: 'pdflatex' } });
    core.close();

    // The keychain item is replaced: the saved keys no longer unwrap.
    const replacement = randomBytes(32);
    const err = await start(replacement).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(KeyWrapperError);
    expect((err as KeyWrapperError).reason).toBe('unwrap');
    const msg = describeStartupError(err);
    expect(msg.startFresh).toBe(true);
    expect(msg.detail).toMatch(/Deny/);
    expect(msg.detail).toMatch(/Always Allow/);
    expect(msg.detail).toMatch(/backup folder/);
    expect(msg.detail).toMatch(/nothing is deleted/);
    expect(msg.detail).not.toMatch(/\/Users|[0-9a-f]{32}/);

    writeFileSync(join(userData, 'SingletonLock'), '');
    const before = readdirSync(userData).filter((n) => n !== 'SingletonLock').sort();
    const backup = moveAsideLocalData(userData, new Date('2026-11-18T17:31:50Z'));
    expect(dirname(backup)).toBe(dirname(userData));
    expect(basename(backup)).toBe('rozgar-unreadable-2026-11-18-17-31-50');
    expect(statSync(backup).mode & 0o777).toBe(0o700);
    expect(readdirSync(backup).sort()).toEqual(before);
    // The single-instance lock stays; nothing else is left behind.
    expect(readdirSync(userData)).toEqual(['SingletonLock']);

    // The next start (with the replacement key) is a fresh profile.
    const fresh = await start(replacement);
    expect(fresh.settings.get().latex.compiler).not.toBe('pdflatex');
    fresh.close();

    // A second Start fresh at the same second gets its own folder.
    const again = moveAsideLocalData(userData, new Date('2026-11-18T17:31:50Z'));
    expect(basename(again)).toBe('rozgar-unreadable-2026-11-18-17-31-50-2');
    expect(existsSync(backup)).toBe(true);
  });

  it('only unreadable-data errors offer Start fresh', () => {
    for (const reason of ['unwrap', 'malformed', 'missing'] as const) expect(describeStartupError(new KeyWrapperError('x', reason)).startFresh).toBe(true);
    for (const reason of ['unavailable', 'wrap'] as const) {
      const m = describeStartupError(new KeyWrapperError('x', reason));
      expect(m.startFresh).toBeUndefined();
      expect(m.detail).toMatch(/not available/);
    }
    expect(describeStartupError(new DatabaseOpenError('wrong_key', 'x')).startFresh).toBe(true);
    expect(describeStartupError(new DatabaseOpenError('key_missing', 'x')).startFresh).toBe(true);
    expect(describeStartupError(new DatabaseOpenError('migration_failed', 'x')).startFresh).toBeUndefined();
    expect(describeStartupError(new DatabaseOpenError('corrupt', 'x')).startFresh).toBeUndefined();
  });
});
