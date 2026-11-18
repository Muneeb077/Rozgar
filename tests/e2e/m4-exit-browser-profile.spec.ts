/**
 * M4 exit check: the Rozgar browser profile scrub (B4-04) and the "last tab closes the Rozgar browser"
 * behaviour (M4-F2) in the real (unpackaged, e2e-bundle) app, through the net guard.
 *
 * A tiny seams module (written to the temp dir at run time) runs the real Rozgar browser host with
 * the real system Chrome, headless, every request answered in-process by an inline form page that
 * also writes the fixture values into localStorage / IndexedDB / a cookie. The spec drives the
 * `BrowserHost` from main through `app.evaluate` (the fill itself is `page.fill`, never a click on
 * any submit control; the page has none).
 *
 * - fill -> close the last tab -> the browser exits, the profile keeps only the preference files ->
 *   fill again works;
 * - the Rozgar browser crashes (SIGKILL) mid-fill -> the profile is scrubbed and the next fill works;
 * - Rozgar itself is killed (SIGKILL) mid-fill -> whether the Rozgar browser outlives it, and whether
 *   the next start scrubs what it left.
 *
 * Mock keychain; no network (net guard; Chrome's host resolution disabled); no screen capture.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page as BrowserPage } from 'playwright-core';
import { electron, expect, test, type ElectronApplication } from './net-guard';
import { MOCK_KEYCHAIN } from './launch-args';

test.describe.configure({ mode: 'serial' });

const appRoot = join(import.meta.dirname, '..', '..');
const NAME = 'Quincy Exitcheck-Zebedee';
const EMAIL = 'quincy.exitcheck@example.org';
const FORM_URL = 'https://job-boards.greenhouse.io/exitcheck/jobs/4242';

const FORM = `<!doctype html><html><head><title>Apply</title></head><body>
<form onsubmit="return false"><input id="name" name="name"><input id="email" name="email" type="email"><textarea id="cover"></textarea></form>
<script>
  localStorage.setItem('draft', ${JSON.stringify(NAME)});
  sessionStorage.setItem('draft', ${JSON.stringify(EMAIL)});
  document.cookie = 'who=' + encodeURIComponent(${JSON.stringify(EMAIL)}) + '; path=/; max-age=86400; secure';
  const r = indexedDB.open('exitcheck', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('s');
  r.onsuccess = () => { const t = r.result.transaction('s', 'readwrite'); t.objectStore('s').put(${JSON.stringify(NAME)}, 'k'); };
</script></body></html>`;

const SEAMS = `
export function createSeams() {
  return {
    wrapBrowserLaunch: (launch) => async (dir, options) => {
      const ctx = await launch(dir, { ...options, headless: true, args: [...(options.args ?? []), '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] });
      await ctx.route('**/*', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: ${JSON.stringify(FORM)} }));
      return ctx;
    },
    ready(services) { globalThis.__exit = { browser: services.browser }; },
  };
}
`;

let dir = '';
let userData = '';
let profileDir = '';
let app: ElectronApplication | null = null;

async function launch(): Promise<ElectronApplication> {
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  env['ROZGAR_E2E_SEAMS'] = join(dir, 'seams.mjs');
  const a = await electron.launch({ args: [appRoot, `--user-data-dir=${userData}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  const page = await a.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await expect.poll(() => a.evaluate(() => Boolean((globalThis as { __exit?: unknown }).__exit)), { timeout: 30_000 }).toBe(true);
  return a;
}

/** Opens the form in the Rozgar browser and types the fixture values (no click, nothing submitted). */
async function fill(a: ElectronApplication): Promise<void> {
  await a.evaluate(async (_e, { url, name, email }) => {
    const x = (globalThis as unknown as { __exit: { browser: { openPage(u: string): Promise<BrowserPage> } } }).__exit;
    const p = await x.browser.openPage(url);
    await p.fill('#name', name);
    await p.fill('#email', email);
    await p.fill('#cover', `Hello, I am ${name}`);
    // Give the page script (storage writes) and Chrome's session service time to persist.
    await p.waitForFunction(() => localStorage.getItem('draft') !== null);
    await new Promise((r) => setTimeout(r, 1500));
  }, { url: FORM_URL, name: NAME, email: EMAIL });
}

const browserRunning = (a: ElectronApplication) => a.evaluate(() => (globalThis as unknown as { __exit: { browser: { channel(): string | null } } }).__exit.browser.channel());

/** Pids of Chrome processes using the Rozgar browser profile. */
function chromePids(): number[] {
  try {
    const out = execFileSync('/usr/bin/pgrep', ['-f', `user-data-dir=${profileDir}`], { encoding: 'utf8' });
    return out.split('\n').filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

const walk = (d: string): string[] =>
  existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.isFile() ? [join(d, e.name)] : [])) : [];

/** Profile files (under the profile folders) holding the fixture values, raw / UTF-16. */
function leaks(): string[] {
  return walk(profileDir).flatMap((f) => {
    const b = readFileSync(f);
    return [NAME, EMAIL, encodeURIComponent(EMAIL)].filter((n) => b.includes(Buffer.from(n)) || b.includes(Buffer.from(n, 'utf16le'))).map((n) => `${f.slice(profileDir.length + 1)}: ${n}`);
  });
}

const profileLeft = () => (existsSync(join(profileDir, 'Default')) ? readdirSync(join(profileDir, 'Default')).filter((f) => f !== 'Preferences' && f !== 'Secure Preferences') : []);

test.beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'rozgar-e2e-m4-exit-')));
  userData = join(dir, 'userData');
  profileDir = join(userData, 'apply-browser');
  writeFileSync(join(dir, 'seams.mjs'), SEAMS);
});

test.afterAll(async () => {
  if (app) await app.close().catch(() => undefined);
  for (const pid of chromePids()) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // gone
    }
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test('fill -> close the last tab -> the Rozgar browser exits and the profile is scrubbed -> fill again works', async () => {
  test.setTimeout(120_000);
  app = await launch();
  await fill(app);
  // Control: while the session runs, the fixture values are on disk somewhere in the profile.
  expect(leaks().length, 'control: the form values reached the profile while the browser ran').toBeGreaterThan(0);
  // The user closes the tabs.
  const closed = await app.evaluate(async (_e, url) => {
    const x = (globalThis as unknown as { __exit: { browser: { openPage(u: string): Promise<BrowserPage> } } }).__exit;
    // openPage on the running context returns a new tab; close both: the last close ends the browser.
    const p = await x.browser.openPage(url);
    const ctx = p.context();
    for (const t of ctx.pages()) await t.close();
    return ctx.pages().length;
  }, FORM_URL);
  expect(closed).toBe(0);
  await expect.poll(() => browserRunning(app!), { timeout: 15_000 }).toBeNull();
  await expect.poll(() => chromePids().length, { timeout: 15_000 }).toBe(0);
  await new Promise((r) => setTimeout(r, 2_500));
  expect(profileLeft()).toEqual([]);
  expect(leaks()).toEqual([]);

  // Fill again in a new Rozgar browser session.
  await fill(app);
  expect(await browserRunning(app)).not.toBeNull();
  await app.close();
  app = null;
  await new Promise((r) => setTimeout(r, 2_500));
  expect(profileLeft()).toEqual([]);
  expect(leaks()).toEqual([]);
});

test('the Rozgar browser crashes mid-fill: the profile is scrubbed and the next fill works', async () => {
  test.setTimeout(120_000);
  app = await launch();
  await fill(app);
  const pids = chromePids();
  expect(pids.length).toBeGreaterThan(0);
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // gone
    }
  }
  await expect.poll(() => browserRunning(app!), { timeout: 15_000 }).toBeNull();
  await new Promise((r) => setTimeout(r, 2_500));
  expect(profileLeft()).toEqual([]);
  expect(leaks()).toEqual([]);
  await fill(app);
  await app.close();
  app = null;
});

test('Rozgar is killed mid-fill: the Rozgar browser does not outlive it with the form, and the next start scrubs the profile', async () => {
  test.setTimeout(120_000);
  app = await launch();
  await fill(app);
  const proc = app.process();
  proc.kill('SIGKILL');
  await new Promise<void>((r) => (proc.exitCode !== null || proc.signalCode !== null ? r() : proc.once('exit', () => r())));
  // Chrome is driven over a pipe: when its parent dies, it should go too.
  await expect.poll(() => chromePids().length, { timeout: 15_000, message: 'the Rozgar browser outlived a killed Rozgar' }).toBe(0);
  await app.close().catch(() => undefined);
  app = null;
  // Control: nobody cleaned up after the kill, so the form values are still in the profile here.
  expect(leaks().length, 'control: the killed session left the form values behind').toBeGreaterThan(0);
  // Next start: the browser host scrubs leftovers before anything else.
  app = await launch();
  expect(profileLeft()).toEqual([]);
  expect(leaks()).toEqual([]);
  await app.close();
  app = null;
});
