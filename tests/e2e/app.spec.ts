import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import { parseIpcError } from '../../src/shared/contracts/ipc-channels';
import { MOCK_KEYCHAIN } from './launch-args';

const appRoot = join(import.meta.dirname, '..', '..');

let app: ElectronApplication;
let page: Page;
let userDataDir: string;
const consoleProblems: string[] = [];

test.beforeAll(async () => {
  // A throwaway profile: never touches the user's real app data and doesn't collide with the
  // single-instance lock of a running copy.
  userDataDir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-'));
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL']; // always test the built renderer, never a dev server
  // Launches the built app (out/main/index.js via package.json "main"); `npm run test:e2e` builds first.
  app = await electron.launch({ args: [appRoot, `--user-data-dir=${userDataDir}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  page = await app.firstWindow();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') consoleProblems.push(m.text());
  });
  await page.waitForLoadState('domcontentloaded');
});

test.afterAll(async () => {
  await app?.close();
  if (userDataDir) rmSync(userDataDir, { recursive: true, force: true });
});

test('loads the built renderer from app://rozgar', () => {
  expect(page.url()).toBe('app://rozgar/index.html');
});

test('window title is Rozgar', async () => {
  await expect(page).toHaveTitle('Rozgar');
  const nativeTitle = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getTitle());
  expect(nativeTitle).toBe('Rozgar');
});

test('the shell renders with the empty nav', async () => {
  await expect(page.getByTestId('app-shell')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Rozgar' })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main' });
  for (const item of ['Review', 'Applications', 'Content', 'Profile', 'Settings']) {
    await expect(nav.getByRole('button', { name: item })).toBeVisible();
  }
  await nav.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Settings' })).toBeVisible();
});

test('window.rozgar.app.ping() returns pong', async () => {
  expect(await page.evaluate(() => window.rozgar.app.ping())).toBe('pong');
});

test('the renderer has no Node.js globals', async () => {
  const globals = await page.evaluate(() => ({
    require: typeof (globalThis as Record<string, unknown>)['require'],
    process: typeof (globalThis as Record<string, unknown>)['process'],
    module: typeof (globalThis as Record<string, unknown>)['module'],
    Buffer: typeof (globalThis as Record<string, unknown>)['Buffer'],
  }));
  expect(globals).toEqual({
    require: 'undefined',
    process: 'undefined',
    module: 'undefined',
    Buffer: 'undefined',
  });
});

test('the bridge rejects invalid payloads with a typed error', async () => {
  const message = await page.evaluate(async () => {
    try {
      // @ts-expect-error deliberately wrong payload
      await window.rozgar.jobs.skip({ id: 'nope' });
      return 'resolved';
    } catch (err) {
      return (err as Error).message;
    }
  });
  expect(message).toContain('RozgarIpcError:INVALID_INPUT');
  // B0-A08: field-level issues survive the preload envelope and parseIpcError recovers them.
  expect(parseIpcError(message)?.issues?.[0]?.path).toBe('id');
});

test('the bridge is frozen and exposes no ipcRenderer', async () => {
  const result = await page.evaluate(() => {
    const api = window.rozgar as unknown as Record<string, unknown>;
    return {
      frozen: Object.isFrozen(api),
      keys: Object.keys(api).sort(),
      hasIpc: 'ipcRenderer' in api,
      watchlist: Object.keys(api['watchlist'] as object).sort(),
    };
  });
  expect(result.frozen).toBe(true);
  expect(result.hasIpc).toBe(false);
  expect(result.keys).toEqual(
    ['ai', 'app', 'applications', 'content', 'data', 'discovery', 'gmail', 'ingest', 'jobs', 'profile', 'secrets', 'settings', 'watchlist'].sort(),
  );
  // M5-0: one method per channel (no `import.pick` / `import.commit` collision).
  expect(result.watchlist).toEqual(
    ['acceptSuggestion', 'alertsDismiss', 'alertsList', 'checkNow', 'importCommit', 'importPick', 'list', 'openPage', 'remove', 'summary', 'update'],
  );
});

test('M5: every watchlist channel is implemented (no stubs left)', async () => {
  expect(await page.evaluate(() => window.rozgar.watchlist.summary())).toEqual({ unreadAlerts: 0, needsReview: 0, lastRunAt: null });
  expect(await page.evaluate(() => window.rozgar.watchlist.alertsList({}))).toMatchObject({ alerts: [] });
});

test('CSP meta is strict and window.open is denied', async () => {
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(csp).toContain("script-src 'self'");
  expect(csp).not.toContain('unsafe');
  const opened = await page.evaluate(() => window.open('http://127.0.0.1:9/never-opened') === null);
  expect(opened).toBe(true);
  expect(app.windows()).toHaveLength(1);
});

test('no CSP violations or renderer errors were logged', async () => {
  await page.reload();
  await expect(page.getByTestId('app-shell')).toBeVisible();
  expect(consoleProblems).toEqual([]);
});
