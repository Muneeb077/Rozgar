/**
 * B3-04 regression: the shared launcher (`./net-guard`) owns teardown isolation.
 *
 * - `close()` waits for every Rozgar browser the app spawned (the preload records its pid) and, after
 *   the bounded wait, kills one that is still running, so a late Chrome request (update check) cannot
 *   land in the next spec;
 * - launching a new app first closes one a previous spec left open.
 *
 * The "browser" is a stand-in: a detached shell script named `chrome` (so the preload treats it as the
 * Rozgar browser) that never exits on its own and outlives the app, like a lingering Chrome.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, test, type ElectronApplication } from './net-guard';
import { MOCK_KEYCHAIN } from './launch-args';

test.describe.configure({ mode: 'serial' });
test.skip(process.platform === 'win32', 'the stand-in browser is a shell script');

const appRoot = join(import.meta.dirname, '..', '..');
let dir: string;
let fakeChrome: string;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function launch(name: string): Promise<ElectronApplication> {
  const env = { ...process.env, ROZGAR_E2E_BROWSER_EXIT_MS: '1500' } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  const app = await electron.launch({ args: [appRoot, `--user-data-dir=${join(dir, name)}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  await (await app.firstWindow()).waitForLoadState('domcontentloaded');
  return app;
}

/** Spawns the stand-in browser from main, detached, through the (guarded) `child_process.spawn`. */
const spawnBrowser = (app: ElectronApplication) =>
  app.evaluate((_e, file) => {
    const cp = process.getBuiltinModule('node:child_process');
    const child = cp.spawn(file, [], { detached: true, stdio: 'ignore' });
    child.unref();
    return child.pid ?? -1;
  }, fakeChrome);

test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-b3-04-'));
  mkdirSync(join(dir, 'bin'));
  fakeChrome = join(dir, 'bin', 'chrome');
  writeFileSync(fakeChrome, '#!/bin/sh\nwhile true; do sleep 1; done\n');
  chmodSync(fakeChrome, 0o755);
});

test.afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

test('close() does not return while a Rozgar browser it spawned is still running', async () => {
  const app = await launch('a');
  const pid = await spawnBrowser(app);
  expect(pid).toBeGreaterThan(0);
  expect(alive(pid)).toBe(true);
  await app.close();
  expect(alive(pid)).toBe(false);
});

test('a new launch first closes an app a previous spec left open (and its browser)', async () => {
  const left = await launch('b');
  const pid = await spawnBrowser(left);
  const leftPid = left.process().pid!;
  const next = await launch('c');
  expect(alive(leftPid)).toBe(false);
  expect(alive(pid)).toBe(false);
  await next.close();
});
