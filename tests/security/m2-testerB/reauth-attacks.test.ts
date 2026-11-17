/**
 * M2 Tester B: bypassing the ReauthGate (M2-4) with concurrency, the grace window, closing the
 * window mid-prompt, first-time-vs-replace races and argument injection into the OS helpers.
 */
import { describe, expect, it, vi } from 'vitest';
import { createWipeGate, gateHandlers } from '../../../src/main/db/wipe';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createReauthGate, REAUTH_REASONS, type ReauthAction } from '../../../src/main/reauth/gate';
import { reauthHandlers } from '../../../src/main/reauth/handlers';
import {
  createOsReauthPrompter,
  macPasswordPrompt,
  OSASCRIPT,
  WINDOWS_HELLO_PS,
  WINDOWS_REASON_ENV,
  windowsHelloPrompt,
  type HelperRunner,
} from '../../../src/main/reauth/prompts';
import type { SecretName } from '../../../src/shared/contracts/settings';

const ev = (id: number) => ({ senderFrame: { url: 'app://rozgar/index.html' }, sender: { id } }) as unknown as IpcSenderEvent;

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

function setup(opts: { windowAlive?: () => boolean } = {}) {
  const stored = new Set<SecretName>(['anthropic_api_key']);
  const calls: string[] = [];
  const prompts: { action: ReauthAction; reason: string }[] = [];
  let pending = deferred<void>();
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
    'gmail.disconnect': () => {
      calls.push('disconnect');
      return { connected: false as const, revoked: true };
    },
    'data.wipe': () => {
      calls.push('wipe');
      return { ok: true as const, gmailRevoked: true };
    },
    'settings.set': () => {
      calls.push('settings.set');
      return undefined as never;
    },
  };
  const touch = vi.fn((reason: string) => {
    prompts.push({ action: (Object.entries(REAUTH_REASONS).find(([, r]) => r === reason)?.[0] ?? 'secrets.replace') as ReauthAction, reason });
    return pending.promise;
  });
  const prompter = createOsReauthPrompter<{ id: number }>({
    platform: 'darwin',
    hasWindow: () => (opts.windowAlive ? opts.windowAlive() : true),
    touchId: { canPrompt: () => true, prompt: touch },
    confirm: () => Promise.resolve(false),
  });
  const gate = createReauthGate({ prompt: prompter });
  const router = createIpcRouter({
    isTrustedSender: () => true,
    handlers: gateHandlers(reauthHandlers(handlers, gate, { secretConfigured: (n) => stored.has(n) }), createWipeGate()),
  });
  return {
    router,
    calls,
    prompts,
    touch,
    approve: () => {
      pending.resolve();
      pending = deferred<void>();
    },
    deny: () => {
      pending.reject(new Error('cancelled'));
      pending = deferred<void>();
    },
  };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('B2-B06: the prompt the user approves is not the action that runs', () => {
  // Fixer M2-B: the wipe is queued behind the open prompt (triage decision), so the test now answers
  // that second prompt (cancel) instead of awaiting the wipe right after the first approval.
  it('B2-B06: a wipe requested while a "replace a saved API key" prompt is open is not approved by that prompt', async () => {
    const s = setup();
    const replace = s.router.dispatch('secrets.set', ev(1), { name: 'anthropic_api_key', value: 'sk-new' });
    await tick();
    // A second window (or the same compromised renderer) asks for a wipe while Touch ID is up.
    const wipe = s.router.dispatch('data.wipe', ev(2), { confirm: 'WIPE' });
    await tick();
    // Queued: the wipe does not share the open prompt and no second prompt is on screen yet.
    expect(s.prompts.map((p) => p.reason)).toEqual([REAUTH_REASONS['secrets.replace']]);
    s.approve();
    expect((await replace).ok).toBe(true);
    await tick();
    // The wipe gets its own prompt with its own reason; the user cancels it.
    expect(s.prompts.map((p) => p.reason)).toEqual([REAUTH_REASONS['secrets.replace'], REAUTH_REASONS['data.wipe']]);
    s.deny();
    const w = await wipe;
    expect(w.ok).toBe(false);
    expect(s.calls).toEqual(['set:anthropic_api_key']);
  });

  it('B2-B06: the same action asked twice while its prompt is open shares that prompt', async () => {
    const s = setup();
    const a = s.router.dispatch('secrets.clear', ev(1), { name: 'anthropic_api_key' });
    await tick();
    const b = s.router.dispatch('data.wipe', ev(1), { confirm: 'WIPE' });
    const c = s.router.dispatch('data.wipe', ev(1), { confirm: 'WIPE' });
    s.approve();
    expect((await a).ok).toBe(true);
    await tick();
    s.approve();
    const [rb, rc] = await Promise.all([b, c]);
    expect(rb.ok && rc.ok).toBe(true);
    expect(s.prompts.map((p) => p.reason)).toEqual([REAUTH_REASONS['secrets.clear'], REAUTH_REASONS['data.wipe']]);
  });

  it('B2-B06: approving "replace a saved API key" does not pre-approve a wipe for the next 60 s', async () => {
    const s = setup();
    const replace = s.router.dispatch('secrets.set', ev(1), { name: 'anthropic_api_key', value: 'sk-new' });
    await tick();
    s.approve();
    await replace;
    const w = await Promise.race([s.router.dispatch('data.wipe', ev(1), { confirm: 'WIPE' }), tick().then(() => 'prompted' as const)]);
    expect(w).toBe('prompted');
  });

  it('B2-B06: a window closed while Touch ID is up does not get its gated action run', async () => {
    let alive = true;
    const s = setup({ windowAlive: () => alive });
    const clear = s.router.dispatch('secrets.clear', ev(1), { name: 'anthropic_api_key' });
    await tick();
    alive = false;
    s.approve();
    const r = await clear;
    expect(r.ok).toBe(false);
    expect(s.calls).not.toContain('clear:anthropic_api_key');
  });
});

describe('first-time vs replace', () => {
  // Fixer M2-B (triage "Notes"): first-time saves for one name are serialized, so the second save is
  // a replacement and needs re-auth (denied here). Was: both ran without a prompt.
  it('a key saved for the first time while another first-time save is in flight cannot replace it without a prompt', async () => {
    const stored = new Set<SecretName>();
    const writes: string[] = [];
    const handlers: IpcHandlers = {
      'secrets.set': async ({ name, value }) => {
        await tick();
        writes.push(value);
        stored.add(name);
        return { name, configured: true };
      },
    };
    const prompt = vi.fn(() => Promise.resolve(false));
    const gate = createReauthGate<unknown>({ prompt });
    const router = createIpcRouter({ isTrustedSender: () => true, handlers: reauthHandlers(handlers, gate, { secretConfigured: (n) => stored.has(n) }) });
    const [a, b, other] = await Promise.all([
      router.dispatch('secrets.set', ev(1), { name: 'github_token', value: 'user-token' }),
      router.dispatch('secrets.set', ev(1), { name: 'github_token', value: 'other-token' }),
      // Another name is not held up by, or tied to, the first.
      router.dispatch('secrets.set', ev(1), { name: 'jooble_api_key', value: 'jooble' }),
    ]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(false);
    expect(other.ok).toBe(true);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(writes.sort()).toEqual(['jooble', 'user-token']);
  });

  it('once a key exists, replacing and clearing always prompt (no first-time path left)', async () => {
    const s = setup();
    const p = s.router.dispatch('secrets.clear', ev(1), { name: 'anthropic_api_key' });
    await tick();
    expect(s.touch).toHaveBeenCalledTimes(1);
    s.approve();
    expect((await p).ok).toBe(true);
  });

  // Fixer M2-B (triage "Notes"): turning local-only AI mode off needs re-auth. Was: never gated.
  it('settings.set turning local-only AI mode off needs re-auth (cancel: nothing saved)', async () => {
    const s = setup();
    const p = s.router.dispatch('settings.set', ev(1), { ai: { localOnly: false } });
    await tick();
    expect(s.touch).toHaveBeenCalledTimes(1);
    expect(s.prompts[0]!.reason).toBe(REAUTH_REASONS['settings.cloudAi']);
    s.deny();
    expect((await p).ok).toBe(false);
    expect(s.calls).not.toContain('settings.set');
  });
});

describe('OS helper argument injection', () => {
  it('macOS: the reason is one argv entry after the script; nothing goes through a shell', async () => {
    const seen: { file: string; args: readonly string[] }[] = [];
    const run: HelperRunner = (file, args) => {
      seen.push({ file, args });
      return Promise.resolve({ stdout: 'ok', code: 0 });
    };
    const hostile = `x"); ObjC.import('stdlib'); $.system("touch /tmp/pwn"); ("`;
    expect(await macPasswordPrompt(hostile, run)).toBe('ok');
    expect(seen[0]!.file).toBe(OSASCRIPT);
    expect(seen[0]!.args.at(-1)).toBe(hostile);
    expect(seen[0]!.args.join(' ').split(hostile)).toHaveLength(2);
    expect(seen[0]!.args[seen[0]!.args.indexOf('-e') + 1]).not.toContain(hostile);
  });

  it('Windows: the reason only travels in an environment variable; the encoded script is constant', async () => {
    const seen: { args: readonly string[]; env?: Record<string, string> }[] = [];
    const run: HelperRunner = (_file, args, o) => {
      seen.push({ args, ...(o.env ? { env: o.env } : {}) });
      return Promise.resolve({ stdout: 'ok', code: 0 });
    };
    await windowsHelloPrompt("'; Remove-Item -Recurse C:\\ ; '", run, { SystemRoot: 'C:\\Windows' });
    await windowsHelloPrompt('plain', run, { SystemRoot: 'C:\\Windows' });
    expect(seen[0]!.args).toEqual(seen[1]!.args);
    expect(seen[0]!.env?.[WINDOWS_REASON_ENV]).toContain('Remove-Item');
    expect(WINDOWS_HELLO_PS).not.toContain('Remove-Item');
  });

  it('a hostile SystemRoot cannot point PowerShell at another binary name', async () => {
    let file = '';
    await windowsHelloPrompt('r', (f) => ((file = f), Promise.resolve({ stdout: 'ok', code: 0 })), { SystemRoot: 'C:\\evil' });
    // Documented: SystemRoot comes from the process environment (same trust as the user's shell).
    expect(file.endsWith('powershell.exe')).toBe(true);
  });

  it('every reason shown is a fixed string (no caller-controlled text reaches the prompt)', () => {
    for (const r of Object.values(REAUTH_REASONS)) expect(r).toMatch(/^[A-Za-z ]+$/);
  });

  it('a forged action name is denied without a prompt', async () => {
    const prompt = vi.fn(() => Promise.resolve(true));
    const gate = createReauthGate<unknown>({ prompt });
    await expect(gate.require('secrets.read' as ReauthAction, {})).rejects.toThrow();
    expect(prompt).not.toHaveBeenCalled();
  });
});
