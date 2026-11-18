/**
 * Packaged test runs must never delete a real installed Rozgar's "rozgar Safe Storage" keychain item
 * (2026-11-18: one did, and the user's saved data became unreadable). The guard records whether the
 * item existed when the run started; if so it refuses. `spawnSync` is mocked: no real keychain access.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const keychain = { exists: false, deletes: 0 };
vi.mock('node:child_process', () => ({
  spawnSync: (_cmd: string, args: string[]) => {
    if (args[0] === 'find-generic-password') return { status: keychain.exists ? 0 : 44 };
    if (args[0] === 'delete-generic-password') {
      keychain.deletes += 1;
      const had = keychain.exists;
      keychain.exists = false;
      return { status: had ? 0 : 44 };
    }
    return { status: 1 };
  },
}));

type Guard = { deleteKeychainItem: () => boolean; resetKeychainGuardForTests: () => void; USER_KEYCHAIN_MESSAGE: string };
// @ts-expect-error -- plain .mjs release script without type declarations
const guard = (await import('../../../scripts/release/keychain-guard.mjs')) as Guard;

const darwin = process.platform === 'darwin';
beforeEach(() => {
  keychain.exists = false;
  keychain.deletes = 0;
  delete process.env['ROZGAR_ALLOW_KEYCHAIN_RESET'];
  guard.resetKeychainGuardForTests();
});

describe.skipIf(!darwin)('keychain guard', () => {
  it('refuses, without deleting, when the item existed before the run (an installed Rozgar)', () => {
    keychain.exists = true;
    expect(() => guard.deleteKeychainItem()).toThrow(/installed Rozgar/);
    expect(keychain.deletes).toBe(0);
    // Still refuses later in the same run.
    expect(() => guard.deleteKeychainItem()).toThrow(guard.USER_KEYCHAIN_MESSAGE);
    expect(keychain.exists).toBe(true);
  });

  it('deletes only items this run created', () => {
    expect(guard.deleteKeychainItem()).toBe(false); // nothing there at the start
    keychain.exists = true; // the packaged app created it during the run
    expect(guard.deleteKeychainItem()).toBe(true);
    expect(keychain.exists).toBe(false);
  });

  it('ROZGAR_ALLOW_KEYCHAIN_RESET=1 is the explicit override', () => {
    keychain.exists = true;
    process.env['ROZGAR_ALLOW_KEYCHAIN_RESET'] = '1';
    expect(guard.deleteKeychainItem()).toBe(true);
  });
});

describe('every packaged harness goes through the guard', () => {
  const root = join(import.meta.dirname, '..', '..', '..');
  const read = (p: string) => readFileSync(join(root, p), 'utf8');
  it.each([
    'scripts/release/install-test.mjs',
    'scripts/release/make-test-build.mjs',
    'tests/e2e/helpers/packaged.ts',
    'tests/e2e/m4-2-install.spec.ts',
    'tests/e2e/m4-testerB-ispackaged-spoof.spec.ts',
  ])('%s deletes the item only via keychain-guard.mjs', (f) => {
    const src = read(f);
    expect(src).toContain('keychain-guard.mjs');
    expect(src).not.toMatch(/delete-generic-password/);
  });
});
