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
];

/** The first forbidden variable set in `env` (any value, even empty), or undefined. */
export function firstForbiddenEnv(env: Readonly<Record<string, string | undefined>>): string | undefined {
  return FORBIDDEN_PACKAGED_ENV.find((name) => env[name] !== undefined);
}
