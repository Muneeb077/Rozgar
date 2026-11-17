/**
 * ReauthGate in real Electron (M2-4) with a stubbed OS prompt: success (+ grace window), cancel,
 * no window, and the native-confirmation fallback modal to the requesting window.
 *
 * `src/main/index.ts` is wired in M2-5, so this spec bundles `src/main/reauth` with Vite into a temp
 * dir and runs it in a minimal Electron main (`harness.mjs`). The prompts use Electron's real
 * `systemPreferences`, `dialog` and `BrowserWindow.fromWebContents`; `promptTouchID` and
 * `showMessageBox` are replaced in main before every call, so no real Touch ID / password prompt and
 * no osascript / PowerShell helper ever runs. Once M2-5 has wired the gate, the second describe block
 * also checks it through `window.rozgar` in the real app.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, test, type ElectronApplication } from './net-guard';
import { build } from 'vite';
import type * as ReauthModule from '../../src/main/reauth';
import { MOCK_KEYCHAIN } from './launch-args';

const appRoot = join(import.meta.dirname, '..', '..');

let dir: string;
let app: ElectronApplication;

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-reauth-'));
  await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      outDir: dir,
      emptyOutDir: false,
      minify: false,
      target: 'node22',
      ssr: join(appRoot, 'src', 'main', 'reauth', 'index.ts'),
      rollupOptions: { output: { entryFileNames: 'reauth.mjs', format: 'es' } },
    },
    ssr: { noExternal: true, external: ['electron'] },
  });
  writeFileSync(
    join(dir, 'harness.mjs'),
    `import { app, BrowserWindow } from 'electron';
import * as reauth from './reauth.mjs';
app.whenReady().then(() => {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  globalThis.__reauth = { reauth, win };
  void win.loadURL('data:text/html,<title>reauth harness</title>');
});
`,
  );
});

test.afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

test.beforeEach(async () => {
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  app = await electron.launch({ args: [join(dir, 'harness.mjs'), `--user-data-dir=${join(dir, 'profile')}`, MOCK_KEYCHAIN], env });
  await app.firstWindow();
});

test.afterEach(async () => {
  await app.close().catch(() => undefined);
});

type Plan = { touch?: 'ok' | 'cancel' | 'none'; dialog?: number; platform?: string; destroyWindow?: boolean; calls?: number };

/** Stubs the prompts in main, runs `require` `calls` times, returns outcomes and what was shown. */
function run(plan: Plan) {
  return app.evaluate(async ({ BrowserWindow, dialog, systemPreferences }, p) => {
    const g = globalThis as unknown as { __reauth: { reauth: typeof ReauthModule; win: Electron.BrowserWindow } };
    const { reauth, win } = g.__reauth;
    const shown: { kind: string; parentIsWindow?: boolean; text: string }[] = [];
    const sp = systemPreferences as unknown as Record<string, unknown>;
    sp['canPromptTouchID'] = () => p.touch !== 'none';
    sp['promptTouchID'] = (reason: string) => {
      shown.push({ kind: 'touch', text: reason });
      return p.touch === 'cancel' ? Promise.reject(new Error('User cancelled')) : Promise.resolve();
    };
    dialog.showMessageBox = ((parent: unknown, opts: Electron.MessageBoxOptions) => {
      shown.push({ kind: 'dialog', parentIsWindow: parent === win, text: `${opts.message}` });
      return Promise.resolve({ response: p.dialog ?? 1, checkboxChecked: false });
    }) as typeof dialog.showMessageBox;
    const wc = win.webContents;
    const gate = reauth.createReauthGate({
      prompt: reauth.createElectronReauthPrompter(
        { systemPreferences, dialog, windowFor: reauth.electronWindowFor((s: Electron.WebContents) => BrowserWindow.fromWebContents(s)) },
        {
          platform: (p.platform ?? process.platform) as NodeJS.Platform,
          // Never run a real helper from a test.
          run: () => Promise.resolve({ stdout: 'unavailable', code: 0 }),
        },
      ),
    });
    if (p.destroyWindow) win.destroy();
    const outcomes: string[] = [];
    for (let i = 0; i < (p.calls ?? 1); i++) {
      try {
        await gate.require('data.wipe', wc);
        outcomes.push('ok');
      } catch (e) {
        outcomes.push(`denied: ${(e as Error).message}`);
      }
    }
    return { outcomes, shown };
  }, plan);
}

test.describe('ReauthGate in Electron (harness)', () => {
  test('success: one Touch ID prompt with the reason, then the 60 s grace window', async () => {
    test.skip(process.platform !== 'darwin', 'Touch ID path is macOS only');
    const r = await run({ touch: 'ok', calls: 2 });
    expect(r.outcomes).toEqual(['ok', 'ok']);
    expect(r.shown).toEqual([{ kind: 'touch', text: 'delete all Rozgar data on this computer' }]);
  });

  test('cancel: denied, no fallback dialog', async () => {
    test.skip(process.platform !== 'darwin', 'Touch ID path is macOS only');
    const r = await run({ touch: 'cancel', dialog: 0 });
    expect(r.outcomes).toEqual(['denied: Rozgar could not confirm it is you. Nothing was changed.']);
    expect(r.shown.map((s) => s.kind)).toEqual(['touch']);
  });

  test('no window: denied without any prompt', async () => {
    const r = await run({ touch: 'ok', dialog: 0, destroyWindow: true });
    expect(r.outcomes[0]).toMatch(/^denied/);
    expect(r.shown).toEqual([]);
  });

  test('no OS prompt available: native confirmation modal to the window; Continue / Cancel', async () => {
    const yes = await run({ platform: 'linux', dialog: 0 });
    expect(yes.outcomes).toEqual(['ok']);
    expect(yes.shown).toEqual([{ kind: 'dialog', parentIsWindow: true, text: 'Allow Rozgar to delete all Rozgar data on this computer?' }]);
    const no = await run({ platform: 'linux', dialog: 1 });
    expect(no.outcomes[0]).toMatch(/^denied/);
  });

  test('Windows path with Hello unavailable falls back to the confirmation (helper stubbed)', async () => {
    const r = await run({ platform: 'win32', dialog: 0 });
    expect(r.outcomes).toEqual(['ok']);
    expect(r.shown.map((s) => s.kind)).toEqual(['dialog']);
  });
});

test.describe('ReauthGate through window.rozgar (after M2-5 wiring)', () => {
  test('gmail.disconnect is refused when Touch ID is cancelled', async () => {
    await app.close();
    const userDataDir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-reauth-app-'));
    const env = { ...process.env } as Record<string, string>;
    delete env['ELECTRON_RENDERER_URL'];
    app = await electron.launch({ args: [appRoot, `--user-data-dir=${userDataDir}`, MOCK_KEYCHAIN], cwd: appRoot, env });
    try {
      const page = await app.firstWindow();
      await page.waitForLoadState('domcontentloaded');
      const probe = await page.evaluate(() => window.rozgar.gmail.status().then(() => 'wired', (e: Error) => e.message));
      test.skip(probe.includes('NOT_IMPLEMENTED'), 'gmail/reauth not wired into src/main/index.ts yet (M2-5)');
      // Stub every OS prompt in main before the call: never a real Touch ID / password prompt.
      await app.evaluate(({ dialog, systemPreferences }) => {
        const sp = systemPreferences as unknown as Record<string, unknown>;
        sp['canPromptTouchID'] = () => true;
        sp['promptTouchID'] = () => Promise.reject(new Error('User cancelled'));
        dialog.showMessageBox = () => Promise.resolve({ response: 1, checkboxChecked: false });
      });
      const r = await page.evaluate(() => window.rozgar.gmail.disconnect().then(() => 'resolved', (e: Error) => e.message));
      expect(r).toContain('RozgarIpcError:FAILED:Rozgar could not confirm it is you');
    } finally {
      await app.close().catch(() => undefined);
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });
});
