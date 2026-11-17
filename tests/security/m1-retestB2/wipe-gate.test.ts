/**
 * M1 retest B2: attacks on the B1-RB04 wiping gate (`src/main/db/wipe.ts`, wiring in
 * `src/main/index.ts`) and the RetestB note 3 fix (restart once confirmed).
 */
import { existsSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initCore, wipeLocalData } from '../../../src/main/db/bootstrap';
import { WIPE_RESETTING_MESSAGE, createWipeGate, createWipeHandler, gateHandlers } from '../../../src/main/db/wipe';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createNullLogger } from '../../../src/main/log/logger';
import { registerSecretsHandlers } from '../../../src/main/secrets/handlers';
import { toSecretsWriter } from '../../../src/main/secrets/store';
import { IPC_CHANNEL_NAMES } from '../../../src/shared/contracts/ipc-channels';
import { MIGRATIONS_FOLDER, fakeKeyWrapper, tempDir } from '../../helpers/security-core';

let tmp: ReturnType<typeof tempDir>;
beforeEach(() => {
  tmp = tempDir('rozgar-rb2-wipe-');
});
afterEach(() => tmp.cleanup());

const event = {} as IpcSenderEvent;
const RESETTING = { ok: false, error: { code: 'FAILED', message: WIPE_RESETTING_MESSAGE } };
const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
};

describe('B1-RB04 retest: no channel bypasses the gate', () => {
  it('every contract channel except data.wipe is gated, including handlers registered after the gate (M2+ modules)', async () => {
    const handlers: IpcHandlers = {};
    const gate = createWipeGate();
    const router = createIpcRouter({ handlers: gateHandlers(handlers, gate), isTrustedSender: () => true });
    gate.engage();
    // Registered after gateHandlers() built its view: still gated (looked up per call).
    handlers['app.ping'] = () => 'pong' as const;
    expect(await router.dispatch('app.ping', event, undefined)).toEqual(RESETTING);
    const view = gateHandlers(handlers, gate) as Record<string, unknown>;
    for (const name of IPC_CHANNEL_NAMES) {
      if (name === 'data.wipe') continue;
      expect(typeof view[name], name).toBe('function');
    }
    gate.release();
    expect(await router.dispatch('app.ping', event, undefined)).toEqual({ ok: true, data: 'pong' });
  });

  it('unknown / prototype channel names never reach a handler while gated or not', async () => {
    const handlers: IpcHandlers = { 'app.ping': () => 'pong' as const };
    const gate = createWipeGate();
    const router = createIpcRouter({ handlers: gateHandlers(handlers, gate), isTrustedSender: () => true });
    gate.engage();
    for (const ch of ['__proto__', 'constructor', 'toString', 'data.wipe ', 'DATA.WIPE']) {
      expect((await router.dispatch(ch, event, undefined)).ok).toBe(false);
    }
  });

  it('a secrets.set already in flight when the wipe starts (slow keychain wrap) does not recreate the file', async () => {
    const kw = fakeKeyWrapper();
    const core = await initCore({ userData: tmp.dir, keyWrapper: kw, migrationsFolder: MIGRATIONS_FOLDER, version: '0.1.0' });
    const slow = deferred<void>();
    const realWrap = kw.wrap.bind(kw);
    kw.wrap = async (v) => {
      await slow.promise;
      return realWrap(v);
    };
    const handlers: IpcHandlers = {};
    registerSecretsHandlers(handlers, { secrets: toSecretsWriter(core.secrets) });
    const gate = createWipeGate();
    const router = createIpcRouter({ handlers: gateHandlers(handlers, gate), isTrustedSender: () => true });
    const wipe = createWipeHandler<string>({
      confirm: () => Promise.resolve(true),
      gate,
      close: () => core.close(),
      wipe: () => wipeLocalData(core.paths, core.secrets, { keyWrapper: { destroy: () => Promise.resolve(true) } }).then(() => ({ gmailRevoked: true })),
      restart: () => undefined,
      log: createNullLogger(),
    });
    handlers['data.wipe'] = () => wipe('win');
    const inflight = router.dispatch('secrets.set', event, { name: 'github_token', value: 'ghp_inflight_before_wipe_00000000000' });
    await new Promise((r) => setTimeout(r, 10));
    // clearAll() queues behind the in-flight write (serialized store), so the wipe waits for it.
    const wiping = router.dispatch('data.wipe', event, { confirm: 'WIPE' });
    await new Promise((r) => setTimeout(r, 10));
    slow.resolve();
    expect(await wiping).toEqual({ ok: true, data: { ok: true, gmailRevoked: true } });
    expect((await inflight).ok).toBe(false);
    expect(existsSync(core.paths.secretsFile)).toBe(false);
    expect(readdirSync(tmp.dir)).toEqual([]);
  });

  it('a dialog that throws lifts the gate (never stuck on)', async () => {
    const gate = createWipeGate();
    const wipe = createWipeHandler<string>({
      confirm: () => Promise.reject(new Error('dialog failed')),
      gate,
      close: () => undefined,
      wipe: () => Promise.resolve({ gmailRevoked: true }),
      restart: () => undefined,
      log: createNullLogger(),
    });
    await expect(wipe('win')).rejects.toThrow(/cancelled/);
    expect(gate.wiping).toBe(false);
  });

  it('a second wipe while the first dialog is open does not lift the first one’s gate', async () => {
    const gate = createWipeGate();
    const d = deferred<boolean>();
    const wipe = createWipeHandler<string>({ confirm: () => d.promise, gate, close: () => undefined, wipe: () => Promise.resolve({ gmailRevoked: true }), restart: () => undefined, log: createNullLogger() });
    const first = wipe('win');
    await expect(wipe('win')).rejects.toThrow(/already in progress/);
    expect(gate.wiping).toBe(true);
    d.resolve(false);
    await expect(first).rejects.toThrow(/cancelled/);
    expect(gate.wiping).toBe(false);
  });

  it('a wipe() that throws after confirmation still restarts (note 3 fix)', async () => {
    let restarted = 0;
    const wipe = createWipeHandler<string>({
      confirm: () => Promise.resolve(true),
      gate: createWipeGate(),
      close: () => undefined,
      wipe: () => Promise.reject(new Error('EBUSY')),
      restart: () => void (restarted += 1),
      log: createNullLogger(),
    });
    await expect(wipe('win')).rejects.toThrow(/EBUSY/);
    expect(restarted).toBe(1);
  });

  it('B1-RB2-06 (fixed) a close() that throws after confirmation still restarts', async () => {
    const gate = createWipeGate();
    let restarted = 0;
    const wipe = createWipeHandler<string>({
      confirm: () => Promise.resolve(true),
      gate,
      close: () => {
        throw new TypeError('The database connection is busy executing a query');
      },
      wipe: () => Promise.resolve({ gmailRevoked: true }),
      restart: () => void (restarted += 1),
      log: createNullLogger(),
    });
    await wipe('win').catch(() => undefined);
    // The gate stays on (the app is resetting) and the restart always runs.
    expect(gate.wiping).toBe(true);
    expect(restarted).toBe(1);
  });

  it('B1-RB2-06 (fixed) close() throwing still deletes the files; a throwing clearSession too', async () => {
    let wiped = 0;
    let restarted = 0;
    const wipe = createWipeHandler<string>({
      confirm: () => Promise.resolve(true),
      gate: createWipeGate(),
      close: () => {
        throw new TypeError('busy');
      },
      clearSession: () => Promise.reject(new Error('session')),
      wipe: () => Promise.resolve(void (wiped += 1)).then(() => ({ gmailRevoked: true })),
      restart: () => void (restarted += 1),
      log: createNullLogger(),
    });
    await expect(wipe('win')).resolves.toEqual({ ok: true, gmailRevoked: true });
    expect([wiped, restarted]).toEqual([1, 1]);
  });
});
