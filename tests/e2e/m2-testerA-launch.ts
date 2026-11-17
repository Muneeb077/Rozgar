/**
 * Tester A (M2 round 1) launcher: the unpackaged app with a throwaway `--user-data-dir` and Chromium's
 * mock keychain, launched through the single e2e network guard (`./net-guard`: Node preload, recording
 * proxy, resolve-nothing switches; B2-08, unified in M2 round 2 — Tester A's own preload was folded
 * into `net-guard/preload.cjs` and deleted). Every OS surface (Touch ID, dialogs,
 * `shell.openExternal`, relaunch) is stubbed in main right after launch, before any call from the spec.
 */
import { join } from 'node:path';
import { electron, readNetLog, type ElectronApplication, type NetAttempt, type Page } from './net-guard';
import { MOCK_KEYCHAIN } from './launch-args';

export const appRoot = join(import.meta.dirname, '..', '..');

export interface Launched {
  app: ElectronApplication;
  page: Page;
}

export type GuardAttempt = NetAttempt;

let mark = 0;
/**
 * Attempts the unified guard recorded since the last `launchGuarded` / `clearGuardAttempts`, without
 * consuming them (the per-test fixture of `./net-guard` still judges every one). Chrome's own refused
 * background requests (`browser-proxy-*`) and informational lines are left out.
 */
export function guardAttempts(): GuardAttempt[] {
  return readNetLog()
    .slice(mark)
    .filter((a) => a.kind !== 'browser-launch' && !a.kind.startsWith('browser-proxy-'));
}

export function clearGuardAttempts(): void {
  mark = readNetLog().length;
}

export async function launchGuarded(opts: { userData: string; env?: Record<string, string> }): Promise<Launched> {
  const env = { ...process.env, ...opts.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  clearGuardAttempts();
  const app = await electron.launch({ args: [appRoot, `--user-data-dir=${opts.userData}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await stubOs(app);
  return { app, page };
}

/** Touch ID passes (counted), message boxes answer `__dialogAnswer` (default 0), nothing opens. */
export async function stubOs(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog, shell, systemPreferences, app: electronApp }) => {
    const g = globalThis as Record<string, unknown>;
    g['__opened'] = [];
    g['__touch'] = 0;
    g['__touchFail'] = false;
    g['__dialogAnswer'] = 0;
    g['__relaunched'] = false;
    const sp = systemPreferences as unknown as Record<string, unknown>;
    sp['canPromptTouchID'] = () => true;
    sp['promptTouchID'] = () => {
      g['__touch'] = (g['__touch'] as number) + 1;
      return g['__touchFail'] ? Promise.reject(new Error('User cancelled')) : Promise.resolve();
    };
    dialog.showMessageBox = (() => Promise.resolve({ response: g['__dialogAnswer'] as number, checkboxChecked: false }));
    dialog.showOpenDialog = (() => Promise.resolve({ canceled: true, filePaths: [] }));
    shell.openExternal = (url: string) => {
      const flow = g['__flow'] as { google?: { browser(u: string): Promise<unknown> } } | undefined;
      if (url.startsWith('https://accounts.google.com/') && flow?.google) setTimeout(() => void flow.google!.browser(url), 20);
      else (g['__opened'] as string[]).push(url);
      return Promise.resolve();
    };
    electronApp.relaunch = () => {
      g['__relaunched'] = true;
    };
  });
}

/** Whether the guard module is active in the app's main process. */
export function guardActive(app: ElectronApplication): Promise<boolean> {
  return app.evaluate(() => typeof (globalThis as Record<string, unknown>)['__rozgarNetGuard'] === 'object');
}

/**
 * Proves the guard refuses: a TCP connect to TEST-NET-1 (192.0.2.1, documentation range, never
 * routed) from main must fail with the guard's ECONNREFUSED. Returns the error code.
 */
export function guardSelfTest(app: ElectronApplication): Promise<string> {
  return app.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const net = process.getBuiltinModule('node:net');
        const s = net.connect({ host: '192.0.2.1', port: 9 });
        const t = setTimeout(() => {
          s.destroy();
          resolve('timeout');
        }, 3000);
        s.on('connect', () => {
          clearTimeout(t);
          s.destroy();
          resolve('connected');
        });
        s.on('error', (e: NodeJS.ErrnoException) => {
          clearTimeout(t);
          resolve(`${e.code}:${e.message.startsWith('net-guard') ? 'guard' : 'other'}`);
        });
      }),
  );
}
