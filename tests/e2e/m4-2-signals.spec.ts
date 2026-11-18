/**
 * B2-09 (M4-2): SIGTERM / SIGINT shut Rozgar down like Quit — services stopped, DB closed, exit 0,
 * logged — without the unsaved-changes prompt, and a second signal exits at once. Unpackaged build
 * through the net guard; the installed build is checked by m4-2-install.spec.ts.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, test, type ElectronApplication } from './net-guard';
import { MOCK_KEYCHAIN } from './launch-args';
import { finishSetup, mainGlobal, nav, setMainGlobal, startHarness } from './m3-testerA-harness';

const appRoot = join(import.meta.dirname, '..', '..');

async function start(userData: string): Promise<ElectronApplication> {
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  const app = await electron.launch({ args: [appRoot, `--user-data-dir=${userData}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return app;
}

function exited(app: ElectronApplication): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  const p = app.process();
  if (p.exitCode !== null || p.signalCode !== null) return Promise.resolve({ code: p.exitCode, signal: p.signalCode });
  return new Promise((resolve) => p.once('exit', (code, signal) => resolve({ code, signal })));
}

const readLog = (userData: string) => readFileSync(join(userData, 'logs', 'rozgar.log'), 'utf8');

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  test(`B2-09 ${signal}: graceful shutdown, logged, exit 0`, async () => {
    const userData = mkdtempSync(join(tmpdir(), 'rozgar-e2e-sig-'));
    const app = await start(userData);
    try {
      const done = exited(app);
      app.process().kill(signal);
      const res = await Promise.race([done, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 20_000))]);
      expect(res).toEqual({ code: 0, signal: null });
      const log = readLog(userData);
      expect(log).toContain(`"msg":"shutdown signal","signal":"${signal}"`);
      expect(log).toContain(`"msg":"shutdown complete","signal":"${signal}"`);
      expect(log).not.toContain('shutdown timed out');
    } finally {
      await app.close().catch(() => undefined);
      rmSync(userData, { recursive: true, force: true });
    }
  });
}

test('B2-09: the DB closed cleanly on SIGTERM, so the next start reopens it', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'rozgar-e2e-sig-'));
  try {
    const first = await start(userData);
    const done = exited(first);
    first.process().kill('SIGTERM');
    expect(await done).toEqual({ code: 0, signal: null });
    await first.close().catch(() => undefined);
    const second = await start(userData);
    try {
      const log = readLog(userData);
      expect((log.match(/"msg":"database opened"/g) ?? []).length).toBe(2);
      expect(log).not.toMatch(/database open failed|startup failed/);
    } finally {
      await second.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test('B2-09: SIGTERM with an unsaved Profile edit does not wait on the "Leave without saving?" prompt', async () => {
  test.setTimeout(120_000);
  const h = await startHarness('m42-sig');
  try {
    await finishSetup(h.page);
    await nav(h.page, 'Profile').click();
    const city = h.page.getByLabel('City', { exact: true });
    await expect(city).toBeVisible();
    await city.fill('Halifax');
    // "Stay": the answer that would keep a plainly quit app running.
    await setMainGlobal(h.app, '__messageResponse', 1);
    const before = (await mainGlobal<string[]>(h.app, '__messages')).length;
    // The harness stubs `app.exit` (counts calls in `__exits`), so the process stays up to be inspected.
    h.app.process().kill('SIGTERM');
    await expect.poll(() => mainGlobal<number>(h.app, '__exits'), { timeout: 20_000 }).toBe(1);
    expect(readLog(h.userData)).toContain('"msg":"shutdown complete","signal":"SIGTERM"');
    expect((await mainGlobal<string[]>(h.app, '__messages')).slice(before)).toEqual([]);
    expect(await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length)).toBe(0);
  } finally {
    await h.close();
  }
});
