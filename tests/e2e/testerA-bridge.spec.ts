/**
 * M0 tester A: drives every `window.rozgar.*` function through the real preload + router in the built
 * app, and probes the renderer lockdown. Local pages only; nothing is opened in the system browser.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { MOCK_KEYCHAIN } from './launch-args';

const appRoot = join(import.meta.dirname, '..', '..');

let app: ElectronApplication;
let page: Page;
let userDataDir: string;

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-a-'));
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  app = await electron.launch({ args: [appRoot, `--user-data-dir=${userDataDir}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
});

test.afterAll(async () => {
  await app?.close();
  if (userDataDir) rmSync(userDataDir, { recursive: true, force: true });
});

/** Valid inputs for channels that still have no handler (M0; minus those wired in M1-1). */
const VALID: Record<string, unknown> = {
  'jobs.list': {},
  'jobs.skip': { id: 1 },
  'discovery.runNow': undefined,
  'discovery.status': undefined,
  'discovery.history': undefined,
  'applications.prepare': { jobId: 1 },
  'applications.get': { applicationId: 1 },
  'applications.saveDraft': { applicationId: 1, edits: { coverLetter: 'Dear team' } },
  'applications.fill': { jobId: 1 },
  'applications.markApplied': { id: 1 },
  'applications.list': undefined,
  'content.list': undefined,
  'content.update': { id: 'exp-a', locked: true },
  'content.create': { section: 'skills', text: 'TypeScript' },
  'content.remove': { id: 'exp-a' },
  'content.importTex': undefined,
  'ingest.github': { user: 'octocat' },
  'ingest.portfolio': { url: 'https://me.dev' },
  'ingest.textFile': undefined,
  'profile.get': undefined,
  'profile.set': {},
  // settings.get / settings.set / secrets.set / secrets.clear / data.wipe are implemented in M1-1
  // (tests/e2e/security-core.spec.ts); data.wipe would also restart the app.
  'settings.chooseTrackerFolder': undefined,
  'ai.usage': { from: '2026-11-01', to: '2026-11-10' },
  'ai.previewRequest': { applicationId: 1, task: 'tailor' },
  'gmail.connect': undefined,
  'gmail.disconnect': undefined,
  'data.export': undefined,
};

test('every unimplemented channel rejects with a parseable NOT_IMPLEMENTED error', async () => {
  const results = await page.evaluate(async (valid) => {
    const out: Record<string, string> = {};
    const api = window.rozgar as unknown as Record<string, Record<string, (i?: unknown) => Promise<unknown>>>;
    for (const [channel, input] of Object.entries(valid)) {
      const [ns, m] = channel.split('.') as [string, string];
      try {
        await api[ns]![m]!(input);
        out[channel] = 'resolved';
      } catch (err) {
        out[channel] = (err as Error).message;
      }
    }
    return out;
  }, VALID);
  for (const [channel, message] of Object.entries(results)) {
    expect(message, channel).toContain(`RozgarIpcError:NOT_IMPLEMENTED:${channel} is not implemented yet`);
  }
});

test('the rejected value is a real Error (instanceof works across the context bridge)', async () => {
  const r = await page.evaluate(async () => {
    try {
      await window.rozgar.discovery.status();
      return null;
    } catch (err) {
      return { isError: err instanceof Error, name: (err as Error).name };
    }
  });
  expect(r).toEqual({ isError: true, name: 'Error' });
});

test('the bridge drops extra arguments (sends exactly one) and the call still succeeds', async () => {
  const r = await page.evaluate(() =>
    (window.rozgar.app.ping as unknown as (...a: unknown[]) => Promise<string>)(undefined, 'smuggled', 3),
  );
  expect(r).toBe('pong');
});

test('payloads that do not survive structured clone are rejected in the renderer, not in main', async () => {
  const message = await page.evaluate(async () => {
    try {
      await (window.rozgar.jobs.skip as unknown as (i: unknown) => Promise<unknown>)({ id: 1, fn: () => 1 });
      return 'resolved';
    } catch (err) {
      return (err as Error).message;
    }
  });
  // Not a RozgarIpcError: Electron refuses to clone the function before anything reaches main.
  expect(message).not.toContain('RozgarIpcError');
});

test('bridge functions cannot be replaced or extended', async () => {
  const r = await page.evaluate(() => {
    const api = window.rozgar as unknown as Record<string, Record<string, unknown>>;
    const before = api['app']!['ping'];
    try {
      api['app']!['ping'] = () => Promise.resolve('hacked');
    } catch {
      /* frozen */
    }
    try {
      api['fs'] = { read: () => 1 };
    } catch {
      /* frozen */
    }
    return { same: api['app']!['ping'] === before, fs: 'fs' in api, appFrozen: Object.isFrozen(api['app']) };
  });
  expect(r).toEqual({ same: true, fs: false, appFrozen: true });
});

test('in-page navigation to another local file is blocked', async () => {
  const before = page.url();
  await page.evaluate(() => {
    window.location.href = 'file:///etc/hosts';
  });
  await page.waitForTimeout(500);
  // Ask main for the real URL: Playwright's own locators keep waiting for the cancelled navigation.
  const url = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.getURL());
  expect(url).toBe(before);
  expect(await page.evaluate(() => !!document.querySelector('[data-testid="app-shell"]'))).toBe(true);
});

test('iframes are blocked by CSP (frame-src none)', async () => {
  const loaded = await page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const f = document.createElement('iframe');
        f.src = 'file:///etc/hosts';
        f.onload = () => {
          try {
            resolve(!!f.contentDocument?.body?.textContent);
          } catch {
            resolve(false);
          }
        };
        document.body.appendChild(f);
        setTimeout(() => resolve(false), 1000);
      }),
  );
  expect(loaded).toBe(false);
  await page.evaluate(() => document.querySelectorAll('iframe').forEach((f) => f.remove()));
});

test('permission requests are denied', async () => {
  const r = await page.evaluate(async () => ({
    notification: await Notification.requestPermission(),
    geolocation: (await navigator.permissions.query({ name: 'geolocation' })).state,
  }));
  expect(r).toEqual({ notification: 'denied', geolocation: 'denied' });
});

test('inline script injection is blocked by CSP', async () => {
  const ran = await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const s = document.createElement('script');
    s.textContent = 'window.__inlineRan = true';
    document.head.appendChild(s);
    return w['__inlineRan'] === true;
  });
  expect(ran).toBe(false);
});

test('eval is blocked by CSP for page-owned scripts', async () => {
  // Code run through page.evaluate (CDP) is exempt from the eval check, so the probe must be a real
  // 'self' script. It is written next to the built index.html for this test only.
  const probe = join(appRoot, 'out', 'renderer', '__testerA-eval-probe.js');
  writeFileSync(probe, "try { window.__ev = String(eval('1+1')); } catch (e) { window.__ev = 'blocked:' + e.name; }\n");
  try {
    const result = await page.evaluate(
      () =>
        new Promise<unknown>((resolve) => {
          const s = document.createElement('script');
          s.src = './__testerA-eval-probe.js';
          s.onload = () => resolve((window as unknown as Record<string, unknown>)['__ev']);
          s.onerror = () => resolve('load error');
          document.head.appendChild(s);
        }),
    );
    expect(result).toBe('blocked:EvalError');
  } finally {
    rmSync(probe, { force: true });
  }
});

test('only one window exists after the probes', () => {
  expect(app.windows()).toHaveLength(1);
});
