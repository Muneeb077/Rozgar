/**
 * B2-FA04 (Fixer M2-G): the e2e startup watchdog in `./net-guard`. A launch whose main process
 * never opens a window fails fast with diagnostics and leaves no process behind, instead of
 * stalling `firstWindow` for 30 s and `close()` for 60 s. The hang is simulated with the watchdog
 * preload's self-test switches (`ROZGAR_E2E_TEST_HANG=await`: `app.whenReady()` never settles;
 * `busy`: main's JS thread blocked on `ready`).
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, StartupHangError, test } from './net-guard';
import { MOCK_KEYCHAIN } from './launch-args';

const appRoot = join(import.meta.dirname, '..', '..');

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

for (const mode of ['await', 'busy'] as const) {
  test(`a hung start-up (${mode}) fails fast with phases, diagnostics and the process tree killed`, async () => {
    test.setTimeout(60_000);
    const userData = mkdtempSync(join(tmpdir(), 'rozgar-e2e-watchdog-'));
    try {
      const env = { ...process.env, ROZGAR_E2E_TEST_HANG: mode, ROZGAR_E2E_STARTUP_WATCHDOG_MS: '4000' } as Record<string, string>;
      delete env['ELECTRON_RENDERER_URL'];
      const app = await electron.launch({ args: [appRoot, `--user-data-dir=${userData}`, MOCK_KEYCHAIN], cwd: appRoot, env });
      const pid = app.process().pid!;
      const t0 = Date.now();
      const err = await app.firstWindow().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(StartupHangError);
      const hang = err as StartupHangError;
      expect(Date.now() - t0).toBeLessThan(25_000);
      expect(hang.lastPhase).toBe(mode === 'busy' ? 'test-hang' : 'ready');
      expect(hang.message).toMatch(/no window 4000 ms after launch.*Diagnostics: /);

      const files = readdirSync(hang.diagnostics);
      expect(files).toEqual(expect.arrayContaining(['README.txt', 'phases.jsonl', 'ps.txt', 'output.txt']));
      const phases = readFileSync(join(hang.diagnostics, 'phases.jsonl'), 'utf8');
      expect(phases).toMatch(/"phase":"preload"/);
      expect(phases).toMatch(/"phase":"test-hang"/);
      expect(phases).not.toMatch(/"phase":"browser-window-created"/);
      if (mode === 'await') {
        // Node's diagnostic report from main itself (idle loop): JS stack and libuv handles.
        const report = files.find((f) => /^report-\d+\.json$/.test(f));
        expect(report, `files: ${files.join(', ')}`).toBeDefined();
        const r = JSON.parse(readFileSync(join(hang.diagnostics, report!), 'utf8')) as { javascriptStack?: unknown; libuv?: unknown[] };
        expect(r.javascriptStack).toBeDefined();
        expect(Array.isArray(r.libuv)).toBe(true);
      }
      if (process.platform === 'darwin') expect(readFileSync(join(hang.diagnostics, 'sample-main.txt'), 'utf8')).toMatch(/Call graph/);

      // Killed, and close() returns at once instead of hanging.
      await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false);
      const c0 = Date.now();
      await app.close();
      expect(Date.now() - c0).toBeLessThan(2_000);
      rmSync(hang.diagnostics, { recursive: true, force: true });
    } finally {
      rmSync(userData, { recursive: true, force: true });
    }
  });
}

test('close() of an app that already exited but never finishes tearing down is killed and resolves', async () => {
  test.setTimeout(60_000);
  const userData = mkdtempSync(join(tmpdir(), 'rozgar-e2e-watchdog-'));
  try {
    const env = { ...process.env, ROZGAR_E2E_TEST_HANG: 'exit', ROZGAR_E2E_CLOSE_WATCHDOG_MS: '3000' } as Record<string, string>;
    delete env['ELECTRON_RENDERER_URL'];
    const app = await electron.launch({ args: [appRoot, `--user-data-dir=${userData}`, MOCK_KEYCHAIN], cwd: appRoot, env });
    const pid = app.process().pid!;
    await (await app.firstWindow()).waitForLoadState('domcontentloaded');
    const c0 = Date.now();
    await app.close();
    expect(Date.now() - c0).toBeLessThan(30_000);
    await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false);
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test('a normal start-up records its phases and is not affected', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'rozgar-e2e-watchdog-'));
  try {
    const env = { ...process.env } as Record<string, string>;
    delete env['ELECTRON_RENDERER_URL'];
    const diag = mkdtempSync(join(tmpdir(), 'rozgar-e2e-diag-'));
    env['ROZGAR_E2E_DIAG_DIR'] = diag;
    const app = await electron.launch({ args: [appRoot, `--user-data-dir=${userData}`, MOCK_KEYCHAIN], cwd: appRoot, env });
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect.poll(() => (existsSync(join(diag, 'phases.jsonl')) ? readFileSync(join(diag, 'phases.jsonl'), 'utf8') : '')).toMatch(/"phase":"did-finish-load"/);
    await app.close();
    expect(readFileSync(join(diag, 'phases.jsonl'), 'utf8')).toMatch(/"phase":"will-quit"/);
    rmSync(diag, { recursive: true, force: true });
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});
