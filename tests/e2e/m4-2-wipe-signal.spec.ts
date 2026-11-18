/**
 * M4-F1 (B4-B06 / B4-B05): a SIGTERM / SIGINT during a confirmed wipe waits for the wipe to finish
 * (bounded by the signal handler's hard-exit timer) instead of exiting half-way, and does not relaunch;
 * a wipe that was interrupted anyway (its "wipe pending" marker is still there) is finished by the
 * next start before anything opens. Unpackaged e2e build through the net guard, mock keychain, Touch
 * ID and the native confirmation stubbed in main. Nothing leaves the machine.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import { MOCK_KEYCHAIN } from './launch-args';

const appRoot = join(import.meta.dirname, '..', '..');

async function start(userData: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  const app = await electron.launch({ args: [appRoot, `--user-data-dir=${userData}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  // Never a real Touch ID / password prompt; the wipe confirmation answers "Delete everything".
  await app.evaluate(({ systemPreferences, dialog }) => {
    const sp = systemPreferences as unknown as Record<string, unknown>;
    sp['canPromptTouchID'] = () => true;
    sp['promptTouchID'] = () => Promise.resolve();
    dialog.showMessageBox = (() => Promise.resolve({ response: 0, checkboxChecked: false }));
  });
  return { app, page };
}

function exited(app: ElectronApplication): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  const p = app.process();
  if (p.exitCode !== null || p.signalCode !== null) return Promise.resolve({ code: p.exitCode, signal: p.signalCode });
  return new Promise((resolve) => p.once('exit', (code, signal) => resolve({ code, signal })));
}

const readLog = (userData: string) => {
  const f = join(userData, 'logs', 'rozgar.log');
  return existsSync(f) ? readFileSync(f, 'utf8') : '';
};

let userData = '';
test.beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'rozgar-e2e-wipesig-'));
});
test.afterEach(() => {
  rmSync(userData, { recursive: true, force: true });
});

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  test(`B4-B06 ${signal} during a confirmed wipe: the wipe finishes, then the app exits 0 without relaunching`, async () => {
    test.setTimeout(90_000);
    const relaunched = join(userData, '..', `${userData.split('/').pop()}-relaunched`);
    const { app, page } = await start(userData);
    try {
      await page.evaluate((v) => window.rozgar.secrets.set({ name: 'github_token', value: v }), 'ghp_' + 'w'.repeat(36));
      await app.evaluate(({ app: electronApp, session }, marker) => {
        const g = globalThis as Record<string, unknown>;
        const fs = process.getBuiltinModule('node:fs');
        // A relaunch would start an untracked process: record it instead.
        electronApp.relaunch = () => fs.writeFileSync(marker, 'relaunched');
        // Hold the wipe after its confirmation (session clear is its first async step) for 3 s.
        const ses = session.defaultSession;
        const clear = ses.clearStorageData.bind(ses);
        ses.clearStorageData = (async (...args: Parameters<typeof ses.clearStorageData>) => {
          g['__clearing'] = true;
          await new Promise((r) => setTimeout(r, 3_000));
          return clear(...args);
        });
      }, relaunched);
      const done = exited(app);
      void page.evaluate(() => window.rozgar.data.wipe({ confirm: 'WIPE' })).catch(() => undefined);
      await expect.poll(() => app.evaluate(() => (globalThis as Record<string, unknown>)['__clearing'] === true), { timeout: 20_000 }).toBe(true);
      // The wipe is confirmed and its pending marker written; nothing is deleted yet.
      expect(existsSync(join(userData, 'wipe-pending'))).toBe(true);
      expect(existsSync(join(userData, 'db.key.enc'))).toBe(true);
      app.process().kill(signal);
      const res = await Promise.race([done, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 30_000))]);
      expect(res).toEqual({ code: 0, signal: null });
      // Before the fix the process ended right here, with the whole profile left in place.
      for (const p of ['data', 'db.key.enc', 'field.key.enc', 'secrets.enc.json', 'logs', 'wipe-pending']) expect(existsSync(join(userData, p)), p).toBe(false);
      expect(existsSync(relaunched)).toBe(false);
    } finally {
      await app.close().catch(() => undefined);
      rmSync(relaunched, { force: true });
    }
  });
}

test('B4-B06: an interrupted wipe (marker left behind) is finished by the next start, before the DB opens', async () => {
  test.setTimeout(90_000);
  const first = await start(userData);
  await first.page.evaluate((v) => window.rozgar.secrets.set({ name: 'github_token', value: v }), 'ghp_' + 'r'.repeat(36));
  expect((await first.page.evaluate(() => window.rozgar.settings.get())).status.secretsConfigured.github_token).toBe(true);
  const oldKey = readFileSync(join(userData, 'db.key.enc'));
  await first.app.close();
  // What a wipe killed after its confirmation leaves: the marker, and the whole profile.
  writeFileSync(join(userData, 'wipe-pending'), `${new Date().toISOString()}\n`, { mode: 0o600 });

  const second = await start(userData);
  try {
    const log = readLog(userData);
    expect(log).toContain('"msg":"unfinished wipe completed at start-up"');
    expect(log).toContain('"msg":"database opened"');
    // The old log went with the wipe: this log starts with this run.
    expect((log.match(/"msg":"database opened"/g) ?? []).length).toBe(1);
    expect(existsSync(join(userData, 'wipe-pending'))).toBe(false);
    expect(readFileSync(join(userData, 'db.key.enc')).equals(oldKey)).toBe(false);
    expect((await second.page.evaluate(() => window.rozgar.settings.get())).status.secretsConfigured.github_token).toBe(false);
  } finally {
    await second.app.close();
  }
});

test('B4-B05: a quit stops the retention timer and the trailing sync through stopServices (no will-quit-only teardown)', async () => {
  const { app } = await start(userData);
  const done = exited(app);
  app.process().kill('SIGTERM');
  expect(await done).toEqual({ code: 0, signal: null });
  const log = readLog(userData);
  expect(log).toContain('"msg":"shutdown complete","signal":"SIGTERM"');
  expect(log).not.toMatch(/"level":"error"/);
  await app.close().catch(() => undefined);
});
