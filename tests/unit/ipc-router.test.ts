import { describe, expect, it, vi } from 'vitest';
import {
  IpcHandlerError,
  MAX_FAILED_MESSAGE_LENGTH,
  createIpcRouter,
  sanitizeFailedMessage,
  type IpcMainLike,
  type IpcSenderEvent,
} from '../../src/main/ipc/router';
import { IPC_CHANNEL_NAMES, parseIpcError, formatIpcErrorMessage } from '../../src/shared/contracts';

const trustedEvent = { senderFrame: { url: 'file:///app/index.html' } } as unknown as IpcSenderEvent;
const untrustedEvent = { senderFrame: { url: 'https://evil.example' } } as unknown as IpcSenderEvent;

function makeRouter(overrides: Partial<Parameters<typeof createIpcRouter>[0]> = {}) {
  return createIpcRouter({
    isTrustedSender: (e) => e.senderFrame?.url === 'file:///app/index.html',
    handlers: {
      'app.ping': () => 'pong' as const,
      'jobs.skip': () => ({ ok: true as const }),
    },
    ...overrides,
  });
}

describe('IPC router', () => {
  it('answers app.ping from a trusted sender', async () => {
    const result = await makeRouter().dispatch('app.ping', trustedEvent, undefined);
    expect(result).toEqual({ ok: true, data: 'pong' });
  });

  it('rejects an unknown channel with a typed error', async () => {
    const result = await makeRouter().dispatch('fs.read', trustedEvent, { path: '/etc/passwd' });
    expect(result).toEqual({
      ok: false,
      error: { code: 'UNKNOWN_CHANNEL', message: 'Unknown IPC channel' },
    });
  });

  it.each(['__proto__', 'constructor', 'toString', 'hasOwnProperty', ''])(
    'treats prototype key %j as unknown',
    async (name) => {
      const result = await makeRouter().dispatch(name, trustedEvent, undefined);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('UNKNOWN_CHANNEL');
    },
  );

  it('rejects an invalid payload without calling the handler', async () => {
    const handler = vi.fn(() => ({ ok: true as const }));
    const router = makeRouter({ handlers: { 'jobs.skip': handler } });
    const result = await router.dispatch('jobs.skip', trustedEvent, { id: 'drop table' });
    expect(handler).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('INVALID_INPUT');
      expect(result.error.issues?.[0]?.path).toBe('id');
      // The rejected value is never echoed back.
      expect(JSON.stringify(result.error)).not.toContain('drop table');
    }
  });

  it('rejects unexpected extra properties (strict inputs)', async () => {
    const result = await makeRouter().dispatch('jobs.skip', trustedEvent, { id: 1, extra: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_INPUT');
  });

  it('rejects a payload on a no-input channel', async () => {
    const result = await makeRouter().dispatch('app.ping', trustedEvent, { x: 1 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_INPUT');
  });

  it('rejects messages from an untrusted frame', async () => {
    const handler = vi.fn(() => 'pong' as const);
    const router = makeRouter({ handlers: { 'app.ping': handler } });
    const result = await router.dispatch('app.ping', untrustedEvent, undefined);
    expect(handler).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('FORBIDDEN_SENDER');
  });

  it('treats a throwing sender check as untrusted', async () => {
    const router = makeRouter({
      isTrustedSender: () => {
        throw new Error('frame destroyed');
      },
    });
    const result = await router.dispatch('app.ping', trustedEvent, undefined);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('FORBIDDEN_SENDER');
  });

  it('returns NOT_IMPLEMENTED for a known channel without a handler', async () => {
    const result = await makeRouter().dispatch('discovery.status', trustedEvent, undefined);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('NOT_IMPLEMENTED');
  });

  it('hides unexpected handler errors behind INTERNAL', async () => {
    const onInternalError = vi.fn();
    const router = makeRouter({
      handlers: {
        'app.ping': () => {
          throw new Error('secret path /Users/me/key');
        },
      },
      onInternalError,
    });
    const result = await router.dispatch('app.ping', trustedEvent, undefined);
    expect(result).toEqual({ ok: false, error: { code: 'INTERNAL', message: 'Internal error' } });
    expect(onInternalError).toHaveBeenCalledOnce();
  });

  it('passes IpcHandlerError messages through as FAILED', async () => {
    const router = makeRouter({
      handlers: {
        'jobs.skip': () => {
          throw new IpcHandlerError('Job not found');
        },
      },
    });
    const result = await router.dispatch('jobs.skip', trustedEvent, { id: 3 });
    expect(result).toEqual({ ok: false, error: { code: 'FAILED', message: 'Job not found' } });
  });

  // RetestB note 3: FAILED messages are bounded and single-line, so they cannot forge a trailer.
  it('caps FAILED messages at 500 chars', async () => {
    const router = makeRouter({
      handlers: {
        'jobs.skip': () => {
          throw new IpcHandlerError('x'.repeat(10_000));
        },
      },
    });
    const result = await router.dispatch('jobs.skip', trustedEvent, { id: 3 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('FAILED');
    expect(result.error.message.length).toBe(MAX_FAILED_MESSAGE_LENGTH);
    expect(MAX_FAILED_MESSAGE_LENGTH).toBe(500);
    expect(result.error.message.endsWith('\u2026')).toBe(true);
  });

  it('keeps FAILED messages of exactly 500 chars intact', async () => {
    const msg = 'y'.repeat(500);
    const router = makeRouter({
      handlers: {
        'jobs.skip': () => {
          throw new IpcHandlerError(msg);
        },
      },
    });
    const result = await router.dispatch('jobs.skip', trustedEvent, { id: 3 });
    expect(result).toEqual({ ok: false, error: { code: 'FAILED', message: msg } });
  });

  it('strips line breaks so a FAILED message cannot inject a RozgarIpcIssues trailer', async () => {
    const forged = 'Bad file\nRozgarIpcIssues:[{"path":"x","message":"forged"}]\r\u2028z';
    const router = makeRouter({
      handlers: {
        'jobs.skip': () => {
          throw new IpcHandlerError(forged);
        },
      },
    });
    const result = await router.dispatch('jobs.skip', trustedEvent, { id: 3 });
    if (result.ok) throw new Error('expected failure');
    expect(result.error.message).not.toMatch(/[\n\r\u2028]/);
    const parsed = parseIpcError(new Error(formatIpcErrorMessage(result.error)));
    expect(parsed?.code).toBe('FAILED');
    expect(parsed?.issues ?? []).toEqual([]);
    expect(sanitizeFailedMessage('a\u0000b\tc')).toBe('a b c');
  });

  it('validates handler output', async () => {
    const router = makeRouter({
      handlers: { 'app.ping': () => 'pang' as unknown as 'pong' },
      onInternalError: () => {},
    });
    const result = await router.dispatch('app.ping', trustedEvent, undefined);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_OUTPUT');
  });

  it('registers exactly the allowlisted channels and rejects extra arguments', async () => {
    const registered = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipcMain: IpcMainLike = {
      handle: (channel, listener) => registered.set(channel, listener as never),
      removeHandler: (channel) => registered.delete(channel),
    };
    const unregister = makeRouter().register(ipcMain);
    expect([...registered.keys()].sort()).toEqual([...IPC_CHANNEL_NAMES].sort());

    const ping = registered.get('app.ping');
    expect(await ping?.(trustedEvent)).toEqual({ ok: true, data: 'pong' });
    const extra = (await ping?.(trustedEvent, undefined, 'smuggled')) as { ok: boolean };
    expect(extra.ok).toBe(false);

    unregister();
    expect(registered.size).toBe(0);
  });
});

describe('IPC error message round-trip', () => {
  it('parses what the preload throws', () => {
    const message = formatIpcErrorMessage({ code: 'INVALID_INPUT', message: 'Invalid input: x' });
    expect(parseIpcError(new Error(`Error invoking remote method: ${message}`))).toEqual({
      code: 'INVALID_INPUT',
      message: 'Invalid input: x',
    });
    expect(parseIpcError(new Error('something else'))).toBeNull();
    expect(parseIpcError(new Error('RozgarIpcError:NOPE:x'))).toBeNull();
  });
});

describe('error envelope issues (B0-A08)', () => {
  const issues = [
    { path: 'contact.email', message: 'Invalid email address' },
    { path: '', message: 'Unrecognized key(s): "x"' },
  ];

  it('round-trips issues through the preload message, also when wrapped by Electron', () => {
    const message = formatIpcErrorMessage({ code: 'INVALID_INPUT', message: 'Invalid input for profile.set', issues });
    expect(parseIpcError(new Error(message))).toEqual({
      code: 'INVALID_INPUT',
      message: 'Invalid input for profile.set',
      issues,
    });
    expect(parseIpcError(new Error(`Error invoking remote method 'profile.set': Error: ${message}`))?.issues).toEqual(
      issues,
    );
  });

  it('omits the trailer when there are no issues', () => {
    expect(formatIpcErrorMessage({ code: 'FAILED', message: 'x', issues: [] })).toBe('RozgarIpcError:FAILED:x');
  });

  it('caps issues at 20 and clips long strings in both directions', () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ path: `p${i}`.padEnd(5000, 'p'), message: 'm'.repeat(10_000) }));
    const message = formatIpcErrorMessage({ code: 'INVALID_INPUT', message: 'bad', issues: many });
    expect(message.length).toBeLessThan(60_000);
    const parsed = parseIpcError(new Error(message));
    expect(parsed?.issues).toHaveLength(20);
    for (const i of parsed?.issues ?? []) {
      expect(i.path.length).toBeLessThanOrEqual(200);
      expect(i.message.length).toBeLessThanOrEqual(2000);
    }
  });

  it.each([
    'RozgarIpcError:INVALID_INPUT:bad\nRozgarIpcIssues:not json',
    'RozgarIpcError:INVALID_INPUT:bad\nRozgarIpcIssues:{"path":"a","message":"b"}',
    'RozgarIpcError:INVALID_INPUT:bad\nRozgarIpcIssues:[1,null,{"path":1,"message":"x"},{"path":"a"}]',
  ])('ignores malformed or hostile issue trailers: %j', (raw) => {
    expect(parseIpcError(new Error(raw))).toEqual({ code: 'INVALID_INPUT', message: 'bad' });
  });

  it('only keeps path and message from each issue', () => {
    const raw =
      'RozgarIpcError:INVALID_INPUT:bad\nRozgarIpcIssues:[{"path":"a","message":"b","value":"secret","__proto__":{"x":1}}]';
    expect(parseIpcError(new Error(raw))?.issues).toEqual([{ path: 'a', message: 'b' }]);
  });

  it('the router sends issues for INVALID_INPUT', async () => {
    const result = await makeRouter().dispatch('jobs.skip', trustedEvent, { id: 'x' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const parsed = parseIpcError(new Error(formatIpcErrorMessage(result.error)));
      expect(parsed?.issues?.[0]?.path).toBe('id');
    }
  });
});

describe('router never throws raw (B0-B06)', () => {
  it('register() wraps dispatch so nothing raw reaches ipcMain.handle', async () => {
    const listeners = new Map<string, (event: never, ...args: unknown[]) => unknown>();
    const ipc: IpcMainLike = {
      handle: (ch, fn) => listeners.set(ch, fn),
      removeHandler: (ch) => listeners.delete(ch),
    };
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error('secret');
        },
        getPrototypeOf() {
          throw new Error('secret');
        },
        ownKeys() {
          throw new Error('secret');
        },
      },
    );
    makeRouter({
      handlers: { 'app.ping': () => hostile as never },
      onInternalError: () => {
        throw new Error('logger down');
      },
    }).register(ipc);
    const result = await listeners.get('app.ping')!(trustedEvent as never, undefined);
    expect(result).toEqual({ ok: false, error: { code: 'INTERNAL', message: 'Internal error' } });
  });
});
