/**
 * Browser host (SECURITY §4.6): `playwright-core` drives the **installed** Google Chrome, or
 * Microsoft Edge when Chrome is missing (`channel`), in a **headed** window the user can see and
 * submit from, with a **dedicated persistent profile** under Rozgar's userData — never the user's
 * own browser profile (cookies, saved passwords, extensions stay out of reach). Rozgar never
 * downloads a Playwright browser: only channels are launched, and a missing browser is reported.
 *
 * Privacy (M2 round 2 decision): the profile has autofill (addresses, payment methods), password
 * saving and suggestions, translate, sign-in and sync turned off, and no metrics or crash reports
 * are uploaded ({@link ROZGAR_BROWSER_ARGS}, {@link ROZGAR_BROWSER_PREFS}, written into the profile
 * before every launch). Chrome's component updater stays **on** (it delivers security components
 * such as CRLSet), so Playwright's default `--disable-component-update` is dropped.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { ensurePrivateDir } from '../paths';

/** Per-action timeout on the fill page (fill, setInputFiles, selectOption, ...). */
export const ACTION_TIMEOUT_MS = 5_000;

export const BROWSER_CHANNELS = ['chrome', 'msedge'] as const;
export type BrowserChannel = (typeof BROWSER_CHANNELS)[number];

/** Options Rozgar launches with. Exported so tests can assert the production settings. */
export interface ApplyLaunchOptions {
  channel: BrowserChannel;
  headless: false;
  /** Keep Chromium's sandbox (Playwright's default adds `--no-sandbox`). */
  chromiumSandbox: true;
  acceptDownloads: false;
  /** Use the real window size. */
  viewport: null;
  /** TLS errors are never ignored. */
  ignoreHTTPSErrors: false;
  /** No permissions are granted (geolocation, notifications, clipboard, ...). */
  permissions: [];
  /** Playwright's own handlers: a user closing the window must not kill Rozgar. */
  handleSIGINT: false;
  handleSIGTERM: false;
  handleSIGHUP: false;
  timeout: number;
  /** Privacy switches ({@link ROZGAR_BROWSER_ARGS}). */
  args: string[];
  /** Playwright defaults Rozgar drops: the component updater stays on. */
  ignoreDefaultArgs: string[];
}

/**
 * Chrome switches for the Rozgar browser: no sync, sign-in promos or first-run UI; no crash reports
 * (breakpad / crash reporter) or domain-reliability uploads; metrics are recorded locally only.
 * (Playwright passes most of these too; they are listed so Rozgar does not depend on its defaults.)
 * Plus one `--disable-features` with autofill server communication (field-type predictions from
 * content-autofill.googleapis.com) and translate off. Chrome keeps only the **last**
 * `--disable-features`, so Rozgar's repeats Playwright's own list (verified: with a bare extra switch
 * Chrome went back to network-time and search preconnects that Playwright's list turns off).
 */
export const ROZGAR_DISABLED_FEATURES: readonly string[] = ['AutofillServerCommunication', 'Translate'];

/**
 * playwright-core 1.65.0's `--disable-features` list (`chromiumSwitches.ts`), repeated here because
 * Chrome honours only the last switch. `tests/unit/apply/browser-privacy.test.ts` fails when the
 * installed playwright-core's list differs, so an upgrade cannot silently drop one.
 */
export const PLAYWRIGHT_DISABLED_FEATURES: readonly string[] = [
  'AvoidUnnecessaryBeforeUnloadCheckSync',
  'DestroyProfileOnBrowserClose',
  'HttpsUpgrades',
  'HttpsFirstBalancedModeAutoEnable',
  'LensOverlay',
  'MediaRouter',
  'PaintHolding',
  'ThirdPartyStoragePartitioning',
  'AvoidCorsURLLoaderRestartOnRedirect',
  'TcpPortRandomizationWin',
  'OptimizationHints',
  'NetworkTimeServiceQuerying',
  'AimEnabled',
  'PreconnectToSearch',
  'msForceBrowserSignIn',
  'msEdgeUpdateLaunchServicesPreferredVersion',
];

export const ROZGAR_BROWSER_ARGS: readonly string[] = [
  `--disable-features=${[...PLAYWRIGHT_DISABLED_FEATURES, ...ROZGAR_DISABLED_FEATURES].join(',')}`,
  '--disable-sync',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-breakpad',
  '--disable-crash-reporter',
  '--disable-domain-reliability',
  '--metrics-recording-only',
];

/** Playwright default switches Rozgar removes (component updates: CRLSet and other security data). */
export const ROZGAR_IGNORED_DEFAULT_ARGS: readonly string[] = ['--disable-component-update'];

/** Profile preferences (`Default/Preferences`) merged in before every launch. */
export const ROZGAR_BROWSER_PREFS = {
  autofill: { enabled: false, profile_enabled: false, credit_card_enabled: false },
  credentials_enable_service: false,
  credentials_enable_autosignin: false,
  profile: { password_manager_enabled: false },
  payments: { can_make_payment_enabled: false },
  translate: { enabled: false },
  signin: { allowed: false, allowed_on_next_startup: false },
  sync_promo: { show_on_first_run_allowed: false },
  browser: { has_seen_welcome_page: true },
} as const;

/** Browser-wide state (`Local State`) merged in before every launch: no metrics/crash reporting. */
export const ROZGAR_BROWSER_LOCAL_STATE = {
  user_experience_metrics: { reporting_enabled: false },
} as const;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

function deepMerge(base: Json, over: Json): Json {
  const out: Json = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = isObject(v) && isObject(out[k]) ? deepMerge(out[k], v) : isObject(v) ? deepMerge({}, v) : v;
  return out;
}

function mergeJsonFile(file: string, values: Json): void {
  let current: Json = {};
  if (existsSync(file)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (isObject(parsed)) current = parsed;
    } catch {
      // Unreadable: Chrome would reset it anyway; start from Rozgar's values.
    }
  }
  writeFileSync(file, JSON.stringify(deepMerge(current, values)), { mode: 0o600 });
}

/** Writes the privacy prefs into the Rozgar profile (kept: everything else Chrome stored there). */
export function applyPrivacyPrefs(profileDir: string): void {
  const defaultDir = join(profileDir, 'Default');
  mkdirSync(defaultDir, { recursive: true, mode: 0o700 });
  mergeJsonFile(join(defaultDir, 'Preferences'), ROZGAR_BROWSER_PREFS);
  mergeJsonFile(join(profileDir, 'Local State'), ROZGAR_BROWSER_LOCAL_STATE);
}

export function applyLaunchOptions(channel: BrowserChannel): ApplyLaunchOptions {
  return {
    channel,
    headless: false,
    chromiumSandbox: true,
    acceptDownloads: false,
    viewport: null,
    ignoreHTTPSErrors: false,
    permissions: [],
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    timeout: 30_000,
    args: [...ROZGAR_BROWSER_ARGS],
    ignoreDefaultArgs: [...ROZGAR_IGNORED_DEFAULT_ARGS],
  };
}

/** `playwright-core`'s `chromium.launchPersistentContext`, injectable for tests. */
export type LaunchPersistent = (userDataDir: string, options: ApplyLaunchOptions) => Promise<BrowserContext>;

/** The Rozgar-owned browser profile directory. */
export function applyProfileDir(userData: string): string {
  return join(userData, 'apply-browser');
}

export class BrowserUnavailableError extends Error {
  constructor(detail: string) {
    super(`Rozgar fills applications in Google Chrome or Microsoft Edge, and neither could be started. Install one of them and try again. (${detail})`);
    this.name = 'BrowserUnavailableError';
  }
}

export interface BrowserHost {
  /** Opens `url` in a tab of the Rozgar browser window (launching it on first use). */
  openPage(url: string): Promise<Page>;
  /** Closes the browser if Rozgar started it. */
  close(): Promise<void>;
  /** The channel that is running, if any. */
  channel(): BrowserChannel | null;
}

export interface BrowserHostOptions {
  userData: string;
  launch?: LaunchPersistent;
  channels?: readonly BrowserChannel[];
  navigationTimeoutMs?: number;
}

async function defaultLaunch(userDataDir: string, options: ApplyLaunchOptions): Promise<BrowserContext> {
  const { chromium } = await import('playwright-core');
  return chromium.launchPersistentContext(userDataDir, options);
}

export function createBrowserHost(opts: BrowserHostOptions): BrowserHost {
  const profileDir = applyProfileDir(opts.userData);
  const launch = opts.launch ?? defaultLaunch;
  const channels = opts.channels ?? BROWSER_CHANNELS;
  let context: BrowserContext | null = null;
  let running: BrowserChannel | null = null;
  let starting: Promise<BrowserContext> | null = null;

  const start = async (): Promise<BrowserContext> => {
    ensurePrivateDir(profileDir);
    applyPrivacyPrefs(profileDir);
    const errors: string[] = [];
    for (const channel of channels) {
      try {
        const ctx = await launch(profileDir, applyLaunchOptions(channel));
        ctx.on('close', () => {
          if (context === ctx) {
            context = null;
            running = null;
          }
        });
        context = ctx;
        running = channel;
        return ctx;
      } catch (e) {
        errors.push(`${channel}: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200)}`);
      }
    }
    throw new BrowserUnavailableError(errors.join('; '));
  };

  const getContext = async (): Promise<BrowserContext> => {
    if (context) return context;
    starting ??= start().finally(() => {
      starting = null;
    });
    return starting;
  };

  return {
    async openPage(url) {
      const ctx = await getContext();
      // A fresh persistent context opens with one blank tab: reuse it.
      const blank = ctx.pages().find((p) => p.url() === 'about:blank');
      const page = blank ?? (await ctx.newPage());
      // Filling actions must fail fast (a field that never becomes editable is left blank).
      page.setDefaultTimeout(ACTION_TIMEOUT_MS);
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: opts.navigationTimeoutMs ?? 45_000 });
      await page.bringToFront().catch(() => undefined);
      return page;
    },
    async close() {
      const ctx = context;
      context = null;
      running = null;
      await ctx?.close().catch(() => undefined);
    },
    channel: () => running,
  };
}
