/**
 * Adversarial tests for the IPC router (SECURITY §4.4 "every payload validated with zod in main",
 * §5 "IPC fuzzing with malformed payloads"). Tester B, M0.
 *
 * The threat is a renderer with XSS (M3 renders job descriptions) calling `window.rozgar.*` with
 * hostile payloads. Everything that crosses IPC is structured-cloned, so payloads are data
 * (no functions, getters or proxies) — but they may be huge, deep, have `__proto__` own keys, or be
 * non-plain objects (Date, Map, Set, typed arrays, null-prototype objects).
 */
import { describe, expect, it, vi } from 'vitest';
import {
  IpcHandlerError,
  createIpcRouter,
  type IpcHandlers,
  type IpcMainLike,
  type IpcSenderEvent,
} from '../../src/main/ipc/router';
import { IPC_CHANNEL_NAMES, type IpcResult } from '../../src/shared/contracts';

const SENTINEL = 'S3NTINEL-value-9f2c';
const event = {} as IpcSenderEvent;

function router(handlers: IpcHandlers = {}, onInternalError?: (c: string, e: unknown) => void) {
  return createIpcRouter({
    isTrustedSender: () => true,
    handlers,
    ...(onInternalError ? { onInternalError } : {}),
  });
}

function nest(depth: number, leaf: unknown, key = 'a'): unknown {
  let v = leaf;
  for (let i = 0; i < depth; i++) v = { [key]: v };
  return v;
}

function assertIpcResult(result: IpcResult<unknown>): void {
  expect(typeof result).toBe('object');
  expect(typeof result.ok).toBe('boolean');
  if (!result.ok) {
    expect(Object.keys(result.error).sort()).toEqual(
      result.error.issues ? ['code', 'issues', 'message'] : ['code', 'message'],
    );
    // Never a stack trace or file path from main.
    expect(JSON.stringify(result.error)).not.toMatch(/\bat .*\(|\.ts:\d+|node_modules|\/src\//);
  }
}

/* eslint-disable @typescript-eslint/only-throw-error -- deliberately throwing non-Error values */
/** Payloads that are hostile as *values* (the sentinel must never be echoed back). */
const hostilePayloads: [string, () => unknown][] = [
  ['null', () => null],
  ['number', () => 42],
  ['NaN', () => NaN],
  ['-0', () => -0],
  ['Infinity', () => Infinity],
  ['bigint', () => 10n],
  ['sentinel string', () => SENTINEL],
  ['huge string (8 MB)', () => SENTINEL + 'x'.repeat(8 * 1024 * 1024)],
  ['array', () => [SENTINEL]],
  ['Date', () => new Date()],
  ['Map', () => new Map([['id', SENTINEL]])],
  ['Set', () => new Set([SENTINEL])],
  ['Uint8Array (4 MB)', () => new Uint8Array(4 * 1024 * 1024)],
  ['RegExp', () => /x/],
  ['Error', () => new Error(SENTINEL)],
  ['null-prototype object', () => Object.assign(Object.create(null) as object, { id: SENTINEL })],
  ['JSON __proto__ own key', () => JSON.parse(`{"__proto__":{"polluted":"${SENTINEL}"}}`) as unknown],
  [
    'constructor.prototype',
    () => JSON.parse(`{"constructor":{"prototype":{"polluted":"${SENTINEL}"}}}`) as unknown,
  ],
  ['deeply nested (50k levels)', () => nest(50_000, SENTINEL)],
  ['deeply nested arrays (50k levels)', () => {
    let v: unknown = SENTINEL;
    for (let i = 0; i < 50_000; i++) v = [v];
    return v;
  }],
  ['id field with sentinel', () => ({ id: SENTINEL, jobId: SENTINEL, name: SENTINEL, confirm: SENTINEL })],
  ['nested values with sentinel', () => ({
    contact: { email: SENTINEL, province: SENTINEL },
    discovery: { scheduleTimes: [SENTINEL] },
    url: `http://${SENTINEL}.example`,
    path: `/etc/${SENTINEL}`,
  })],
];

describe('IPC router fuzzing: every channel x hostile payload', () => {
  const r = router();
  for (const channel of IPC_CHANNEL_NAMES) {
    it.each(hostilePayloads)(`${channel} <- %s resolves to a typed result`, async (_name, make) => {
      const before = Date.now();
      const result = await r.dispatch(channel, event, make());
      expect(Date.now() - before).toBeLessThan(2000);
      assertIpcResult(result);
      // Values are never echoed back to the renderer.
      expect(JSON.stringify(result)).not.toContain(SENTINEL);
      // No prototype pollution.
      expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
      expect(Object.prototype).not.toHaveProperty('polluted');
    });
  }
});

describe('validated input handed to handlers', () => {
  it.each([
    ['Date', () => new Date()],
    ['Map', () => new Map()],
    ['null-prototype object', () => Object.create(null) as object],
    ['__proto__ key inside a nested non-strict object', () => ({
      contact: JSON.parse('{"__proto__":{"isAdmin":true},"firstName":"A"}') as unknown,
    })],
  ])('%s becomes a plain object with no inherited attacker properties', async (_name, make) => {
    const seen: unknown[] = [];
    const r = router({
      'jobs.list': (input) => {
        seen.push(input);
        return { items: [], total: 0 };
      },
      'profile.set': (input) => {
        seen.push(input);
        return undefined as never;
      },
    });
    await r.dispatch('jobs.list', event, make());
    await r.dispatch('profile.set', event, make());
    for (const input of seen) {
      expect(Object.getPrototypeOf(input)).toBe(Object.prototype);
      const contact = (input as { contact?: object }).contact;
      if (contact) {
        expect(Object.getPrototypeOf(contact)).toBe(Object.prototype);
        expect((contact as Record<string, unknown>)['isAdmin']).toBeUndefined();
      }
    }
  });
});

describe('oversized payloads are rejected cheaply', () => {
  it('secrets.set rejects a 32 MB value without echoing it', async () => {
    const value = SENTINEL + 'k'.repeat(32 * 1024 * 1024);
    const t = Date.now();
    const result = await router().dispatch('secrets.set', event, { name: 'github_token', value });
    expect(Date.now() - t).toBeLessThan(1000);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_INPUT');
    expect(JSON.stringify(result).length).toBeLessThan(2000);
  });

  it('a 1M-element array is rejected without producing 1M issues', async () => {
    const result = await router().dispatch('applications.list', event, {
      statuses: Array.from({ length: 1_000_000 }, () => SENTINEL),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.issues?.length ?? 0).toBeLessThanOrEqual(20);
    expect(JSON.stringify(result)).not.toContain(SENTINEL);
  });

  // B0-B05: zod's `unrecognized_keys` issue message lists every unknown key verbatim; the router caps
  // the number of issues (20) but not the length of a message, so the error echoes attacker input and
  // can be arbitrarily large.
  it.fails('B0-B05: unknown keys are not echoed back and the error stays small', async () => {
    const payload = Object.fromEntries(
      Array.from({ length: 100_000 }, (_, i) => [`${SENTINEL}-${i}`, 1]),
    );
    const result = await router().dispatch('jobs.list', event, payload);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(SENTINEL);
    expect(JSON.stringify(result).length).toBeLessThan(10_000);
  });
});

describe('handler exceptions never cross IPC raw', () => {
  const secret = `secret-from-main-${SENTINEL}`;
  it.each([
    ['sync Error', () => { throw new Error(secret); }],
    ['async rejection', () => Promise.reject(new Error(secret))],
    ['thrown string', () => { throw secret; }],
    ['thrown object', () => { throw { message: secret, stack: secret }; }],
    ['thrown null', () => { throw null; }],
    ['late rejection', () => new Promise((_res, rej) => setTimeout(() => rej(new Error(secret)), 20))],
  ])('%s -> INTERNAL with a generic message', async (_name, impl) => {
    const onInternalError = vi.fn();
    const r = router({ 'app.ping': impl as never }, onInternalError);
    const result = await r.dispatch('app.ping', event, undefined);
    expect(result).toEqual({ ok: false, error: { code: 'INTERNAL', message: 'Internal error' } });
    expect(onInternalError).toHaveBeenCalledOnce();
  });

  it('IpcHandlerError keeps only its message', async () => {
    const r = router({ 'app.ping': () => { throw new IpcHandlerError('Tracker is locked'); } });
    expect(await r.dispatch('app.ping', event, undefined)).toEqual({
      ok: false,
      error: { code: 'FAILED', message: 'Tracker is locked' },
    });
  });

  it('invalid handler output is INVALID_OUTPUT and does not leak the output', async () => {
    const r = router({ 'app.ping': () => secret as never });
    const result = await r.dispatch('app.ping', event, undefined);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(SENTINEL);
  });

  // B0-B06: `def.output.safeParse(result)` is outside the try/catch. A handler result whose property
  // access throws (e.g. a DB row/class instance with a lazy getter) makes `dispatch` reject, and
  // `ipcMain.handle` then forwards "Error invoking remote method ...: Error: <message>" to the renderer.
  it.fails('B0-B06: an output whose getter throws still yields a typed error', async () => {
    const r = router({
      'jobs.skip': () => ({
        get ok(): true {
          throw new Error(secret);
        },
      }),
    });
    const result = await r.dispatch('jobs.skip', event, { id: 1 });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(SENTINEL);
  });

  // B0-B06: `onInternalError` is called unguarded; if the logger throws (disk full, EPIPE), the
  // router rejects with the logger's error instead of returning INTERNAL.
  it.fails('B0-B06: a throwing onInternalError still yields INTERNAL', async () => {
    const r = router({ 'app.ping': () => { throw new Error('boom'); } }, () => {
      throw new Error(secret);
    });
    await expect(r.dispatch('app.ping', event, undefined)).resolves.toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'Internal error' },
    });
  });
});

describe('sender check ordering and robustness', () => {
  it('an untrusted sender is rejected before validation (no issues leak schema details)', async () => {
    const handler = vi.fn();
    const r = createIpcRouter({ isTrustedSender: () => false, handlers: { 'jobs.skip': handler } });
    for (const payload of [{ id: 'x' }, { id: 1 }, undefined]) {
      expect(await r.dispatch('jobs.skip', event, payload)).toEqual({
        ok: false,
        error: { code: 'FORBIDDEN_SENDER', message: 'IPC message from an untrusted frame' },
      });
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it('a throwing isTrustedSender is treated as untrusted', async () => {
    const r = createIpcRouter({
      isTrustedSender: () => {
        throw new Error('frame destroyed');
      },
      handlers: { 'app.ping': () => 'pong' as const },
    });
    const result = await r.dispatch('app.ping', event, undefined);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('FORBIDDEN_SENDER');
  });
});

describe('register()', () => {
  function fakeIpcMain() {
    const map = new Map<string, (event: never, ...args: unknown[]) => unknown>();
    const ipc: IpcMainLike = {
      handle: (name, fn) => void map.set(name, fn),
      removeHandler: (name) => void map.delete(name),
    };
    return { ipc, map };
  }

  it('registers exactly the allowlist and nothing generic', () => {
    const { ipc, map } = fakeIpcMain();
    router().register(ipc);
    expect([...map.keys()].sort()).toEqual([...IPC_CHANNEL_NAMES].sort());
  });

  it('rejects calls with extra arguments (tampered caller)', async () => {
    const { ipc, map } = fakeIpcMain();
    const handler = vi.fn(() => 'pong' as const);
    router({ 'app.ping': handler }).register(ipc);
    const fn = map.get('app.ping')!;
    const result = (await fn({} as never, undefined, SENTINEL)) as IpcResult<unknown>;
    expect(result.ok).toBe(false);
    expect(handler).not.toHaveBeenCalled();
  });

  it('unregister removes every handler', () => {
    const { ipc, map } = fakeIpcMain();
    const off = router().register(ipc);
    off();
    expect(map.size).toBe(0);
  });
});
