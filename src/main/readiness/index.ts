/**
 * Start-up readiness (M3-5, `npm run dev` readiness): Rozgar needs two programs it does not ship:
 *
 * - a LaTeX engine (pdflatex from TeX Live / MacTeX / MiKTeX, or Tectonic) to build resume PDFs;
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
    'Rozgar could not find a LaTeX engine (pdflatex or Tectonic), so it cannot build resume PDFs yet. Install MacTeX (macOS) or MiKTeX (Windows), or Tectonic, then restart Rozgar. Reviewing jobs and editing your content work without it.',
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
