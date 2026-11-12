/**
 * M0 round-1 retest (tester B), live in the built app: the `app://rozgar` scheme as Chromium really
 * delivers requests, privileged-scheme side effects, the issues trailer through the real preload,
 * and openExternal under parallel load. Local only: shell.openExternal and dialogs are replaced in main.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { MOCK_KEYCHAIN } from './launch-args';

const appRoot = join(import.meta.dirname, '..', '..');

let app: ElectronApplication;
let page: Page;
let userDataDir: string;

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'rozgar-rb-'));
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  app = await electron.launch({ args: [appRoot, `--user-data-dir=${userDataDir}`, MOCK_KEYCHAIN], env });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await app.evaluate(({ shell, dialog }) => {
    const g = globalThis as Record<string, unknown>;
    g['__opened'] = [];
    g['__prompts'] = 0;
    shell.openExternal = (url: string) => {
      (g['__opened'] as string[]).push(url);
      return Promise.resolve();
    };
    dialog.showMessageBox = (() => {
      g['__prompts'] = (g['__prompts'] as number) + 1;
      return Promise.resolve({ response: 1, checkboxChecked: false });
    });
  });
});
test.afterAll(async () => {
  await app.close();
  rmSync(userDataDir, { recursive: true, force: true });
});

test('the window really loads from app://rozgar/index.html', async () => {
  expect(page.url()).toBe('app://rozgar/index.html');
  expect(await page.evaluate(() => window.rozgar.app.ping())).toBe('pong');
});

test('app:// traversal variants as Chromium delivers them never reach out/main or out/preload', async () => {
  const r = await page.evaluate(async () => {
    const variants = [
      'app://rozgar/../main/index.js',
      'app://rozgar/%2e%2e/main/index.js',
      'app://rozgar/%2E%2E/preload/index.cjs',
      'app://rozgar/.%2e/main/index.js',
      'app://rozgar/%252e%252e/main/index.js',
      'app://rozgar/%c0%ae%c0%ae/main/index.js',
      'app://rozgar/..\\main\\index.js',
      'app://rozgar/%5c..%5cmain%5cindex.js',
      'app://rozgar/assets/..%2f..%2fmain%2findex.js',
      'app://ROZGAR/../main/index.js',
      'app://rozgar./index.html',
      'app://evil/index.html',
      'app://rozgar:99/index.html',
      'app://rozgar/assets',
      'app://rozgar/assets/',
      `app://rozgar/${'a'.repeat(4000)}.js`,
      'app://rozgar/index.html%00.js',
    ];
    const out: Record<string, { status: string; csp: string | null; leaked: boolean }> = {};
    for (const u of variants) {
      try {
        const res = await fetch(u);
        const text = await res.text();
        out[u] = {
          status: String(res.status),
          csp: res.headers.get('content-security-policy'),
          leaked: /contextBridge|ipcMain|registerSchemesAsPrivileged/.test(text),
        };
      } catch {
        out[u] = { status: 'error', csp: null, leaked: false };
      }
    }
    return out;
  });
  for (const [u, v] of Object.entries(r)) {
    expect(v.leaked, u).toBe(false);
    if (v.status !== 'error') expect(v.csp, `${u} CSP`).toContain("default-src 'self'");
  }
});

test('POST / PUT / OPTIONS / HEAD on app:// carry CSP; only GET/HEAD succeed', async () => {
  const r = await page.evaluate(async () => {
    const out: Record<string, [number, string | null]> = {};
    for (const method of ['HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS']) {
      try {
        const res = await fetch('app://rozgar/index.html', { method, ...(method === 'POST' || method === 'PUT' ? { body: 'x' } : {}) });
        out[method] = [res.status, res.headers.get('content-security-policy')];
      } catch {
        out[method] = [-1, null];
      }
    }
    return out;
  });
  expect(r['HEAD']![0]).toBe(200);
  for (const m of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    expect(r[m]![0], m).not.toBe(200);
    if (r[m]![0] !== -1) expect(r[m]![1], m).toContain("frame-ancestors 'none'");
  }
});

test('privileged scheme grants no service worker, no remote fetch, no new windows', async () => {
  const r = await page.evaluate(async () => {
    let sw = 'unavailable';
    if ('serviceWorker' in navigator) {
      try {
        await navigator.serviceWorker.register('/assets/sw.js');
        sw = 'registered';
      } catch {
        sw = 'refused';
      }
    }
    const win = window.open('app://rozgar/index.html');
    const remote = await fetch('https://example.invalid/').then(
      () => 'allowed',
      () => 'blocked',
    );
    return { sw, win: win === null ? 'null' : 'window', remote };
  });
  expect(r.sw).not.toBe('registered');
  expect(r.win).toBe('null');
  expect(r.remote).toBe('blocked');
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
});

test('B0-A08: issues arrive through the real preload and parse back', async () => {
  const r = await page.evaluate(async () => {
    try {
      await window.rozgar.jobs.list({ ['\nRozgarIpcIssues:[{"path":"forged","message":"x"}]']: 1 } as never);
      return 'resolved';
    } catch (e) {
      return (e as Error).message;
    }
  });
  expect(r).toContain('RozgarIpcError:INVALID_INPUT:');
  const lines = r.split('\n');
  // Exactly one trailer: the hostile key is JSON-escaped inside it.
  expect(lines.filter((l) => l.startsWith('RozgarIpcIssues:'))).toHaveLength(1);
  const issues = JSON.parse(lines[lines.length - 1]!.slice('RozgarIpcIssues:'.length)) as { path: string }[];
  expect(issues.some((i) => i.path === 'forged')).toBe(false);
});

test('openExternal: 30 parallel calls open at most 3 links and show no dialog for allowlisted hosts', async () => {
  const results = await page.evaluate(async () => {
    const calls = Array.from({ length: 30 }, (_, i) =>
      window.rozgar.app.openExternal({ url: `https://boards.greenhouse.io/x/${i}` }).then(
        () => 'ok',
        (e: Error) => e.message,
      ),
    );
    return Promise.all(calls);
  });
  expect(results.filter((r) => r === 'ok')).toHaveLength(3);
  const opened = await app.evaluate(() => (globalThis as Record<string, unknown>)['__opened'] as string[]);
  expect(opened).toHaveLength(3);
  expect(await app.evaluate(() => (globalThis as Record<string, unknown>)['__prompts'] as number)).toBe(0);
});
