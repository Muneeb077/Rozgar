/**
 * ReauthGate in front of the real IPC router (M2-4): the sensitive channels run only after the OS
 * prompt succeeds; cancel or no window leaves everything unchanged. Stubbed Electron surface.
 */
import { describe, expect, it, vi } from 'vitest';
import { gateHandlers, createWipeGate } from '../../../src/main/db/wipe';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createReauthGate, REAUTH_DENIED_MESSAGE } from '../../../src/main/reauth/gate';
import { REAUTH_GATED_CHANNELS, reauthActionFor, reauthHandlers } from '../../../src/main/reauth/handlers';
import { createElectronReauthPrompter } from '../../../src/main/reauth/prompts';
import { IPC_CHANNEL_NAMES } from '../../../src/shared/contracts/ipc';
import type { SecretName } from '../../../src/shared/contracts/settings';

const sender = { id: 7 };
const event = { senderFrame: { url: 'app://rozgar/index.html' }, sender } as unknown as IpcSenderEvent;

function setup(opts: { touch?: 'ok' | 'cancel'; window?: boolean; dialogResponse?: number; platform?: NodeJS.Platform } = {}) {
  const stored = new Set<SecretName>();
  const calls: string[] = [];
  const handlers: IpcHandlers = {
    'secrets.set': ({ name }) => {
      calls.push(`set:${name}`);
      stored.add(name);
      return { name, configured: true };
    },
    'secrets.clear': ({ name }) => {
      calls.push(`clear:${name}`);
      stored.delete(name);
      return { name, configured: false };
    },
    'gmail.connect': () => {
      calls.push('connect');
      return { connected: true, email: 'me@example.com' };
    },
    'gmail.disconnect': () => {
      calls.push('disconnect');
      return { connected: false as const, revoked: true };
    },
    'data.wipe': () => {
      calls.push('wipe');
      return { ok: true as const, gmailRevoked: true };
    },
    'app.ping': () => 'pong' as const,
  };
  const promptTouchID = vi.fn((_reason: string) => (opts.touch === 'cancel' ? Promise.reject(new Error('cancelled')) : Promise.resolve()));
  const showMessageBox = vi.fn(() => Promise.resolve({ response: opts.dialogResponse ?? 1 }));
  const prompter = createElectronReauthPrompter(
    {
      systemPreferences: { canPromptTouchID: () => opts.touch !== undefined, promptTouchID },
      dialog: { showMessageBox },
      windowFor: () => (opts.window === false ? null : { win: 1 }),
    },
    { platform: opts.platform ?? 'darwin', run: () => Promise.resolve({ stdout: 'unavailable', code: 0 }) },
  );
  const gate = createReauthGate({ prompt: prompter });
  const router = createIpcRouter({
    isTrustedSender: () => true,
    handlers: gateHandlers(reauthHandlers(handlers, gate, { secretConfigured: (n) => stored.has(n) }), createWipeGate()),
  });
  return { router, stored, calls, promptTouchID, showMessageBox };
}

describe('reauth over IPC', () => {
  it('gates exactly the sensitive channels', () => {
    const deps = { secretConfigured: () => true };
    const input = (n: string) => (n === 'settings.set' ? { ai: { localOnly: false } } : { name: 'github_token' });
    const gated = IPC_CHANNEL_NAMES.filter((n) => reauthActionFor(n, input(n), deps) !== null);
    expect(gated.sort()).toEqual([...REAUTH_GATED_CHANNELS].sort());
    expect(gated).not.toContain('secrets.test');
  });

  it('saving a key the first time needs no prompt; replacing it does', async () => {
    const s = setup({ touch: 'ok' });
    expect(await s.router.dispatch('secrets.set', event, { name: 'github_token', value: 'v1' })).toMatchObject({ ok: true });
    expect(s.promptTouchID).not.toHaveBeenCalled();
    expect(await s.router.dispatch('secrets.set', event, { name: 'github_token', value: 'v2' })).toMatchObject({ ok: true });
    expect(s.promptTouchID).toHaveBeenCalledTimes(1);
    expect(s.promptTouchID.mock.calls[0]![0]).toBe('replace a saved API key');
    expect(s.calls).toEqual(['set:github_token', 'set:github_token']);
  });

  it.each(['gmail_client_id', 'gmail_client_secret'] as const)('replacing %s is gated like any other secret', async (name) => {
    const s = setup({ touch: 'cancel' });
    expect((await s.router.dispatch('secrets.set', event, { name, value: 'first-value' })).ok).toBe(true);
    const r = await s.router.dispatch('secrets.set', event, { name, value: 'second-value' });
    expect(r).toEqual({ ok: false, error: { code: 'FAILED', message: REAUTH_DENIED_MESSAGE } });
    expect(s.promptTouchID).toHaveBeenCalledTimes(1);
    expect((await s.router.dispatch('secrets.clear', event, { name })).ok).toBe(false);
    expect(s.calls).toEqual([`set:${name}`]);
  });

  // B2-B06: the grace window is per action kind (was: one prompt for all three).
  it('Touch ID success runs connect, disconnect and wipe, each with its own prompt; a repeat inside the grace window does not prompt', async () => {
    const s = setup({ touch: 'ok' });
    for (const ch of ['gmail.connect', 'gmail.disconnect', 'gmail.connect'] as const) {
      expect((await s.router.dispatch(ch, event, undefined)).ok).toBe(true);
    }
    expect((await s.router.dispatch('data.wipe', event, { confirm: 'WIPE' })).ok).toBe(true);
    expect(s.calls).toEqual(['connect', 'disconnect', 'connect', 'wipe']);
    expect(s.promptTouchID.mock.calls.map((c) => c[0])).toEqual([
      'connect your Gmail account',
      'disconnect your Gmail account',
      'delete all Rozgar data on this computer',
    ]);
  });

  it.each(['gmail.connect', 'gmail.disconnect', 'data.wipe', 'secrets.clear', 'secrets.set'] as const)(
    'cancel blocks %s and changes nothing',
    async (ch) => {
      const s = setup({ touch: 'cancel' });
      s.stored.add('anthropic_api_key');
      const input =
        ch === 'data.wipe'
          ? { confirm: 'WIPE' }
          : ch === 'secrets.set'
            ? { name: 'anthropic_api_key', value: 'new' }
            : ch === 'secrets.clear'
              ? { name: 'anthropic_api_key' }
              : undefined;
      const r = await s.router.dispatch(ch, event, input);
      expect(r).toEqual({ ok: false, error: { code: 'FAILED', message: REAUTH_DENIED_MESSAGE } });
      expect(s.calls).toEqual([]);
      expect(s.stored.has('anthropic_api_key')).toBe(true);
    },
  );

  it('no window: denied with no prompt at all', async () => {
    const s = setup({ touch: 'ok', window: false, dialogResponse: 0 });
    const r = await s.router.dispatch('data.wipe', event, { confirm: 'WIPE' });
    expect(r.ok).toBe(false);
    expect(s.promptTouchID).not.toHaveBeenCalled();
    expect(s.showMessageBox).not.toHaveBeenCalled();
    expect(s.calls).toEqual([]);
  });

  it('no OS prompt available: the native confirmation decides (Continue / Cancel)', async () => {
    const yes = setup({ platform: 'linux', dialogResponse: 0 });
    expect((await yes.router.dispatch('gmail.connect', event, undefined)).ok).toBe(true);
    expect(yes.showMessageBox).toHaveBeenCalledTimes(1);
    const no = setup({ platform: 'linux', dialogResponse: 1 });
    expect((await no.router.dispatch('gmail.connect', event, undefined)).ok).toBe(false);
    expect(no.calls).toEqual([]);
  });

  it('invalid input is rejected by the router before any prompt', async () => {
    const s = setup({ touch: 'ok' });
    const r = await s.router.dispatch('data.wipe', event, { confirm: 'yes' });
    expect(r.ok).toBe(false);
    expect(s.promptTouchID).not.toHaveBeenCalled();
  });

  it('ungated channels pass straight through', async () => {
    const s = setup({ touch: 'cancel' });
    expect(await s.router.dispatch('app.ping', event, undefined)).toEqual({ ok: true, data: 'pong' });
  });
});
