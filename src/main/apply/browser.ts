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
 * such as CRLSet), so Playwright's default `--disable-component-update` is dropped. Safe Browsing's
 * real-time lookups (the `www.gstatic.com` key fetch) are off (M4-1).
 *
 * Session cleanup (B4-04): a fill session leaves nothing of the form or the job site behind. When a
 * Rozgar tab closes, its sites' data is cleared through CDP (`Storage.clearDataForOrigin`, all
 * storage types incl. cookies) unless another open tab is on the same site; when the last tab closes,
 * Rozgar closes its browser. Before Rozgar closes the browser (last tab, app quit, wipe) it clears
 * every visited site's data, all cookies and the cache through CDP, and **after the browser has
 * exited** it deletes everything in the profile folder(s) except the two preference files Chrome needs
 * to start with Rozgar's privacy settings ({@link scrubBrowserProfile}): session-restore files
 * (`Sessions/`, `Current/Last Session|Tabs`), `Web Data` (autofill), `History`, Local/Session Storage,
 * IndexedDB, caches, cookies (`Network/`), service workers. The same scrub runs when the host is
 * created (app start: leftovers of a crash) and before every launch.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
export const ROZGAR_DISABLED_FEATURES: readonly string[] = [
  'AutofillServerCommunication',
  'Translate',
  /**
   * M4-1 (docs/loop/M4/NOTES-browser.md): Safe Browsing's hash-prefix real-time lookups. Their OHTTP
   * key fetch (`https://www.gstatic.com/ohttp_gateway/hpke_public_keys/v1/sbc_prod`) was the
   * unexplained `www.gstatic.com` request; each lookup then goes through a Google OHTTP relay. Safe
   * Browsing itself stays on with its local lists; Rozgar fills only on four allow-listed ATS hosts.
   */
  'SafeBrowsingHashPrefixRealTimeLookups',
];

/**
 * M4-1: the only hosts the Rozgar browser contacts on its own (besides the pages Rozgar opens), as
 * measured with every host blocked (NOTES-browser.md). `tests/e2e/m4-1-browser-hosts.spec.ts`
 * fails when Chrome tries anything else.
 * - `update.googleapis.com`: component updater, kept on purpose (CRLSet and other security data).
 * - `clients1.google.com`: Chrome's install-level RLZ "promotion" ping (`/tools/pso/ping`), sent by
 *   Google-branded Chrome about 90 s after start; no switch or preference turns it off and it
 *   carries no Rozgar browsing data.
 */
export const ROZGAR_BROWSER_BACKGROUND_HOSTS: readonly string[] = ['update.googleapis.com', 'clients1.google.com'];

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

/**
 * B4-04: what a Chrome profile folder keeps between Rozgar sessions: only the preference files that
 * carry Rozgar's privacy settings ({@link ROZGAR_BROWSER_PREFS}); no saved logins exist and autofill
 * is off. Everything else Chrome writes there is site data or session state and is deleted.
 */
export const KEPT_PROFILE_FILES: readonly string[] = ['Preferences', 'Secure Preferences'];

/** Chrome profile folders inside a user-data dir (`Default`, `Profile 1`, guest/system profiles). */
const PROFILE_DIR_RE = /^(Default|Profile \d+|Guest Profile|System Profile)$/;

/**
 * Deletes the site data and session state of every profile in the Rozgar browser's user-data dir
 * (B4-04), keeping {@link KEPT_PROFILE_FILES} and the browser-wide files at the top (`Local State`,
 * component-updater data such as the CRLSet). Only call it while Rozgar's browser is not running.
 * Returns the removed entries (relative to `profileDir`); never throws (a file Chrome still holds is
 * retried, then left for the next scrub).
 */
export function scrubBrowserProfile(profileDir: string): string[] {
  const removed: string[] = [];
  let top: string[];
  try {
    top = readdirSync(profileDir);
  } catch {
    return removed;
  }
  for (const name of top.filter((n) => PROFILE_DIR_RE.test(n))) {
    const dir = join(profileDir, name);
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const e of entries) {
      if (KEPT_PROFILE_FILES.includes(e)) continue;
      try {
        // (Missing already = ENOENT, ignored below; no `force` option in apply code: no-submit scan.)
        rmSync(join(dir, e), { recursive: true, maxRetries: 3, retryDelay: 50 });
        removed.push(join(name, e));
      } catch {
        // Gone already, or left for the next scrub (start-up / next launch).
      }
    }
  }
  return removed;
}

/** `https://host[:port]` of an http(s) URL, else null (about:blank, chrome://, data:, ...). */
function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null;
  } catch {
    return null;
  }
}

/** A promise that settles within `ms` (a CDP call into a hung browser must not block a close). */
const within = <T>(p: Promise<T>, ms: number): Promise<T | undefined> =>
  Promise.race([p.catch(() => undefined), new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms).unref?.())]);

/**
 * Clears site data through CDP, best effort: each origin's storage of every type (cookies, local and
 * session storage, IndexedDB, cache storage, service workers, ...), plus, with `everything`, all
 * cookies and the HTTP cache of the profile.
 */
async function clearSiteData(ctx: BrowserContext, via: Page, origins: Iterable<string>, everything: boolean): Promise<void> {
  if (typeof ctx.newCDPSession !== 'function' || via.isClosed()) return;
  const session = await ctx.newCDPSession(via);
  try {
    for (const origin of origins) await session.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
    if (everything) {
      await session.send('Network.clearBrowserCookies');
      await session.send('Network.clearBrowserCache');
    }
  } finally {
    await session.detach().catch(() => undefined);
  }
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
  /** B4-04: the sites each Rozgar tab loaded (any frame), and all sites of this browser session. */
  const visited = new WeakMap<Page, Set<string>>();
  const sessionOrigins = new Set<string>();

  // Leftovers of a session that ended without cleanup (crash, kill): the browser is not running yet.
  scrubBrowserProfile(profileDir);

  /** After Rozgar's browser has exited: delete its site data and session files (B4-04). */
  const afterExit = () => {
    sessionOrigins.clear();
    scrubBrowserProfile(profileDir);
    // Chrome may write its last session file just after the connection closes: scrub once more,
    // unless a new session has started meanwhile.
    setTimeout(() => {
      if (!context && !starting) scrubBrowserProfile(profileDir);
    }, 1_500).unref?.();
  };

  const track = (ctx: BrowserContext, page: Page) => {
    if (visited.has(page)) return;
    const mine = new Set<string>();
    visited.set(page, mine);
    const note = (url: string) => {
      const o = originOf(url);
      if (o) {
        mine.add(o);
        sessionOrigins.add(o);
      }
    };
    note(page.url());
    page.on('framenavigated', (frame) => note(frame.url()));
    page.on('close', () => void onPageClosed(ctx, page));
  };

  /** A Rozgar tab closed: clear its sites' data, or close the browser when it was the last tab. */
  const onPageClosed = async (ctx: BrowserContext, page: Page) => {
    if (context !== ctx) return;
    const remaining = ctx.pages().filter((p) => p !== page && !p.isClosed());
    if (remaining.length === 0) {
      await host.close();
      return;
    }
    const stillUsed = new Set(remaining.flatMap((p) => [...(visited.get(p) ?? [])]));
    const gone = [...(visited.get(page) ?? [])].filter((o) => !stillUsed.has(o));
    if (gone.length > 0) await within(clearSiteData(ctx, remaining[0]!, gone, false), 2_000);
  };

  const start = async (): Promise<BrowserContext> => {
    ensurePrivateDir(profileDir);
    scrubBrowserProfile(profileDir);
    applyPrivacyPrefs(profileDir);
    const errors: string[] = [];
    for (const channel of channels) {
      try {
        const ctx = await launch(profileDir, applyLaunchOptions(channel));
        ctx.on('close', () => {
          // The browser quit on its own (the user quit it): clean up after it.
          if (context === ctx) {
            context = null;
            running = null;
            afterExit();
          }
        });
        ctx.on('page', (p) => track(ctx, p));
        for (const p of ctx.pages()) track(ctx, p);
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

  const host: BrowserHost = {
    async openPage(url) {
      const ctx = await getContext();
      // A fresh persistent context opens with one blank tab: reuse it.
      const blank = ctx.pages().find((p) => p.url() === 'about:blank');
      const page = blank ?? (await ctx.newPage());
      track(ctx, page);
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
      if (!ctx) return;
      // B4-04: clear what the job sites stored while the browser can still do it itself ...
      const via = ctx.pages().find((p) => !p.isClosed());
      if (via) await within(clearSiteData(ctx, via, [...sessionOrigins], true), 2_000);
      await ctx.close().catch(() => undefined);
      // ... then, with the browser gone, delete the session files and the rest of the site data.
      afterExit();
    },
    channel: () => running,
  };
  return host;
}
