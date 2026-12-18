/**
 * M0 tester A: adversarial tests for the IPC router and the error envelope.
 * Bug ids refer to docs/loop/M0/bugs-testerA.md.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  IpcHandlerError,
  createIpcRouter,
  isIpcChannelName,
  type IpcHandlers,
  type IpcMainLike,
  type IpcSenderEvent,
} from '../../src/main/ipc/router';
import {
  IPC_CHANNEL_NAMES,
  IPC_ERROR_CODES,
  channels,
  formatIpcErrorMessage,
  parseIpcError,
  type IpcChannelName,
} from '../../src/shared/contracts';

const trusted = { senderFrame: { url: 'file:///app/index.html' } } as unknown as IpcSenderEvent;
const untrusted = { senderFrame: { url: 'https://evil.example' } } as unknown as IpcSenderEvent;

function router(handlers: IpcHandlers = {}, onInternalError = vi.fn()) {
  return createIpcRouter({
    isTrustedSender: (e) => e.senderFrame?.url === 'file:///app/index.html',
    handlers,
    onInternalError,
  });
}

/** A minimal valid input for every channel (undefined for no-input channels). */
const VALID_INPUT: Record<IpcChannelName, unknown> = {
  'app.ping': undefined,
  'app.openExternal': { url: 'https://boards.greenhouse.io/acme' },
  'app.notices': undefined,
  'app.dismissNotice': { id: 'tracker_numbers:abc' },
  'app.finishSetup': undefined,
  'jobs.list': {},
  'jobs.skip': { id: 1 },
  'jobs.remove': { id: 1 },
  'jobs.removeSkipped': undefined,
  'discovery.runNow': undefined,
  'discovery.status': undefined,
  'discovery.history': undefined,
  'applications.prepare': { jobId: 1 },
  'applications.get': { applicationId: 1 },
  'applications.saveDraft': { applicationId: 1, edits: { coverLetter: 'Dear team' } },
  'applications.approve': { applicationId: 1, revision: 1 },
  'applications.fill': { jobId: 1 },
  'applications.markApplied': { id: 1 },
  'applications.list': undefined,
  'applications.pendingConfirmations': undefined,
  'applications.dismissConfirmation': { applicationId: 1 },
  'applications.prepareStatus': { jobId: 1 },
  'applications.cancelPrepare': { jobId: 1 },
  'applications.openArtifact': { applicationId: 1, kind: 'resume_pdf' },
  'applications.delete': { applicationId: 1 },
  'content.list': undefined,
  'content.update': { id: 'exp-acme-2024.b1', text: 'Built things' },
  'content.create': { section: 'skills', text: 'TypeScript' },
  'content.remove': { id: 'exp-acme-2024.b1' },
  'content.importTex': undefined,
  'ingest.github': { user: 'octocat' },
  'ingest.portfolio': { url: 'https://me.dev' },
  'ingest.textFile': undefined,
  'profile.get': undefined,
  'profile.set': {},
  'settings.get': undefined,
  'settings.set': {},
  'settings.chooseTrackerFolder': undefined,
  'secrets.set': { name: 'anthropic_api_key', value: 'sk-test' },
  'secrets.clear': { name: 'anthropic_api_key' },
  'secrets.test': { name: 'anthropic_api_key' },
  'ai.usage': { from: '2026-11-01', to: '2026-11-10' },
  'ai.previewRequest': { applicationId: 1, task: 'tailor' },
  'ai.ollamaStatus': undefined,
  'gmail.connect': undefined,
  'gmail.disconnect': undefined,
  'gmail.status': undefined,
  'watchlist.importPick': undefined,
  'watchlist.importCommit': { token: 'tok_abcdefghijklmnop', includeRowIds: [1], includeOff: false },
  'watchlist.list': undefined,
  'watchlist.update': { companyId: 1, enabled: false },
  'watchlist.acceptSuggestion': { companyId: 1 },
  'watchlist.remove': { companyIds: [1] },
  'watchlist.alertsList': undefined,
  'watchlist.alertsDismiss': { all: true },
  'watchlist.checkNow': undefined,
  'watchlist.openPage': { companyId: 1 },
  'watchlist.summary': undefined,
  'data.export': undefined,
  'data.wipe': { confirm: 'WIPE' },
};

/** A clearly invalid input for every channel. */
// (An object whose *prototype* carries valid keys is accepted by zod, but IPC structured clone drops
// prototypes, so that case cannot reach the router and is not tested here.)
const GARBAGE: unknown[] = [null, 42, 'x', [], { id: -1, jobId: 0 }, true, { id: 1, jobId: 1, extra: 1 }];

describe('router: every channel', () => {
  it('VALID_INPUT covers exactly the channel allowlist', () => {
    expect(Object.keys(VALID_INPUT).sort()).toEqual([...IPC_CHANNEL_NAMES].sort());
  });

  it.each(IPC_CHANNEL_NAMES.filter((n) => n !== 'app.ping'))(
    '%s returns NOT_IMPLEMENTED for a valid payload when no handler is registered',
    async (name) => {
      const result = await router().dispatch(name, trusted, VALID_INPUT[name]);
      expect(result).toEqual({
        ok: false,
        error: { code: 'NOT_IMPLEMENTED', message: `${name} is not implemented yet` },
      });
    },
  );

  it.each(IPC_CHANNEL_NAMES)('%s rejects garbage payloads with INVALID_INPUT', async (name) => {
    for (const payload of GARBAGE) {
      const handler = vi.fn();
      const r = router({ [name]: handler });
      const result = await r.dispatch(name, trusted, payload);
      // `applications.list` accepts undefined only; none of GARBAGE is undefined.
      expect(result.ok, `${name} accepted ${JSON.stringify(payload)}`).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INVALID_INPUT');
      expect(handler).not.toHaveBeenCalled();
    }
  });

  it.each(IPC_CHANNEL_NAMES)('%s checks the sender before validating input', async (name) => {
    const result = await router().dispatch(name, untrusted, { definitely: 'invalid' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('FORBIDDEN_SENDER');
  });

  it.each(IPC_CHANNEL_NAMES)('%s output schema rejects undefined (a handler must return a value)', (name) => {
    expect(channels[name].output.safeParse(undefined).success).toBe(false);
  });
});

describe('router: error paths', () => {
  it('maps a rejected promise with IpcHandlerError to FAILED', async () => {
    const r = router({ 'jobs.skip': () => Promise.reject(new IpcHandlerError('locked')) });
    expect(await r.dispatch('jobs.skip', trusted, { id: 1 })).toEqual({
      ok: false,
      error: { code: 'FAILED', message: 'locked' },
    });
  });

  it('maps a thrown non-Error value to INTERNAL and reports it', async () => {
    const onInternalError = vi.fn();
    const r = router(
      {
        'jobs.skip': () => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error
          throw 'boom';
        },
      },
      onInternalError,
    );
    expect(await r.dispatch('jobs.skip', trusted, { id: 1 })).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'Internal error' },
    });
    expect(onInternalError).toHaveBeenCalledWith('jobs.skip', 'boom');
  });

  it('INTERNAL never leaks the exception message or stack', async () => {
    const r = router({
      'jobs.skip': () => {
        throw new Error('/Users/me/secret sk-ant-123');
      },
    });
    const result = await r.dispatch('jobs.skip', trusted, { id: 1 });
    expect(JSON.stringify(result)).not.toMatch(/secret|sk-ant|Users/);
  });

  it('INVALID_OUTPUT does not leak the handler result', async () => {
    const onInternalError = vi.fn();
    const r = router(
      { 'secrets.set': () => ({ name: 'anthropic_api_key', configured: 'sk-ant-LEAK' }) as never },
      onInternalError,
    );
    const result = await r.dispatch('secrets.set', trusted, VALID_INPUT['secrets.set']);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_OUTPUT');
    expect(JSON.stringify(result)).not.toContain('LEAK');
    expect(onInternalError).toHaveBeenCalledOnce();
  });

  it('strips unknown keys from nested handler output (no accidental data exposure)', async () => {
    const r = router({
      'gmail.connect': () => ({ connected: true, email: 'a@b.co', refreshToken: 'LEAK' }) as never,
    });
    const result = await r.dispatch('gmail.connect', trusted, undefined);
    expect(result).toEqual({ ok: true, data: { connected: true, email: 'a@b.co' } });
  });

  it('caps validation issues at 20 and never echoes rejected values', async () => {
    const r = router();
    const payload = { cities: Array.from({ length: 50 }, () => 'SECRETVALUE'.repeat(20)) };
    const result = await r.dispatch('jobs.list', trusted, payload);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.issues!.length).toBeLessThanOrEqual(20);
      expect(JSON.stringify(result.error)).not.toContain('SECRETVALUE');
    }
  });

  it('INVALID_INPUT issues do not echo secret values', async () => {
    const result = await router().dispatch('secrets.set', trusted, {
      name: 'not_a_secret',
      value: 'sk-ant-SHOULDNOTAPPEAR'.repeat(300),
    });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain('SHOULDNOTAPPEAR');
  });

  it('handler receives parsed (defaulted, trimmed) input, not the raw object', async () => {
    const handler = vi.fn(() => ({ items: [], total: 0 }));
    const r = router({ 'jobs.list': handler });
    await r.dispatch('jobs.list', trusted, { cities: ['  Toronto  '] });
    expect(handler).toHaveBeenCalledWith({ cities: ['Toronto'], languages: ['en', 'unknown'] }, { event: trusted });
  });

  it('a sender check returning a truthy non-boolean is still evaluated as a boolean', async () => {
    const r = createIpcRouter({
      isTrustedSender: () => 0 as unknown as boolean,
      handlers: { 'app.ping': () => 'pong' as const },
    });
    const result = await r.dispatch('app.ping', trusted, undefined);
    expect(result.ok).toBe(false);
  });

  it.each(['app.ping ', 'APP.PING', 'app', 'app.ping.x', 'jobs.__proto__', 'valueOf'])(
    'rejects near-miss channel name %j',
    async (name) => {
      expect(isIpcChannelName(name)).toBe(false);
      const result = await router().dispatch(name, trusted, undefined);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('UNKNOWN_CHANNEL');
    },
  );
});

describe('router.register', () => {
  function registerAll() {
    const listeners = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
    const ipcMain: IpcMainLike = {
      handle: (channel, listener) => listeners.set(channel, listener as never),
      removeHandler: (channel) => listeners.delete(channel),
    };
    const unregister = router({ 'app.ping': () => 'pong' as const }).register(ipcMain);
    return { listeners, unregister };
  }

  it('zero arguments behaves like an undefined payload', async () => {
    const { listeners } = registerAll();
    expect(await listeners.get('app.ping')!(trusted)).toEqual({ ok: true, data: 'pong' });
  });

  it('rejects extra arguments on every channel, even from a trusted sender, without calling handlers', async () => {
    const { listeners } = registerAll();
    for (const name of IPC_CHANNEL_NAMES) {
      const result = (await listeners.get(name)!(trusted, VALID_INPUT[name], 'extra')) as {
        ok: boolean;
        error?: { code: string };
      };
      expect(result.ok, name).toBe(false);
      expect(result.error?.code, name).toBe('INVALID_INPUT');
    }
  });

  it('extra arguments from an untrusted sender are reported as INVALID_INPUT, not FORBIDDEN_SENDER', async () => {
    // Documented behaviour, not a bug: the arity check runs before the sender check.
    const { listeners } = registerAll();
    const result = (await listeners.get('app.ping')!(untrusted, undefined, 'x')) as { error: { code: string } };
    expect(result.error.code).toBe('INVALID_INPUT');
  });
});

describe('parseIpcError / formatIpcErrorMessage', () => {
  it.each(IPC_ERROR_CODES)('round-trips code %s', (code) => {
    const msg = formatIpcErrorMessage({ code, message: 'a: b: c' });
    expect(parseIpcError(new Error(msg))).toEqual({ code, message: 'a: b: c' });
    expect(parseIpcError(msg)).toEqual({ code, message: 'a: b: c' });
  });

  it('handles Electron-wrapped messages and an empty message', () => {
    const wrapped = `Error invoking remote method 'jobs.skip': Error: RozgarIpcError:FAILED:`;
    expect(parseIpcError(new Error(wrapped))).toEqual({ code: 'FAILED', message: '' });
    expect(parseIpcError(new Error('RozgarIpcError:INTERNAL'))).toEqual({ code: 'INTERNAL', message: '' });
  });

  it.each([undefined, null, 42, {}, { message: 'RozgarIpcError:FAILED:x' }, new Error(''), 'RozgarIpcError:'])(
    'returns null for non-envelope value %j',
    (value) => {
      expect(parseIpcError(value)).toBeNull();
    },
  );

  it('does not accept prototype keys as error codes', () => {
    expect(parseIpcError(new Error('RozgarIpcError:constructor:x'))).toBeNull();
    expect(parseIpcError(new Error('RozgarIpcError:toString:x'))).toBeNull();
  });

  // B0-A08 (fixed): `IpcError.issues` is part of the contract but the preload used to drop it and
  // parseIpcError had no way to recover it, so the renderer could never see which field failed.
  it('B0-A08: validation issues survive the preload error envelope', () => {
    const error = {
      code: 'INVALID_INPUT' as const,
      message: 'Invalid input for jobs.skip',
      issues: [{ path: 'id', message: 'Invalid input: expected number' }],
    };
    expect(parseIpcError(new Error(formatIpcErrorMessage(error)))?.issues).toEqual(error.issues);
  });
});
