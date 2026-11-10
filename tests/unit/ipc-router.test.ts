import { describe, expect, it, vi } from 'vitest';
import {
  IpcHandlerError,
  createIpcRouter,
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
