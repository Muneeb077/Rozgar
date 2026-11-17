/**
 * The OS prompts behind the ReauthGate, strongest first, with no native modules:
 *
 * | Platform | Prompt |
 * |---|---|
 * | macOS with Touch ID enrolled | Electron `systemPreferences.promptTouchID(reason)` (biometric only). Cancel, a failed match or the "Use Password" button = denied. |
 * | macOS without Touch ID (or none enrolled) | The macOS LocalAuthentication sheet with policy `DeviceOwnerAuthentication`: the user's **own login password** (or a paired Apple Watch), shown by the OS. Run through `/usr/bin/osascript -l JavaScript` (JXA → `LAContext`), no shell. |
 * | Windows with Windows Hello set up | Windows Hello (`UserConsentVerifier.RequestVerificationAsync`: PIN, fingerprint or face) through `powershell.exe -EncodedCommand`, no shell. |
 * | Neither available (no login password on macOS, no Hello on Windows, the helper failed to run, other OS) | A native confirmation dialog in main, modal to the requesting window, default button Cancel. |
 *
 * Every path refuses when the requesting window is gone (`hasWindow` false): no window, no prompt;
 * a window that closes while the prompt is up turns an approval into a denial.
 * The helpers get the reason as an argument / environment variable, never spliced into code.
 */
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import type { Logger } from '../log/logger';
import type { ReauthPromptRequest, ReauthPrompter } from './gate';

/** Result of an OS helper prompt. `unavailable`: the OS cannot prompt; fall back to a dialog. */
export type HelperOutcome = 'ok' | 'denied' | 'unavailable';

export interface HelperRun {
  stdout: string;
  /** Null when the process could not be started, crashed or timed out. */
  code: number | null;
}

/** Runs a helper without a shell (`execFile`). Injectable for tests. */
export type HelperRunner = (
  file: string,
  args: readonly string[],
  options: { env?: Record<string, string>; timeoutMs: number },
) => Promise<HelperRun>;

export const defaultHelperRunner: HelperRunner = (file, args, { env, timeoutMs }) =>
  new Promise((resolve) => {
    execFile(
      file,
      [...args],
      {
        shell: false,
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 64 * 1024,
        encoding: 'utf8',
        ...(env ? { env: { ...process.env, ...env } } : {}),
      },
      (err, stdout) => {
        const code = err ? (typeof err.code === 'number' ? err.code : null) : 0;
        resolve({ stdout: String(stdout ?? ''), code });
      },
    );
  });

/** The user has two minutes to answer an OS prompt. */
export const HELPER_TIMEOUT_MS = 120_000;

export const OSASCRIPT = '/usr/bin/osascript';

/**
 * JXA: `LAContext.evaluatePolicy(DeviceOwnerAuthentication = 2)`. `argv[0]` is the reason; `argv[1]
 * === 'probe'` sets `interactionNotAllowed` so a test can exercise the bridge without a dialog.
 * Prints `ok`, `unavailable`, `denied:<LAError code>` or `timeout`.
 */
export const MAC_PASSWORD_JXA = `function run(argv) {
  ObjC.import('LocalAuthentication');
  ObjC.import('Foundation');
  var ctx = $.LAContext.alloc.init;
  if (!ctx.canEvaluatePolicyError(2, Ref())) return 'unavailable';
  if (argv[1] === 'probe') ctx.interactionNotAllowed = true;
  var done = false, out = 'error';
  ctx.evaluatePolicyLocalizedReasonReply(2, String(argv[0]), function (ok, e) {
    out = ok ? 'ok' : 'denied:' + (e && !e.isNil() ? e.code : 0);
    done = true;
  });
  var deadline = Date.now() + ${HELPER_TIMEOUT_MS - 5_000};
  while (!done && Date.now() < deadline) $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.05));
  return done ? out : 'timeout';
}`;

/** LAError codes meaning "this Mac cannot ask" (passcode not set) rather than "the user said no". */
const LA_UNAVAILABLE_CODES = new Set(['-5']);

export function parseMacHelper(run: HelperRun): HelperOutcome {
  if (run.code !== 0) return 'unavailable';
  const out = run.stdout.trim();
  if (out === 'ok') return 'ok';
  if (out === 'unavailable') return 'unavailable';
  const m = /^denied:(-?\d+)$/.exec(out);
  if (m && LA_UNAVAILABLE_CODES.has(m[1]!)) return 'unavailable';
  // Cancel, failed authentication, lockout, timeout, anything unexpected.
  return 'denied';
}

export async function macPasswordPrompt(reason: string, run: HelperRunner = defaultHelperRunner): Promise<HelperOutcome> {
  return parseMacHelper(await run(OSASCRIPT, ['-l', 'JavaScript', '-e', MAC_PASSWORD_JXA, reason], { timeoutMs: HELPER_TIMEOUT_MS }));
}

/** Windows PowerShell 5.1 (always present on Windows 10/11), by absolute path: no PATH lookup. */
export function windowsPowerShellPath(env: Record<string, string | undefined> = process.env): string {
  const root = env['SystemRoot'] ?? env['SYSTEMROOT'] ?? 'C:\\Windows';
  return join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/** Reason travels in this environment variable, never inside the script text. */
export const WINDOWS_REASON_ENV = 'ROZGAR_REAUTH_REASON';

/** Windows Hello through WinRT `UserConsentVerifier`. Prints `ok`, `unavailable` or `denied:<result>`. */
export const WINDOWS_HELLO_PS = `$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
  function Await($op, [Type]$type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $null = $task.Wait(-1); $task.Result }
  $null = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
  $avail = Await ([Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()) ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability])
  if ([string]$avail -ne 'Available') { 'unavailable'; exit 0 }
  $reason = [Environment]::GetEnvironmentVariable('${WINDOWS_REASON_ENV}')
  $result = Await ([Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync($reason)) ([Windows.Security.Credentials.UI.UserConsentVerificationResult])
  if ([string]$result -eq 'Verified') { 'ok' } else { 'denied:' + [string]$result }
} catch { 'unavailable' }
`;

/** `-EncodedCommand` takes base64 of UTF-16LE. */
export function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export function parseWindowsHelper(run: HelperRun): HelperOutcome {
  if (run.code !== 0) return 'unavailable';
  const out = run.stdout.trim();
  if (out === 'ok') return 'ok';
  if (out === 'unavailable') return 'unavailable';
  // DeviceNotPresent / NotConfiguredForUser / DisabledByPolicy mean Hello cannot ask.
  if (/^denied:(DeviceNotPresent|NotConfiguredForUser|DisabledByPolicy)$/.test(out)) return 'unavailable';
  return 'denied';
}

export async function windowsHelloPrompt(
  reason: string,
  run: HelperRunner = defaultHelperRunner,
  env: Record<string, string | undefined> = process.env,
): Promise<HelperOutcome> {
  return parseWindowsHelper(
    await run(
      windowsPowerShellPath(env),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePowerShell(WINDOWS_HELLO_PS)],
      { env: { [WINDOWS_REASON_ENV]: reason }, timeoutMs: HELPER_TIMEOUT_MS },
    ),
  );
}

export interface OsPrompterDeps<S> {
  platform: NodeJS.Platform;
  /** The requesting window still exists. False → denied without any prompt. */
  hasWindow(sender: S): boolean;
  /** macOS only. Looked up per call. */
  touchId?: { canPrompt(): boolean; prompt(reason: string): Promise<void> };
  /** Native confirmation modal to `sender`'s window; true = the user chose Continue. */
  confirm(sender: S, reason: string): Promise<boolean>;
  run?: HelperRunner;
  env?: Record<string, string | undefined>;
  log?: Logger;
}

/** Picks the strongest prompt for the platform (table at the top of this file). */
export function createOsReauthPrompter<S>(deps: OsPrompterDeps<S>): ReauthPrompter<S> {
  const run = deps.run ?? defaultHelperRunner;
  return async ({ action, reason, sender }: ReauthPromptRequest<S>) => {
    if (!deps.hasWindow(sender)) return false;
    let outcome: HelperOutcome;
    let method: string;
    if (deps.platform === 'darwin') {
      let canTouchId: boolean;
      try {
        canTouchId = deps.touchId?.canPrompt() === true;
      } catch {
        canTouchId = false;
      }
      if (canTouchId) {
        method = 'touch-id';
        try {
          await deps.touchId!.prompt(reason);
          outcome = 'ok';
        } catch {
          outcome = 'denied';
        }
      } else {
        method = 'macos-password';
        outcome = await macPasswordPrompt(reason, run);
      }
    } else if (deps.platform === 'win32') {
      method = 'windows-hello';
      outcome = await windowsHelloPrompt(reason, run, deps.env);
    } else {
      method = 'none';
      outcome = 'unavailable';
    }
    if (outcome === 'unavailable') {
      method = `${method}->confirm`;
      // The window may have closed while the helper ran.
      outcome = deps.hasWindow(sender) && (await deps.confirm(sender, reason)) ? 'ok' : 'denied';
    }
    // B2-B06: the window that asked may have closed while Touch ID / the password sheet was up. Its
    // approval is discarded: nothing runs for a requester that is gone.
    if (outcome === 'ok' && !deps.hasWindow(sender)) {
      method = `${method}->window-closed`;
      outcome = 'denied';
    }
    deps.log?.info('reauth prompt', { action, method, outcome });
    return outcome === 'ok';
  };
}

/** The Electron surface the production prompter needs (passed by index.ts; looked up per call). */
export interface ElectronReauthSurface<W, S> {
  systemPreferences: { canPromptTouchID?: () => boolean; promptTouchID?: (reason: string) => Promise<void> };
  /** `W` is inferred from `windowFor` (Electron's overloads would otherwise pick `(options)`). */
  dialog: { showMessageBox(window: NoInfer<W>, options: Electron.MessageBoxOptions): Promise<{ response: number }> };
  /** `BrowserWindow.fromWebContents` + liveness check. */
  windowFor(sender: S): W | null;
}

export const CONFIRM_TITLE = 'Rozgar';

/** The confirmation used when the OS cannot prompt. Default button: Cancel. */
export function confirmOptions(reason: string): Electron.MessageBoxOptions {
  return {
    type: 'warning',
    buttons: ['Continue', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: CONFIRM_TITLE,
    message: `Allow Rozgar to ${reason}?`,
    detail:
      'This computer has no Touch ID, password prompt or Windows Hello that Rozgar can use, so it asks you to confirm instead.',
  };
}

export function createElectronReauthPrompter<W, S>(
  electron: ElectronReauthSurface<W, S>,
  options: { platform?: NodeJS.Platform; run?: HelperRunner; log?: Logger } = {},
): ReauthPrompter<S> {
  return createOsReauthPrompter<S>({
    platform: options.platform ?? process.platform,
    hasWindow: (sender) => electron.windowFor(sender) !== null,
    touchId: {
      canPrompt: () => electron.systemPreferences.canPromptTouchID?.() === true,
      prompt: (reason) => {
        const fn = electron.systemPreferences.promptTouchID;
        return fn ? fn.call(electron.systemPreferences, reason) : Promise.reject(new Error('no Touch ID'));
      },
    },
    async confirm(sender, reason) {
      const win = electron.windowFor(sender);
      if (win === null) return false;
      const { response } = await electron.dialog.showMessageBox(win, confirmOptions(reason));
      return response === 0;
    },
    ...(options.run ? { run: options.run } : {}),
    ...(options.log ? { log: options.log } : {}),
  });
}

/**
 * `windowFor` for {@link createElectronReauthPrompter}: the live BrowserWindow of a WebContents, or
 * null when either is gone. Pass `(wc) => BrowserWindow.fromWebContents(wc)`.
 */
export function electronWindowFor<W extends { isDestroyed(): boolean }, S extends { isDestroyed(): boolean }>(
  fromWebContents: (sender: S) => W | null,
): (sender: S) => W | null {
  return (sender) => {
    if (!sender || sender.isDestroyed()) return null;
    const win = fromWebContents(sender);
    return win && !win.isDestroyed() ? win : null;
  };
}
