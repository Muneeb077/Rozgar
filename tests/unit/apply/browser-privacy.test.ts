/**
 * M2 round 2 privacy decision for the Rozgar browser: autofill (addresses, payments), password saving
 * and suggestions, translate, sign-in and sync off; no metrics or crash uploads; the component updater
 * stays on. Checks the launch options and the prefs written into the profile before launch.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyLaunchOptions,
  applyPrivacyPrefs,
  applyProfileDir,
  createBrowserHost,
  PLAYWRIGHT_DISABLED_FEATURES,
  ROZGAR_BROWSER_PREFS,
} from '../../../src/main/apply/browser';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rozgar-browser-privacy-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const readJson = (f: string) => JSON.parse(readFileSync(f, 'utf8')) as Record<string, Record<string, unknown>>;

describe('Rozgar browser privacy settings', () => {
  it('launch options: no sync, sign-in/first-run, crash or reliability uploads; component updates stay on', () => {
    for (const channel of ['chrome', 'msedge'] as const) {
      const o = applyLaunchOptions(channel);
      for (const a of ['--disable-sync', '--no-first-run', '--no-default-browser-check', '--disable-breakpad', '--disable-crash-reporter', '--disable-domain-reliability', '--metrics-recording-only']) {
        expect(o.args, a).toContain(a);
      }
      expect(o.ignoreDefaultArgs).toEqual(['--disable-component-update']);
      expect(o.args).not.toContain('--disable-component-update');
      // One --disable-features: Chrome keeps the last, so it carries Playwright's list and Rozgar's.
      const features = o.args.filter((a) => a.startsWith('--disable-features='));
      expect(features).toHaveLength(1);
      const list = features[0]!.slice('--disable-features='.length).split(',');
      expect(list).toEqual(expect.arrayContaining(['AutofillServerCommunication', 'Translate', ...PLAYWRIGHT_DISABLED_FEATURES]));
    }
  });

  it("repeats the installed playwright-core's own --disable-features list exactly (upgrade drift check)", () => {
    const bundle = readFileSync(join(import.meta.dirname, '..', '..', '..', 'node_modules', 'playwright-core', 'lib', 'coreBundle.js'), 'utf8');
    const m = /disabledFeatures = \[([\s\S]*?)\]\.filter\(Boolean\)/.exec(bundle);
    expect(m, 'playwright-core chromiumSwitches disabledFeatures not found').not.toBeNull();
    const installed = [...m![1]!.replace(/\/\/.*$/gm, '').matchAll(/"([^"]+)"/g)].map((x) => x[1]);
    expect(installed).toEqual([...PLAYWRIGHT_DISABLED_FEATURES]);
  });

  it('the prefs written before launch turn off autofill, passwords, translate and sign-in, and metrics reporting', async () => {
    const seen: { prefs: Record<string, Record<string, unknown>>; local: Record<string, Record<string, unknown>> }[] = [];
    const launch = vi.fn((profile: string) => {
      seen.push({ prefs: readJson(join(profile, 'Default', 'Preferences')), local: readJson(join(profile, 'Local State')) });
      const ctx = { on: () => undefined, pages: () => [], close: () => Promise.resolve() };
      return Promise.resolve(ctx as unknown as BrowserContext);
    });
    const host = createBrowserHost({ userData: dir, launch });
    await host.openPage('https://jobs.lever.co/x/y').catch(() => undefined);
    expect(launch).toHaveBeenCalledTimes(1);
    const { prefs, local } = seen[0]!;
    expect(prefs['autofill']).toMatchObject({ enabled: false, profile_enabled: false, credit_card_enabled: false });
    expect(prefs['credentials_enable_service']).toBe(false);
    expect(prefs['credentials_enable_autosignin']).toBe(false);
    expect(prefs['profile']).toMatchObject({ password_manager_enabled: false });
    expect(prefs['translate']).toMatchObject({ enabled: false });
    expect(prefs['signin']).toMatchObject({ allowed: false, allowed_on_next_startup: false });
    expect(local['user_experience_metrics']).toMatchObject({ reporting_enabled: false });
  });

  it('merges into an existing profile: Chrome state is kept, a user change to a privacy pref is reset', () => {
    const profile = applyProfileDir(dir);
    mkdirSync(join(profile, 'Default'), { recursive: true });
    writeFileSync(join(profile, 'Default', 'Preferences'), JSON.stringify({ autofill: { profile_enabled: true, last_version_deduped: 7 }, session: { restore_on_startup: 5 } }));
    writeFileSync(join(profile, 'Local State'), '{not json');
    applyPrivacyPrefs(profile);
    const prefs = readJson(join(profile, 'Default', 'Preferences'));
    expect(prefs['autofill']).toEqual({ ...ROZGAR_BROWSER_PREFS.autofill, last_version_deduped: 7 });
    expect(prefs['session']).toEqual({ restore_on_startup: 5 });
    expect(readJson(join(profile, 'Local State'))['user_experience_metrics']).toEqual({ reporting_enabled: false });
  });
});
