import { describe, expect, it, vi } from 'vitest';
import {
  MAX_REAUTH_GRACE_MS,
  REAUTH_DENIED_MESSAGE,
  ReauthDeniedError,
  createReauthGate,
  type ReauthAction,
} from '../../../src/main/reauth/gate';
import {
  MAC_PASSWORD_JXA,
  OSASCRIPT,
  WINDOWS_HELLO_PS,
  WINDOWS_REASON_ENV,
  confirmOptions,
  createElectronReauthPrompter,
  createOsReauthPrompter,
  encodePowerShell,
  macPasswordPrompt,
  parseMacHelper,
  parseWindowsHelper,
  windowsPowerShellPath,
  type HelperRunner,
} from '../../../src/main/reauth/prompts';

const SENDER = { id: 1 };
/** Lets queued promise callbacks run (no timers involved). */
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('ReauthGate', () => {
  it('prompts, then allows the same action inside the grace window without prompting again', async () => {
    let t = 1_000;
    const prompt = vi.fn((_req: { action: string; reason: string; sender: unknown }) => Promise.resolve(true));
    const gate = createReauthGate({ prompt, now: () => t });
    await gate.require('secrets.replace', SENDER);
    t += 30_000;
    await gate.require('secrets.replace', SENDER);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(prompt.mock.calls[0]![0]).toMatchObject({ action: 'secrets.replace', sender: SENDER, reason: 'replace a saved API key' });
  });

  it('B2-B06: the grace window covers only the approved action kind', async () => {
    let t = 1_000;
    const prompt = vi.fn((_req: { action: ReauthAction }) => Promise.resolve(true));
    const gate = createReauthGate({ prompt, now: () => t });
    await gate.require('secrets.replace', SENDER);
    t += 1_000;
    for (const a of ['data.wipe', 'gmail.disconnect', 'gmail.connect', 'secrets.clear', 'settings.cloudAi'] as const) await gate.require(a, SENDER);
    expect(prompt.mock.calls.map((c) => c[0].action)).toEqual(['secrets.replace', 'data.wipe', 'gmail.disconnect', 'gmail.connect', 'secrets.clear', 'settings.cloudAi']);
  });

  it('prompts again once the 60 s window has passed', async () => {
    let t = 0;
    const prompt = vi.fn(() => Promise.resolve(true));
    const gate = createReauthGate({ prompt, now: () => t });
    await gate.require('data.wipe', SENDER);
    t += MAX_REAUTH_GRACE_MS;
    await gate.require('data.wipe', SENDER);
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it('clamps a longer grace window to 60 s', async () => {
    let t = 0;
    const prompt = vi.fn(() => Promise.resolve(true));
    const gate = createReauthGate({ prompt, now: () => t, graceMs: 10 * 60_000 });
    await gate.require('data.wipe', SENDER);
    t += 61_000;
    await gate.require('data.wipe', SENDER);
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it('a clock that goes backwards does not extend the window', async () => {
    let t = 100_000;
    const prompt = vi.fn(() => Promise.resolve(true));
    const gate = createReauthGate({ prompt, now: () => t });
    await gate.require('data.wipe', SENDER);
    t = 0;
    await gate.require('data.wipe', SENDER);
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it('graceMs 0 prompts every time', async () => {
    const prompt = vi.fn(() => Promise.resolve(true));
    const gate = createReauthGate({ prompt, graceMs: 0 });
    await gate.require('data.wipe', SENDER);
    await gate.require('data.wipe', SENDER);
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['cancel (false)', () => Promise.resolve(false)],
    ['a throwing prompt', () => Promise.reject(new Error('boom'))],
    ['a non-boolean truthy value', () => Promise.resolve('yes' as unknown as boolean)],
  ])('denies on %s and opens no window', async (_label, impl) => {
    const prompt = vi.fn(impl);
    const gate = createReauthGate({ prompt });
    await expect(gate.require('gmail.disconnect', SENDER)).rejects.toThrow(ReauthDeniedError);
    await expect(gate.require('gmail.disconnect', SENDER)).rejects.toThrow(REAUTH_DENIED_MESSAGE);
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it('coalesces concurrent requests for the same action into one prompt', async () => {
    let answer!: (v: boolean) => void;
    const prompt = vi.fn(() => new Promise<boolean>((r) => (answer = r)));
    const gate = createReauthGate({ prompt });
    const a = gate.require('secrets.clear', SENDER);
    const b = gate.require('secrets.clear', SENDER);
    await flush();
    answer(true);
    await Promise.all([a, b]);
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it('fails every waiting request when the shared prompt is cancelled', async () => {
    let answer!: (v: boolean) => void;
    const prompt = vi.fn(() => new Promise<boolean>((r) => (answer = r)));
    const gate = createReauthGate({ prompt });
    const a = gate.require('secrets.clear', SENDER);
    const b = gate.require('secrets.clear', SENDER);
    await flush();
    answer(false);
    await expect(a).rejects.toThrow(ReauthDeniedError);
    await expect(b).rejects.toThrow(ReauthDeniedError);
  });

  it('B2-B06: a different action never joins an open prompt; it is queued and gets its own prompt', async () => {
    const answers: ((v: boolean) => void)[] = [];
    const prompt = vi.fn((_req: { action: ReauthAction }) => new Promise<boolean>((r) => answers.push(r)));
    const gate = createReauthGate({ prompt });
    const a = gate.require('secrets.replace', SENDER);
    const b = gate.require('data.wipe', { id: 2 });
    await flush();
    // One prompt on screen at a time.
    expect(prompt.mock.calls.map((c) => c[0].action)).toEqual(['secrets.replace']);
    answers[0]!(true);
    await a;
    await flush();
    expect(prompt.mock.calls.map((c) => c[0].action)).toEqual(['secrets.replace', 'data.wipe']);
    answers[1]!(false);
    await expect(b).rejects.toThrow(ReauthDeniedError);
  });

  it('B2-B06: a queued prompt still runs after the one before it was cancelled or threw', async () => {
    const answers: ((v: boolean) => void)[] = [];
    let calls = 0;
    const prompt = vi.fn(() => (++calls === 1 ? Promise.reject(new Error('boom')) : new Promise<boolean>((r) => answers.push(r))));
    const gate = createReauthGate({ prompt });
    const a = gate.require('secrets.replace', SENDER);
    const b = gate.require('gmail.connect', SENDER);
    await expect(a).rejects.toThrow(ReauthDeniedError);
    await flush();
    answers[0]!(true);
    await expect(b).resolves.toBeUndefined();
  });

  it('B2-B06: an approval is discarded for a requester that closed during the prompt', async () => {
    const alive = new Set([1, 2]);
    let answer!: (v: boolean) => void;
    const prompt = vi.fn(() => new Promise<boolean>((r) => (answer = r)));
    const gate = createReauthGate<{ id: number }>({ prompt, senderAlive: (s) => alive.has(s.id) });
    const a = gate.require('data.wipe', { id: 1 });
    const b = gate.require('data.wipe', { id: 2 });
    await flush();
    alive.delete(2);
    answer(true);
    await expect(a).resolves.toBeUndefined();
    await expect(b).rejects.toThrow(ReauthDeniedError);
  });

  it('clearGrace ends the window', async () => {
    const prompt = vi.fn(() => Promise.resolve(true));
    const gate = createReauthGate({ prompt });
    await gate.require('data.wipe', SENDER);
    gate.clearGrace();
    await gate.require('data.wipe', SENDER);
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it('rejects an unknown action without prompting', async () => {
    const prompt = vi.fn(() => Promise.resolve(true));
    const gate = createReauthGate({ prompt });
    await expect(gate.require('secrets.read' as ReauthAction, SENDER)).rejects.toThrow(ReauthDeniedError);
    expect(prompt).not.toHaveBeenCalled();
  });
});

function runner(reply: { stdout: string; code: number | null }) {
  const calls: { file: string; args: readonly string[]; env?: Record<string, string> }[] = [];
  const run: HelperRunner = (file, args, opts) => {
    calls.push({ file, args, ...(opts.env ? { env: opts.env } : {}) });
    return Promise.resolve(reply);
  };
  return { run, calls };
}

describe('OS prompter', () => {
  const base = { hasWindow: () => true, confirm: vi.fn(() => Promise.resolve(true)) };

  it('macOS with Touch ID: uses promptTouchID with the reason, no helper process', async () => {
    const touch = vi.fn(() => Promise.resolve());
    const { run, calls } = runner({ stdout: 'ok', code: 0 });
    const confirm = vi.fn(() => Promise.resolve(true));
    const p = createOsReauthPrompter({ ...base, confirm, platform: 'darwin', run, touchId: { canPrompt: () => true, prompt: touch } });
    expect(await p({ action: 'data.wipe', reason: 'delete all', sender: SENDER })).toBe(true);
    expect(touch).toHaveBeenCalledWith('delete all');
    expect(calls).toHaveLength(0);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('macOS with Touch ID: a rejected prompt (cancel, fallback button, failure) is denied, with no dialog fallback', async () => {
    const confirm = vi.fn(() => Promise.resolve(true));
    const p = createOsReauthPrompter({
      ...base,
      confirm,
      platform: 'darwin',
      run: runner({ stdout: 'ok', code: 0 }).run,
      touchId: { canPrompt: () => true, prompt: () => Promise.reject(new Error('cancelled')) },
    });
    expect(await p({ action: 'data.wipe', reason: 'r', sender: SENDER })).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('macOS without Touch ID: runs the LocalAuthentication helper via osascript, reason as an argument', async () => {
    const { run, calls } = runner({ stdout: 'ok\n', code: 0 });
    const p = createOsReauthPrompter({ ...base, platform: 'darwin', run, touchId: { canPrompt: () => false, prompt: vi.fn() } });
    const reason = `x'); do shell script "rm -rf ~" --`;
    expect(await p({ action: 'secrets.clear', reason, sender: SENDER })).toBe(true);
    expect(calls).toEqual([{ file: OSASCRIPT, args: ['-l', 'JavaScript', '-e', MAC_PASSWORD_JXA, reason] }]);
    expect(MAC_PASSWORD_JXA).not.toContain(reason);
  });

  it('macOS: canPromptTouchID throwing falls through to the password helper', async () => {
    const { run, calls } = runner({ stdout: 'denied:-2', code: 0 });
    const p = createOsReauthPrompter({
      ...base,
      platform: 'darwin',
      run,
      touchId: {
        canPrompt: () => {
          throw new Error('x');
        },
        prompt: vi.fn(),
      },
    });
    expect(await p({ action: 'secrets.clear', reason: 'r', sender: SENDER })).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('macOS: the helper reporting no password falls back to the native confirmation', async () => {
    const confirm = vi.fn(() => Promise.resolve(true));
    const p = createOsReauthPrompter({ ...base, confirm, platform: 'darwin', run: runner({ stdout: 'unavailable', code: 0 }).run });
    expect(await p({ action: 'gmail.connect', reason: 'connect', sender: SENDER })).toBe(true);
    expect(confirm).toHaveBeenCalledWith(SENDER, 'connect');
  });

  it('Windows: runs Windows Hello by absolute powershell.exe path with the reason in the environment', async () => {
    const { run, calls } = runner({ stdout: 'ok\r\n', code: 0 });
    const p = createOsReauthPrompter({ ...base, platform: 'win32', run, env: { SystemRoot: 'D:\\Win' } });
    expect(await p({ action: 'data.wipe', reason: 'wipe', sender: SENDER })).toBe(true);
    expect(calls[0]!.file).toBe(windowsPowerShellPath({ SystemRoot: 'D:\\Win' }));
    expect(calls[0]!.file).toMatch(/powershell\.exe$/);
    expect(calls[0]!.args.slice(0, 6)).toEqual(['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand']);
    expect(Buffer.from(calls[0]!.args[6]!, 'base64').toString('utf16le')).toBe(WINDOWS_HELLO_PS);
    expect(calls[0]!.env).toEqual({ [WINDOWS_REASON_ENV]: 'wipe' });
  });

  it('Windows: Hello not configured falls back to the confirmation; Canceled is denied', async () => {
    const confirm = vi.fn(() => Promise.resolve(false));
    const p1 = createOsReauthPrompter({ ...base, confirm, platform: 'win32', run: runner({ stdout: 'unavailable', code: 0 }).run });
    expect(await p1({ action: 'data.wipe', reason: 'r', sender: SENDER })).toBe(false);
    expect(confirm).toHaveBeenCalledTimes(1);
    const confirm2 = vi.fn(() => Promise.resolve(true));
    const p2 = createOsReauthPrompter({ ...base, confirm: confirm2, platform: 'win32', run: runner({ stdout: 'denied:Canceled', code: 0 }).run });
    expect(await p2({ action: 'data.wipe', reason: 'r', sender: SENDER })).toBe(false);
    expect(confirm2).not.toHaveBeenCalled();
  });

  it('other platforms get the confirmation', async () => {
    const confirm = vi.fn(() => Promise.resolve(true));
    const p = createOsReauthPrompter({ ...base, confirm, platform: 'linux' });
    expect(await p({ action: 'data.wipe', reason: 'r', sender: SENDER })).toBe(true);
    expect(confirm).toHaveBeenCalled();
  });

  it('no window: denied without any prompt', async () => {
    const touch = vi.fn(() => Promise.resolve());
    const confirm = vi.fn(() => Promise.resolve(true));
    const { run, calls } = runner({ stdout: 'ok', code: 0 });
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      const p = createOsReauthPrompter({ hasWindow: () => false, confirm, platform, run, touchId: { canPrompt: () => true, prompt: touch } });
      expect(await p({ action: 'data.wipe', reason: 'r', sender: SENDER })).toBe(false);
    }
    expect(touch).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it('B2-B06: window closed while Touch ID was up: the approval is discarded', async () => {
    let alive = true;
    const p = createOsReauthPrompter({
      ...base,
      hasWindow: () => alive,
      platform: 'darwin',
      touchId: {
        canPrompt: () => true,
        prompt: () => {
          alive = false;
          return Promise.resolve();
        },
      },
    });
    expect(await p({ action: 'data.wipe', reason: 'r', sender: SENDER })).toBe(false);
  });

  it('B2-B06: window closed while the password helper ran: the approval is discarded', async () => {
    let alive = true;
    const run: HelperRunner = () => {
      alive = false;
      return Promise.resolve({ stdout: 'ok', code: 0 });
    };
    const p = createOsReauthPrompter({ ...base, hasWindow: () => alive, platform: 'darwin', run });
    expect(await p({ action: 'data.wipe', reason: 'r', sender: SENDER })).toBe(false);
  });

  it('window closed while the helper ran: no confirmation, denied', async () => {
    let alive = true;
    const confirm = vi.fn(() => Promise.resolve(true));
    const run: HelperRunner = () => {
      alive = false;
      return Promise.resolve({ stdout: 'unavailable', code: 0 });
    };
    const p = createOsReauthPrompter({ hasWindow: () => alive, confirm, platform: 'darwin', run });
    expect(await p({ action: 'data.wipe', reason: 'r', sender: SENDER })).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe('helper output parsing', () => {
  it.each([
    [{ stdout: 'ok', code: 0 }, 'ok'],
    [{ stdout: 'unavailable', code: 0 }, 'unavailable'],
    [{ stdout: 'denied:-2', code: 0 }, 'denied'],
    [{ stdout: 'denied:-1', code: 0 }, 'denied'],
    [{ stdout: 'denied:-8', code: 0 }, 'denied'],
    [{ stdout: 'denied:-5', code: 0 }, 'unavailable'],
    [{ stdout: 'timeout', code: 0 }, 'denied'],
    [{ stdout: 'ok', code: 1 }, 'unavailable'],
    [{ stdout: 'ok', code: null }, 'unavailable'],
    [{ stdout: 'okay', code: 0 }, 'denied'],
    [{ stdout: '', code: 0 }, 'denied'],
  ] as const)('mac %j -> %s', (run, expected) => {
    expect(parseMacHelper(run)).toBe(expected);
  });

  it.each([
    [{ stdout: 'ok', code: 0 }, 'ok'],
    [{ stdout: 'denied:Canceled', code: 0 }, 'denied'],
    [{ stdout: 'denied:RetriesExhausted', code: 0 }, 'denied'],
    [{ stdout: 'denied:DeviceBusy', code: 0 }, 'denied'],
    [{ stdout: 'denied:NotConfiguredForUser', code: 0 }, 'unavailable'],
    [{ stdout: 'denied:DisabledByPolicy', code: 0 }, 'unavailable'],
    [{ stdout: 'denied:DeviceNotPresent', code: 0 }, 'unavailable'],
    [{ stdout: 'ok', code: 1 }, 'unavailable'],
  ] as const)('windows %j -> %s', (run, expected) => {
    expect(parseWindowsHelper(run)).toBe(expected);
  });

  it('encodes PowerShell as UTF-16LE base64', () => {
    expect(Buffer.from(encodePowerShell('ü'), 'base64')).toEqual(Buffer.from('ü', 'utf16le'));
  });

  it('the PowerShell script reads the reason only from the environment', () => {
    expect(WINDOWS_HELLO_PS).toContain(`GetEnvironmentVariable('${WINDOWS_REASON_ENV}')`);
  });
});

// The real JXA bridge, without any dialog: `probe` sets interactionNotAllowed, so LocalAuthentication
// answers at once (LAErrorNotInteractive, or "unavailable" on a Mac with no login password).
describe.runIf(process.platform === 'darwin')('macOS LocalAuthentication helper (no dialog)', () => {
  it('runs through osascript and reports a non-interactive denial', async () => {
    const out = await macPasswordPrompt('run the Rozgar unit test', (file, args, opts) =>
      import('../../../src/main/reauth/prompts').then(({ defaultHelperRunner }) => defaultHelperRunner(file, [...args, 'probe'], opts)),
    );
    expect(['denied', 'unavailable']).toContain(out);
  });
});

describe('Electron prompter', () => {
  it('uses dialog.showMessageBox modal to the window, default Cancel, and looks Electron APIs up per call', async () => {
    const win = { id: 'w' };
    const surface = {
      systemPreferences: {} as { canPromptTouchID?: () => boolean; promptTouchID?: (r: string) => Promise<void> },
      dialog: { showMessageBox: vi.fn(() => Promise.resolve({ response: 0 })) },
      windowFor: () => win,
    };
    const p = createElectronReauthPrompter(surface, { platform: 'linux' });
    expect(await p({ action: 'data.wipe', reason: 'delete all Rozgar data on this computer', sender: SENDER })).toBe(true);
    expect(surface.dialog.showMessageBox).toHaveBeenCalledWith(win, confirmOptions('delete all Rozgar data on this computer'));
    expect(confirmOptions('x')).toMatchObject({ defaultId: 1, cancelId: 1, buttons: ['Continue', 'Cancel'] });

    // Replaced after creation (as e2e tests do): the new function is used.
    surface.systemPreferences.canPromptTouchID = () => true;
    surface.systemPreferences.promptTouchID = vi.fn(() => Promise.resolve());
    const mac = createElectronReauthPrompter(surface, { platform: 'darwin' });
    expect(await mac({ action: 'data.wipe', reason: 'r', sender: SENDER })).toBe(true);
    expect(surface.systemPreferences.promptTouchID).toHaveBeenCalledWith('r');
  });

  it('Cancel in the confirmation is denied', async () => {
    const p = createElectronReauthPrompter(
      { systemPreferences: {}, dialog: { showMessageBox: () => Promise.resolve({ response: 1 }) }, windowFor: () => ({}) },
      { platform: 'linux' },
    );
    expect(await p({ action: 'data.wipe', reason: 'r', sender: SENDER })).toBe(false);
  });
});
