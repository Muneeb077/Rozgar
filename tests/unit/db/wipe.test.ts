/** B1-B04 (wipe completeness, keychain item) and TesterB note 4 (main-side wipe confirmation). */
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WIPE_DESCRIPTION, initCore, wipeLocalData } from '../../../src/main/db/bootstrap';
import { WIPE_CANCELLED_MESSAGE, createWipeHandler } from '../../../src/main/db/wipe';
import { IpcHandlerError } from '../../../src/main/ipc/router';
import { createNullLogger } from '../../../src/main/log/logger';
import { MIGRATIONS_FOLDER, fakeKeyWrapper, tempDir } from '../../helpers/security-core';

let tmp: ReturnType<typeof tempDir>;
beforeEach(() => {
  tmp = tempDir('rozgar-wipe-');
});
afterEach(() => tmp.cleanup());

describe('wipeLocalData', () => {
  it('removes orphaned *.tmp files and Chromium data, keeps the single-instance lock, destroys the OS key', async () => {
    const core = await initCore({ userData: tmp.dir, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER, version: '0.1.0' });
    core.close();
    writeFileSync(join(tmp.dir, 'db.key.enc.1.2.tmp'), 'wrapped');
    mkdirSync(join(tmp.dir, 'Session Storage'));
    writeFileSync(join(tmp.dir, 'Session Storage', 'LOG'), 'x');
    writeFileSync(join(tmp.dir, 'Cookies'), 'x');
    writeFileSync(join(tmp.dir, 'Local State'), '{}');
    if (process.platform !== 'win32') symlinkSync('host-123', join(tmp.dir, 'SingletonLock'));
    const destroy = vi.fn(() => Promise.resolve(true));
    const removed = await wipeLocalData(core.paths, core.secrets, { keyWrapper: { destroy } });
    expect(destroy).toHaveBeenCalledOnce();
    expect(removed).toEqual(expect.arrayContaining(['secrets', 'database', 'database key', 'field key', 'logs', 'unfinished writes', 'app window data', 'keychain item']));
    expect(readdirSync(tmp.dir)).toEqual(process.platform === 'win32' ? [] : ['SingletonLock']);
  });

  it('reports a key that could not be destroyed and never throws for it', async () => {
    const core = await initCore({ userData: tmp.dir, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER, version: '0.1.0' });
    core.close();
    const removed = await wipeLocalData(core.paths, core.secrets, { keyWrapper: { destroy: () => Promise.reject(new Error('x')) } });
    expect(removed).toContain('keychain item (not removed)');
    expect(existsSync(core.paths.dbFile)).toBe(false);
  });
});

describe('data.wipe handler', () => {
  function deps(confirm: boolean | Error, gmailRevoked = true) {
    const calls: string[] = [];
    const handler = createWipeHandler<string>({
      confirm: vi.fn((sender: string, items: readonly string[]) => {
        calls.push(`confirm:${sender}:${items.length}`);
        return confirm instanceof Error ? Promise.reject(confirm) : Promise.resolve(confirm);
      }),
      clearSession: () => {
        calls.push('clearSession');
        return Promise.resolve();
      },
      close: () => calls.push('close'),
      wipe: () => {
        calls.push('wipe');
        return Promise.resolve({ gmailRevoked });
      },
      restart: () => calls.push('restart'),
      log: createNullLogger(),
    });
    return { handler, calls };
  }

  it('asks main’s own confirmation (listing what is deleted) for the requesting sender, then wipes', async () => {
    const { handler, calls } = deps(true);
    await expect(handler('win-1')).resolves.toEqual({ ok: true, gmailRevoked: true });
    expect(calls).toEqual([`confirm:win-1:${WIPE_DESCRIPTION.length}`, 'close', 'clearSession', 'wipe', 'restart']);
    // Once confirmed and done, it cannot run again in this process.
    await expect(handler('win-1')).rejects.toBeInstanceOf(IpcHandlerError);
  });

  it('cancel, or a failing dialog, deletes nothing', async () => {
    for (const answer of [false, new Error('no window')]) {
      const { handler, calls } = deps(answer);
      await expect(handler('win-1')).rejects.toThrow(WIPE_CANCELLED_MESSAGE);
      expect(calls).toEqual([`confirm:win-1:${WIPE_DESCRIPTION.length}`]);
    }
  });

  it('B2-R08: reports a Gmail token Google did not revoke; local data is still wiped and the app restarts', async () => {
    const { handler, calls } = deps(true, false);
    await expect(handler('win-1')).resolves.toEqual({ ok: true, gmailRevoked: false });
    expect(calls).toEqual([`confirm:win-1:${WIPE_DESCRIPTION.length}`, 'close', 'clearSession', 'wipe', 'restart']);
  });
});
