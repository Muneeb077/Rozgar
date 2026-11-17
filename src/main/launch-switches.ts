/**
 * Command-line switch allowlist for packaged builds (B1-RB06, SECURITY §4.4). Free of Electron
 * imports so it can be unit-tested.
 *
 * A packaged Rozgar starts only if every switch on its command line is one that a normal launch
 * passes. Anything else (Chromium/V8/Node switches such as `--gpu-launcher`, `--disable-gpu-sandbox`,
 * `--remote-debugging-port`, `--allow-file-access-from-files`, `--inspect`, ...) makes it exit 1.
 * The research behind the list is in docs/loop/M1/NOTES-security-core.md ("Packaged switch allowlist").
 *
 * What counts as a switch follows Chromium's `base::CommandLine` parser, made stricter:
 * - any argument starting with `-` (Chromium accepts `--x` and `-x` on every platform);
 * - on Windows also any argument starting with `/` (Chromium accepts `/x` there);
 * - after a bare `--` Chromium stops parsing switches, but Electron's own Node option filter may not,
 *   so dash-arguments after it are checked too, and the bare `--` itself is refused.
 * Positional arguments (no prefix) are inert for Chromium and Rozgar and are allowed.
 */

export interface AllowedSwitch {
  /** Matches the whole argument. */
  pattern: RegExp;
  /** Who passes it, for the docs and the error message. */
  why: string;
}

export const ALLOWED_PACKAGED_SWITCHES: readonly AllowedSwitch[] = [
  // LaunchServices "process serial number" (Finder/Dock launches on older macOS; still possible).
  { pattern: /^-psn_\d+_\d+$/, why: 'macOS LaunchServices' },
  // Profile location; used by the packaged e2e harness. Only relocates the 0700 profile, whose keys
  // stay wrapped by the OS keychain.
  { pattern: /^--user-data-dir=[^\0]+$/, why: 'profile location (tests)' },
  // electron-builder's NSIS installer starts the app with it after an update.
  { pattern: /^--updated$/, why: 'Windows installer after an update' },
];

/** True if Chromium (or Electron's Node option filter) could read `arg` as a switch. */
export function isSwitchLike(arg: string, platform: NodeJS.Platform): boolean {
  return arg.startsWith('-') || (platform === 'win32' && arg.startsWith('/'));
}

/**
 * The first argument of `args` (process.argv without the executable) that is a switch not on the
 * allowlist, or undefined when the command line is acceptable.
 */
export function firstDisallowedSwitch(args: readonly string[], platform: NodeJS.Platform): string | undefined {
  for (const arg of args) {
    if (!isSwitchLike(arg, platform)) continue;
    if (ALLOWED_PACKAGED_SWITCHES.some((s) => s.pattern.test(arg))) continue;
    return arg;
  }
  return undefined;
}

/** The switch name for the log line (no value: it may hold a path). */
export function switchName(arg: string): string {
  const name = arg.replace(/^(?:--?|\/)/, '').split('=')[0] ?? '';
  const safe = name.replace(/[^\x20-\x7e]/g, '?').slice(0, 64);
  return arg.startsWith('/') ? `/${safe}` : `--${safe}`;
}

/**
 * Environment variables a packaged build refuses to start with (B1-RB2-05): the env forms of
 * refused switches and of Node debugging hooks. Electron/Chromium/Node act on them before any app
 * code runs (Chromium opens `ELECTRON_LOG_FILE` and starts logging, Node arms the `NODE_V8_COVERAGE`
 * dump of the main process), so they cannot be cleared in time; the app exits 1 instead, like for a
 * refused switch. Not listed (verified ignored on the fused build): `NODE_OPTIONS`,
 * `ELECTRON_RUN_AS_NODE`, `NODE_EXTRA_CA_CERTS`. `DYLD_*` are ignored by dyld itself (hardened
 * runtime, `build/after-pack.cjs`).
 */
export const FORBIDDEN_PACKAGED_ENV: readonly string[] = [
  'ELECTRON_ENABLE_LOGGING',
  'ELECTRON_LOG_FILE',
  'ELECTRON_ENABLE_STACK_DUMPING',
  'ELECTRON_DEBUG_NOTIFICATIONS',
  'ELECTRON_DEFAULT_ERROR_MODE',
  'NODE_V8_COVERAGE',
  'NODE_DEBUG',
  'NODE_DEBUG_NATIVE',
  'NODE_REDIRECT_WARNINGS',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'NODE_PATH',
  // Chromium's network service writes the TLS session keys there.
  'SSLKEYLOGFILE',
  // B1-RC05: Node's module compile cache. Main's V8 code cache would be read from (and written to)
  // a directory the environment chooses, outside the asar integrity check. Node enables it while
  // bootstrapping, so it cannot be cleared; refusing stops the app running with it and stops any
  // entry being written (the cache is flushed only at a normal exit). Residual: Node looks up the
  // entries of main's static ESM import graph before this check runs, so a crafted, pre-planted
  // entry is not stopped by app code (needs an Electron fuse; see NOTES-security-core.md).
  'NODE_COMPILE_CACHE',
  // Electron logs every app.asar read (path, offset) to $TMPDIR/app-access-log.txt (0644): which
  // modules load shows which features the user uses. Debug hook, same class as ELECTRON_LOG_FILE.
  'ELECTRON_LOG_ASAR_READS',
  // Electron appends --no-sandbox (also refused by the switch check, which runs first).
  'ELECTRON_DISABLE_SANDBOX',
];

/**
 * Reviewed and deliberately **not** refused (B1-RC05; checked against the strings in Electron 45's
 * framework binary and launched one by one on the fused `--mac dir` build, each started normally
 * unless noted):
 * - Turn something off or only tune output: `NODE_DISABLE_COMPILE_CACHE`, `NODE_PENDING_DEPRECATION`,
 *   `NODE_NO_WARNINGS`, `NODE_DISABLE_COLORS`, `NODE_SKIP_PLATFORM_CHECK`, `UV_THREADPOOL_SIZE`,
 *   `ELECTRON_ENABLE_SECURITY_WARNINGS` / `ELECTRON_DISABLE_SECURITY_WARNINGS`,
 *   `ELECTRON_DEBUG_DRAGGABLE_REGIONS`, `ELECTRON_DEBUG_MSIX_UPDATER`, `CHROME_HEADLESS`.
 * - Only act together with something already refused or fused off: `NODE_COMPILE_CACHE_PORTABLE`
 *   (needs the cache), `NODE_REPL_EXTERNAL_MODULE` (Electron itself exits 9 with the NodeOptions fuse
 *   off), `NODE_INSPECT_RESUME_ON_START` (inspector fused off), `SSL_CERT_FILE` / `SSL_CERT_DIR` (only
 *   with `--use-openssl-ca`), `ELECTRON_NO_ASAR` (child processes / run-as-node only).
 * - Not read by this build: `OPENSSL_CONF` / `NODE_OPENSSL_CONF_NAME` (BoringSSL; a garbage config is
 *   ignored), `NODE_ICU_DATA` (Chromium's ICU), `CHROME_LOG_FILE`.
 * - Features Rozgar's main process does not use: `NODE_CHANNEL_FD` (no `process.on('message')`),
 *   `NODE_UNIQUE_ID` / `NODE_CLUSTER_SCHED_POLICY` (cluster), `NODE_TEST_CONTEXT` (node:test),
 *   `NODE_REPL_HISTORY*`, `NODE_RUN_*`, `NODE_USE_ENV_PROXY` / `HTTP(S)_PROXY` (the transport uses
 *   `agent: false` with a fixed lookup; Chromium on macOS uses the system proxy settings).
 * - Resolution / trust tweaks with no effect on an asar-only app: `NODE_PRESERVE_SYMLINKS(_MAIN)` (no
 *   symlinks in app.asar), `NODE_USE_SYSTEM_CA` (adds the OS store Chromium already trusts),
 *   `ELECTRON_FORCE_IS_PACKAGED` (already packaged), `ELECTRON_PROFILE_INIT_SCRIPTS` (DevTools
 *   profiles of Electron's init scripts; DevTools are off).
 */
export const REVIEWED_HARMLESS_PACKAGED_ENV: readonly string[] = [
  'NODE_DISABLE_COMPILE_CACHE', 'NODE_PENDING_DEPRECATION', 'NODE_NO_WARNINGS', 'NODE_DISABLE_COLORS', 'NODE_SKIP_PLATFORM_CHECK',
  'UV_THREADPOOL_SIZE', 'ELECTRON_ENABLE_SECURITY_WARNINGS', 'ELECTRON_DISABLE_SECURITY_WARNINGS', 'ELECTRON_DEBUG_DRAGGABLE_REGIONS',
  'ELECTRON_DEBUG_MSIX_UPDATER', 'CHROME_HEADLESS', 'NODE_COMPILE_CACHE_PORTABLE', 'NODE_INSPECT_RESUME_ON_START', 'SSL_CERT_FILE',
  'SSL_CERT_DIR', 'ELECTRON_NO_ASAR', 'OPENSSL_CONF', 'NODE_ICU_DATA', 'CHROME_LOG_FILE', 'NODE_CHANNEL_FD', 'NODE_UNIQUE_ID',
  'NODE_TEST_CONTEXT', 'NODE_USE_ENV_PROXY', 'NODE_PRESERVE_SYMLINKS', 'NODE_PRESERVE_SYMLINKS_MAIN', 'NODE_USE_SYSTEM_CA',
  'ELECTRON_FORCE_IS_PACKAGED', 'ELECTRON_PROFILE_INIT_SCRIPTS',
];

/** The first forbidden variable set in `env` (any value, even empty), or undefined. */
export function firstForbiddenEnv(env: Readonly<Record<string, string | undefined>>): string | undefined {
  return FORBIDDEN_PACKAGED_ENV.find((name) => env[name] !== undefined);
}
