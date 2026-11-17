/**
 * M1 retest B: B1-B04 (wipe completeness) and TesterB note 4 (native confirmation in main).
 */
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initCore, wipeLocalData } from '../../../src/main/db/bootstrap';
import { WIPE_CANCELLED_MESSAGE, WIPE_RESETTING_MESSAGE, createWipeGate, createWipeHandler, gateHandlers } from '../../../src/main/db/wipe';
import { IpcHandlerError, createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createNullLogger } from '../../../src/main/log/logger';
import { registerSecretsHandlers } from '../../../src/main/secrets/handlers';
import { toSecretsWriter } from '../../../src/main/secrets/store';
import { registerSettingsHandlers } from '../../../src/main/settings/handlers';
import { MIGRATIONS_FOLDER, fakeKeyWrapper, tempDir } from '../../helpers/security-core';

let tmp: ReturnType<typeof tempDir>;
let outside: ReturnType<typeof tempDir>;
beforeEach(() => {
  tmp = tempDir('rozgar-rb-wipe-');
  outside = tempDir('rozgar-rb-outside-');
});
afterEach(() => {
  tmp.cleanup();
  outside.cleanup();
});

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

describe('data.wipe handler: the renderer cannot get past main’s confirmation', () => {
  function handler(confirm: (s: string) => Promise<boolean>) {
    const calls: string[] = [];
    const wipe = createWipeHandler<string>({
      confirm: (s) => confirm(s),
      clearSession: () => Promise.resolve(void calls.push('clearSession')),
      close: () => void calls.push('close'),
      wipe: () => Promise.resolve((calls.push('wipe'), { gmailRevoked: true })),
      restart: () => void calls.push('restart'),
      log: createNullLogger(),
    });
    return { wipe, calls };
  }

  it('a second wipe while the dialog is open is refused and does not open a second dialog', async () => {
    const d = deferred<boolean>();
    const confirm = vi.fn(() => d.promise);
    const { wipe, calls } = handler(confirm);
    const first = wipe('win');
    const second = await wipe('win').catch((e: unknown) => e);
    expect(second).toBeInstanceOf(IpcHandlerError);
    expect(confirm).toHaveBeenCalledTimes(1);
    d.resolve(false);
    await expect(first).rejects.toThrow(WIPE_CANCELLED_MESSAGE);
    expect(calls).toEqual([]);
  });

  it('a burst of 50 calls deletes nothing until the user confirms, then wipes exactly once', async () => {
    const d = deferred<boolean>();
    const { wipe, calls } = handler(() => d.promise);
    const all = Array.from({ length: 50 }, () => wipe('win').catch((e: unknown) => e));
    expect(calls).toEqual([]);
    d.resolve(true);
    const results = await Promise.all(all);
    expect(results.filter((r) => r && typeof r === 'object' && 'ok' in r)).toHaveLength(1);
    expect(calls).toEqual(['close', 'clearSession', 'wipe', 'restart']);
    // After a completed wipe, further calls are refused (no second dialog / restart).
    await expect(wipe('win')).rejects.toBeInstanceOf(IpcHandlerError);
  });

  it('a dialog that throws or never gets a window counts as cancel, and a later wipe can ask again', async () => {
    let n = 0;
    const { wipe, calls } = handler(() => (++n === 1 ? Promise.reject(new Error('no window')) : Promise.resolve(false)));
    await expect(wipe('win')).rejects.toThrow(WIPE_CANCELLED_MESSAGE);
    await expect(wipe('win')).rejects.toThrow(WIPE_CANCELLED_MESSAGE);
    expect(n).toBe(2);
    expect(calls).toEqual([]);
  });

  it('the handler takes no input: the renderer cannot pass "confirmed" or a list of items', async () => {
    const { channels } = await import('../../../src/shared/contracts/ipc');
    const input = channels['data.wipe'].input;
    for (const bad of [{ confirmed: true }, { confirm: 'WIPE', items: [] }, { confirm: 'WIPE', skipDialog: true }]) {
      expect(input.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(input.safeParse({ confirm: 'WIPE' }).success).toBe(true);
  });
});

describe('wipeLocalData: safety of what it deletes', () => {
  it('a symlink inside userData (or the logs dir itself) is removed as a link, never followed', async () => {
    const core = await initCore({ userData: tmp.dir, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER, version: '0.1.0' });
    core.close();
    writeFileSync(join(outside.dir, 'keep.txt'), 'user file');
    mkdirSync(join(outside.dir, 'sub'));
    writeFileSync(join(outside.dir, 'sub', 'keep2.txt'), 'user file');
    if (process.platform === 'win32') return;
    symlinkSync(outside.dir, join(tmp.dir, 'Cache'));
    symlinkSync(join(outside.dir, 'keep.txt'), join(tmp.dir, 'Cookies'));
    symlinkSync(join(outside.dir, 'sub'), join(core.paths.dataDir, 'link-in-data'));
    await wipeLocalData(core.paths, core.secrets);
    expect(existsSync(join(outside.dir, 'keep.txt'))).toBe(true);
    expect(existsSync(join(outside.dir, 'sub', 'keep2.txt'))).toBe(true);
    expect(readdirSync(tmp.dir)).toEqual([]);
  });

  it('B1-RB04 a secrets.set that lands while the wipe runs does not survive it', async () => {
    const core = await initCore({ userData: tmp.dir, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER, version: '0.1.0' });
    await core.secrets.set('anthropic_api_key', 'sk-ant-before-wipe-0000');
    core.close();
    // The keychain step is async (execFile `security delete-generic-password`, ~tens of ms); IPC
    // handlers stay registered meanwhile, so a renderer call can write a new secrets file.
    const destroy = () =>
      new Promise<boolean>((resolve) => {
        void core.secrets.set('github_token', 'ghp_written_during_wipe_000000000000').then(() => resolve(true), () => resolve(true));
      });
    await wipeLocalData(core.paths, core.secrets, { keyWrapper: { destroy } });
    expect(readdirSync(tmp.dir)).toEqual([]);
  });
});

describe('B1-RB04 fix: the global wiping gate', () => {
  const event = {} as IpcSenderEvent;
  const RESETTING = { ok: false, error: { code: 'FAILED', message: WIPE_RESETTING_MESSAGE } };

  it('B1-RB04 every other IPC channel fails with "Rozgar is resetting" from the moment data.wipe starts', async () => {
    const core = await initCore({ userData: tmp.dir, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER, version: '0.1.0' });
    const handlers: IpcHandlers = { 'app.ping': () => 'pong' as const };
    registerSecretsHandlers(handlers, { secrets: toSecretsWriter(core.secrets) });
    registerSettingsHandlers(handlers, { settings: core.settings, secrets: toSecretsWriter(core.secrets) });
    const gate = createWipeGate();
    const router = createIpcRouter({ handlers: gateHandlers(handlers, gate), isTrustedSender: () => true });
    const during: unknown[] = [];
    const d = deferred<boolean>();
    let restarted = 0;
    const wipe = createWipeHandler<string>({
      confirm: () => d.promise,
      gate,
      close: () => core.close(),
      wipe: () =>
        wipeLocalData(core.paths, core.secrets, {
          keyWrapper: {
            destroy: async () => {
              during.push(await router.dispatch('secrets.set', event, { name: 'github_token', value: 'ghp_written_during_wipe_000000000000' }));
              during.push(await router.dispatch('settings.get', event, undefined));
              return true;
            },
          },
        }).then(() => ({ gmailRevoked: true })),
      restart: () => void (restarted += 1),
      log: createNullLogger(),
    });
    handlers['data.wipe'] = () => wipe('win');

    const wiping = router.dispatch('data.wipe', event, { confirm: 'WIPE' });
    // Set synchronously, before the dialog is even answered.
    expect(gate.wiping).toBe(true);
    expect(await router.dispatch('app.ping', event, undefined)).toEqual(RESETTING);
    d.resolve(true);
    expect(await wiping).toEqual({ ok: true, data: { ok: true, gmailRevoked: true } });
    expect(during).toEqual([RESETTING, RESETTING]);
    expect(restarted).toBe(1);
    expect(readdirSync(tmp.dir)).toEqual([]);
    // The wipe channel itself stays reachable (and refuses a second run).
    expect(await router.dispatch('data.wipe', event, { confirm: 'WIPE' })).toMatchObject({ ok: false, error: { code: 'FAILED' } });
  });

  it('cancelling the dialog lifts the gate', async () => {
    const gate = createWipeGate();
    const wipe = createWipeHandler<string>({
      confirm: () => Promise.resolve(false),
      gate,
      close: () => undefined,
      wipe: () => Promise.resolve({ gmailRevoked: true }),
      restart: () => undefined,
      log: createNullLogger(),
    });
    await expect(wipe('win')).rejects.toThrow(WIPE_CANCELLED_MESSAGE);
    expect(gate.wiping).toBe(false);
  });

  it('the secrets store refuses writes after clearAll (defence in depth)', async () => {
    const core = await initCore({ userData: tmp.dir, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER, version: '0.1.0' });
    await core.secrets.clearAll();
    await expect(core.secrets.set('github_token', 'ghp_after_clear_all_0000000000000000')).rejects.toThrow(/resetting/);
    expect(existsSync(core.paths.secretsFile)).toBe(false);
    core.close();
  });

  it('RetestB note 3: a wipe that throws after confirmation still restarts the app', async () => {
    let restarted = 0;
    const wipe = createWipeHandler<string>({
      confirm: () => Promise.resolve(true),
      close: () => undefined,
      wipe: () => Promise.reject(new Error('EBUSY: file locked')),
      restart: () => void (restarted += 1),
      log: createNullLogger(),
    });
    await expect(wipe('win')).rejects.toThrow(/EBUSY/);
    expect(restarted).toBe(1);
  });
});
