/**
 * M2 final retest, Tester B: run-time checks of the unified e2e net guard (`./net-guard.ts`) on the
 * paths the round-2 retest could not verify by reading: Electron `utilityProcess` children and
 * Electron sessions that pick their own proxy. Only TEST-NET-1 addresses (192.0.2.0/24, RFC 5737,
 * never routed) are used, so even a broken guard reaches no real host; such attempts are reported,
 * not failed, by the guard fixture, so each test asserts on the log itself.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, readNetLog, test, type ElectronApplication, type Page } from './net-guard';
import { MOCK_KEYCHAIN } from './launch-args';

test.describe.configure({ mode: 'serial' });

const appRoot = join(import.meta.dirname, '..', '..');
let dir: string;
let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-finalB-'));
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  app = await electron.launch({ args: [appRoot, `--user-data-dir=${join(dir, 'userData')}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  // Touch ID is never shown: stub the prompt in main (it passes), as the other specs do.
  await app.evaluate(({ systemPreferences }) => {
    const sp = systemPreferences as unknown as Record<string, unknown>;
    sp['canPromptTouchID'] = () => true;
    sp['promptTouchID'] = () => Promise.resolve();
  });
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
});

const targets = () => readNetLog().map((a) => `${a.kind} ${a.target}`);

test('a utilityProcess child of main loads the guard: its TCP connect to a TEST-NET address is refused and recorded', async ({ netGuard }) => {
  const script = join(dir, 'utility-probe.cjs');
  writeFileSync(
    script,
    `const s = require('net').connect(9, '192.0.2.41');
     s.on('error', (e) => { process.parentPort.postMessage('ERR ' + e.code); });
     s.on('connect', () => process.parentPort.postMessage('CONNECTED'));
     setTimeout(() => process.parentPort.postMessage('TIMEOUT'), 3000);`,
  );
  const result = await app.evaluate(async ({ utilityProcess }, file) => {
    const child = utilityProcess.fork(file, [], { stdio: 'ignore' });
    const first = await new Promise<string>((resolve) => {
      child.on('message', (m: unknown) => resolve(String(m)));
      setTimeout(() => resolve('NO MESSAGE'), 8000);
    });
    child.kill();
    return first;
  }, script);
  expect(result).toBe('ERR ECONNREFUSED');
  expect(targets()).toContain('tcp 192.0.2.41:9');
  netGuard.take();
});

test('Chromium traffic of a session that sets its own direct proxy still cannot leave (recorded or refused)', async ({ netGuard }) => {
  const result = await app.evaluate(async ({ session }) => {
    const s = session.fromPartition('finalB-direct-probe');
    await s.setProxy({ mode: 'direct' });
    const t0 = Date.now();
    const r = await s.fetch('https://192.0.2.42/', { signal: AbortSignal.timeout(4000) }).then(
      (x) => `STATUS ${x.status}`,
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
    return { r, ms: Date.now() - t0 };
  });
  // Verified: `--host-resolver-rules=MAP * ~NOTFOUND` also maps IP literals, so a session that drops
  // the guard proxy fails at once with ERR_NAME_NOT_RESOLVED and nothing is sent. A direct attempt to
  // the unrouted address would instead hang until the timeout.
  expect(result.r).not.toMatch(/^STATUS 2/);
  const recorded = targets().some((t) => t.includes('192.0.2.42'));
  expect(recorded || (result.r.includes('ERR_NAME_NOT_RESOLVED') && result.ms < 3000), JSON.stringify(result)).toBe(true);
  netGuard.take();
});
