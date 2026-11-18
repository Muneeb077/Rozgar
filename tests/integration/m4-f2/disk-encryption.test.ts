/**
 * M4-F2, B4-05 (SECURITY §4.1): a one-time `info` notice recommending FileVault when macOS reports it
 * off, against the real notice store (encrypted test DB). The `fdesetup status` probe is injected; no
 * process is started. Unknown = no notice; dismissal is permanent; Windows is skipped.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createNoticeStore, type NoticeStore } from '../../../src/main/app-notices';
import { checkDiskEncryption, DISK_ENCRYPTION_MESSAGE, DISK_ENCRYPTION_NOTICE_ID, parseFdesetupStatus } from '../../../src/main/readiness';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { tempDir } from '../../helpers/security-core';

const root = join(import.meta.dirname, '..', '..', '..');

let t: TestDb;
let dir: { dir: string; cleanup(): void };
let store: NoticeStore;
beforeEach(async () => {
  t = await openTestDb('rozgar-m4f2-fv-');
  dir = tempDir('rozgar-m4f2-fv-ud-');
  store = createNoticeStore({ orm: t.db.orm, userData: dir.dir });
});
afterEach(() => {
  t.cleanup();
  dir.cleanup();
});

const run = (stdout: string | Error, platform: NodeJS.Platform = 'darwin') =>
  checkDiskEncryption({ platform, fdesetupStatus: () => (stdout instanceof Error ? Promise.reject(stdout) : Promise.resolve(stdout)), notices: store });
const shown = () => store.list().filter((n) => n.id === DISK_ENCRYPTION_NOTICE_ID);

describe('parseFdesetupStatus', () => {
  it('reads On / Off; in-progress and anything else is unknown', () => {
    expect(parseFdesetupStatus('FileVault is On.\n')).toBe('on');
    expect(parseFdesetupStatus('FileVault is Off.\n')).toBe('off');
    expect(parseFdesetupStatus('FileVault is Off.\nDeferred enablement appears to be active for user \'x\'.\n')).toBe('off');
    expect(parseFdesetupStatus('FileVault is On.\nEncryption in progress: Percent completed = 42.0\n')).toBe('unknown');
    expect(parseFdesetupStatus('FileVault is Off.\nDecryption in progress: Percent completed = 10.0\n')).toBe('unknown');
    expect(parseFdesetupStatus('')).toBe('unknown');
    expect(parseFdesetupStatus('Error: something\n')).toBe('unknown');
    expect(parseFdesetupStatus('FileVault is Offish.')).toBe('unknown');
  });
});

describe('B4-05: FileVault recommendation', () => {
  it('FileVault off: one info notice that recommends FileVault (and names BitLocker); repeated checks add nothing', async () => {
    expect(await run('FileVault is Off.\n')).toBe('off');
    expect(await run('FileVault is Off.\n')).toBe('off');
    const n = shown();
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ kind: 'info', message: DISK_ENCRYPTION_MESSAGE });
    expect(n[0]!.message).toMatch(/FileVault/);
    expect(n[0]!.message).toMatch(/BitLocker/);
    expect(n[0]!.message).toMatch(/System Settings/);
  });

  it('dismissed: never shown again, even when FileVault is reported on and later off again', async () => {
    await run('FileVault is Off.\n');
    store.dismiss(DISK_ENCRYPTION_NOTICE_ID);
    expect(shown()).toEqual([]);
    await run('FileVault is Off.\n');
    expect(shown()).toEqual([]);
    await run('FileVault is On.\n');
    await run('FileVault is Off.\n');
    expect(shown()).toEqual([]);
  });

  it('a shown notice is withdrawn once FileVault is on', async () => {
    await run('FileVault is Off.\n');
    expect(shown()).toHaveLength(1);
    expect(await run('FileVault is On.\n')).toBe('on');
    expect(shown()).toEqual([]);
  });

  it('FileVault on, unknown output or a failing probe: no notice', async () => {
    expect(await run('FileVault is On.\n')).toBe('on');
    expect(await run('garbage')).toBe('unknown');
    expect(await run(new Error('spawn /usr/bin/fdesetup ENOENT'))).toBe('unknown');
    expect(shown()).toEqual([]);
  });

  it('Windows and Linux: skipped without running a probe', async () => {
    let probed = 0;
    for (const platform of ['win32', 'linux'] as const) {
      const r = await checkDiskEncryption({
        platform,
        fdesetupStatus: () => {
          probed++;
          return Promise.resolve('FileVault is Off.\n');
        },
        notices: store,
      });
      expect(r).toBe('unknown');
    }
    expect(probed).toBe(0);
    expect(shown()).toEqual([]);
  });

  it('a notice store that throws does not fail the check', async () => {
    const broken = { raise: () => { throw new Error('db closed'); }, resolve: () => { throw new Error('db closed'); }, list: () => { throw new Error('db closed'); } };
    await expect(checkDiskEncryption({ platform: 'darwin', fdesetupStatus: () => Promise.resolve('FileVault is Off.\n'), notices: broken })).resolves.toBe('off');
  });

  it('main runs the check at start-up with the fixed fdesetup path, no shell, a timeout, into the app notice store', () => {
    const index = readFileSync(join(root, 'src', 'main', 'index.ts'), 'utf8');
    const block = index.slice(index.indexOf('void checkDiskEncryption({'), index.indexOf("log.info('disk encryption'"));
    expect(block).toMatch(/platform: process\.platform/);
    expect(block).toMatch(/execFile\('\/usr\/bin\/fdesetup', \['status'\], \{ timeout: 5_000, shell: false, encoding: 'utf8' \}/);
    expect(block).toMatch(/notices: noticeStore/);
  });
});
