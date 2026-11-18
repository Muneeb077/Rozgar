/**
 * M4-1 (gstatic, docs/loop/M4/NOTES-browser.md): the Rozgar browser — the real `createBrowserHost`
 * with Rozgar's launch options and privacy prefs, on the system Chrome — contacts no host of its own
 * beyond the documented list (`ROZGAR_BROWSER_BACKGROUND_HOSTS`). Its traffic goes to the net guard's
 * browser proxy (refused there, nothing leaves) and no host name resolves; the job page is served
 * by a Playwright route.
 *
 * Control: the same launch **without** Rozgar's `SafeBrowsingHashPrefixRealTimeLookups` switch tries
 * `www.gstatic.com` (Safe Browsing's OHTTP key fetch), so the check below can see the request it
 * guards against. Headless (same background requests as headed, measured); about 25 s per launch.
 * Skipped when neither Chrome nor Edge is installed.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { expect, guardedBrowserArgs, test, type NetAttempt } from './net-guard';
import { createBrowserHost, ROZGAR_BROWSER_BACKGROUND_HOSTS, type ApplyLaunchOptions } from '../../src/main/apply/browser';
import { findInstalledBrowser } from '../../src/main/readiness';

test.describe.configure({ mode: 'serial' });

const JOB_HOST = 'job-boards.greenhouse.io';
const JOB_URL = `https://${JOB_HOST}/example/jobs/1`;
const FORM = '<!doctype html><title>Apply</title><form><label>First name <input name="first_name" autocomplete="given-name"></label><label>Email <input type="email" name="email"></label><label>Resume <input type="file" name="resume"></label></form>';
const WATCH_MS = 22_000;

let dir: string;
test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-m4-1-browser-'));
});
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Opens the job page in a Rozgar browser, idles, closes; returns the hosts its proxy saw. */
async function hostsTried(name: string, netGuard: { take(): NetAttempt[] }, tweak: (o: ApplyLaunchOptions) => ApplyLaunchOptions): Promise<string[]> {
  const guard = await guardedBrowserArgs();
  netGuard.take();
  const host = createBrowserHost({
    userData: join(dir, name),
    launch: async (profileDir, options) => {
      const o = tweak(options);
      const ctx = await chromium.launchPersistentContext(profileDir, { ...o, headless: true, args: [...o.args, ...guard] });
      await ctx.route(`https://${JOB_HOST}/**`, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: FORM }));
      return ctx;
    },
  });
  try {
    const page = await host.openPage(JOB_URL);
    await page.locator('input[name="first_name"]').fill('Test');
    await page.waitForTimeout(WATCH_MS);
  } finally {
    await host.close();
  }
  return [...new Set(netGuard.take().filter((a) => a.kind.startsWith('browser-proxy-')).map((a) => hostOf(a.target)))].sort();
}

/** `CONNECT` targets are `host:port`; plain-HTTP ones `METHOD http://host[:port]/path`. */
function hostOf(target: string): string {
  const t = target.includes(' ') ? target.slice(target.indexOf(' ') + 1) : target;
  if (/^https?:\/\//.test(t)) return new URL(t).hostname;
  return t.replace(/:\d+$/, '');
}

const browserInstalled = findInstalledBrowser(process.platform, process.env, homedir()) !== null;

test('control: without the switch the browser tries www.gstatic.com', async ({ netGuard }) => {
  test.skip(!browserInstalled, 'no Chrome or Edge installed');
  test.setTimeout(90_000);
  const hosts = await hostsTried('control', netGuard, (o) => ({
    ...o,
    args: o.args.map((a) => (a.startsWith('--disable-features=') ? a.replace(',SafeBrowsingHashPrefixRealTimeLookups', '') : a)),
  }));
  expect(hosts).toContain('www.gstatic.com');
});

test('the Rozgar browser tries only the documented hosts (no www.gstatic.com)', async ({ netGuard }) => {
  test.skip(!browserInstalled, 'no Chrome or Edge installed');
  test.setTimeout(90_000);
  const hosts = await hostsTried('rozgar', netGuard, (o) => o);
  const allowed = new Set([...ROZGAR_BROWSER_BACKGROUND_HOSTS, JOB_HOST]);
  expect(hosts.filter((h) => !allowed.has(h))).toEqual([]);
  expect(hosts).not.toContain('www.gstatic.com');
  expect(hosts).not.toContain('content-autofill.googleapis.com');
});
