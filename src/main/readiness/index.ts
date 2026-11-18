/**
 * Start-up readiness (M3-5, `npm run dev` readiness): Rozgar needs two programs it does not ship:
 *
 * - a LaTeX engine (pdflatex from TeX Live / MacTeX / BasicTeX / MiKTeX, preferred, or a Tectonic the
 *   user installed) to build resume PDFs. Rozgar does not bundle one (M4 user decision);
 * - Google Chrome or Microsoft Edge, where it fills application forms.
 *
 * When one is missing, an `info` app notice says what to install and what still works; when it is
 * found again the notice is removed (so it shows again if it goes missing later). A dismissed notice
 * stays dismissed while the program is still missing. Ollama is checked where it is used (onboarding,
 * Settings, AI, `ai.ollamaStatus`) because many users never run it.
 *
 * Electron-free; the probes are injected.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';

export const READINESS_NOTICE_IDS = { tex: 'readiness:tex', browser: 'readiness:browser' } as const;

export const READINESS_MESSAGES = {
  tex:
    'Rozgar could not find a LaTeX engine, so it cannot build resume PDFs yet. Rozgar does not include one: install MacTeX or BasicTeX (macOS) or MiKTeX (Windows), which give pdflatex (preferred), or Tectonic (brew install tectonic), then restart Rozgar. Reviewing jobs and editing your content work without it.',
  browser:
    'Rozgar could not find Google Chrome or Microsoft Edge. It fills application forms in one of them (it never submits). Install Chrome or Edge, then restart Rozgar. You can still review jobs, prepare applications and create Gmail drafts.',
} as const;

export interface ReadinessNotices {
  raise(id: string, kind: 'info', message: string): void;
  resolve(id: string): void;
}

export interface ReadinessDeps {
  /** True when a TeX engine is found (`detectTexEngine() !== null`). */
  hasTex: () => Promise<boolean>;
  /** True when Chrome or Edge is installed. */
  hasBrowser: () => boolean;
  notices: ReadinessNotices;
}

export interface ReadinessResult {
  tex: boolean;
  browser: boolean;
}

/** Runs both checks and raises / resolves their notices. Never throws (a failed probe = not found). */
export async function checkReadiness(deps: ReadinessDeps): Promise<ReadinessResult> {
  let tex: boolean;
  let browser: boolean;
  try {
    tex = await deps.hasTex();
  } catch {
    tex = false;
  }
  try {
    browser = deps.hasBrowser();
  } catch {
    browser = false;
  }
  const apply = (ok: boolean, id: string, message: string) => {
    try {
      if (ok) deps.notices.resolve(id);
      else deps.notices.raise(id, 'info', message);
    } catch {
      // A notice that cannot be stored is not worth failing start-up for.
    }
  };
  apply(tex, READINESS_NOTICE_IDS.tex, READINESS_MESSAGES.tex);
  apply(browser, READINESS_NOTICE_IDS.browser, READINESS_MESSAGES.browser);
  return { tex, browser };
}

/**
 * Where Chrome and Edge install themselves (stable channels, the same places Playwright's `channel`
 * looks). The first existing path wins; null when none exists.
 */
export function browserCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string[] {
  if (platform === 'darwin') {
    const apps = ['/Applications', path.posix.join(home, 'Applications')];
    return apps.flatMap((dir) => [
      path.posix.join(dir, 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
      path.posix.join(dir, 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge'),
    ]);
  }
  if (platform === 'win32') {
    const roots = [env['PROGRAMFILES'], env['PROGRAMFILES(X86)'], env['LOCALAPPDATA']].filter((r): r is string => typeof r === 'string' && r !== '');
    return roots.flatMap((root) => [
      path.win32.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.win32.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ]);
  }
  return ['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/microsoft/msedge/msedge', '/usr/bin/microsoft-edge'];
}

export function findInstalledBrowser(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home = '',
  exists: (file: string) => boolean = existsSync,
): string | null {
  return browserCandidates(platform, env, home).find((f) => exists(f)) ?? null;
}

// --- Disk encryption (B4-05, SECURITY §4.1) -----------------------------------------------------

export const DISK_ENCRYPTION_NOTICE_ID = 'readiness:disk-encryption';

/**
 * Shown once when macOS reports FileVault off. Rozgar's database and keys are encrypted either way;
 * the generated documents, Tracker.xlsx and exports are ordinary files that FileVault protects.
 */
export const DISK_ENCRYPTION_MESSAGE =
  'FileVault is off on this Mac. Rozgar encrypts its own database, but your generated resumes and cover letters, Tracker.xlsx and any export are ordinary files. Turn on FileVault (System Settings → Privacy & Security → FileVault) so a lost or stolen Mac does not expose them. (On Windows, BitLocker does the same.)';

export type DiskEncryptionState = 'on' | 'off' | 'unknown';

/**
 * Reads `fdesetup status` output (macOS, no root needed): "FileVault is On." / "FileVault is Off.".
 * Anything else (encryption or decryption in progress, an error text) is "unknown".
 */
export function parseFdesetupStatus(stdout: string): DiskEncryptionState {
  if (/in progress/i.test(stdout)) return 'unknown';
  if (/^FileVault is On\.\s*$/m.test(stdout)) return 'on';
  if (/^FileVault is Off\.\s*$/m.test(stdout)) return 'off';
  return 'unknown';
}

export interface DiskEncryptionNotices extends ReadinessNotices {
  /** Undismissed notices (to tell "shown" from "dismissed"). */
  list(): ReadonlyArray<{ id: string }>;
}

export interface DiskEncryptionDeps {
  platform: NodeJS.Platform;
  /** stdout of `/usr/bin/fdesetup status` (macOS); rejects when it cannot be run. */
  fdesetupStatus: () => Promise<string>;
  notices: DiskEncryptionNotices;
}

/**
 * B4-05: a one-time `info` notice recommending FileVault when macOS says it is off. Unknown (probe
 * failed, odd output, encryption in progress) raises nothing. Dismissal is permanent: the store keeps
 * the dismissed id, so raising again is a no-op; the notice is withdrawn when FileVault is on only
 * while it is still shown (resolving a dismissed one would let it come back). Windows is skipped:
 * BitLocker's status needs an elevated `manage-bde`, and Rozgar never asks for admin rights.
 * Never throws.
 */
export async function checkDiskEncryption(deps: DiskEncryptionDeps): Promise<DiskEncryptionState> {
  if (deps.platform !== 'darwin') return 'unknown';
  let state: DiskEncryptionState;
  try {
    state = parseFdesetupStatus(await deps.fdesetupStatus());
  } catch {
    state = 'unknown';
  }
  try {
    if (state === 'off') deps.notices.raise(DISK_ENCRYPTION_NOTICE_ID, 'info', DISK_ENCRYPTION_MESSAGE);
    else if (state === 'on' && deps.notices.list().some((n) => n.id === DISK_ENCRYPTION_NOTICE_ID)) deps.notices.resolve(DISK_ENCRYPTION_NOTICE_ID);
  } catch {
    // A notice that cannot be stored is not worth failing start-up for.
  }
  return state;
}
