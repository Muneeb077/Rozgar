/**
 * B2-08: the e2e-wide no-network guard. **Every e2e spec imports `test` / `expect` (and `electron`,
 * if it launches the app) from here, never from `@playwright/test`** — enforced by
 * `tests/security/m2-retestB/e2e-net-guard.test.ts`.
 *
 * `electron.launch` starts the unpackaged app with:
 * - `--proxy-server=<recording proxy on 127.0.0.1>` and `--host-resolver-rules=MAP * ~NOTFOUND ...`:
 *   Chromium traffic of the app (main `net`, sessions, renderers) can only reach loopback; anything
 *   else reaches the recording proxy, which answers 403 and records it;
 * - `-r net-guard/preload.cjs` (Electron's preload switch; Playwright strips NODE_OPTIONS): Node sockets,
 *   DNS, `shell.openExternal` and any Chrome/Edge the app spawns (the Rozgar browser) are refused and
 *   recorded (see the preload);
 * - `HTTP(S)_PROXY` / `ALL_PROXY` pointing at the proxy for non-Node children that honour them.
 *
 * After **each test** an automatic fixture fails the test if anything was recorded since the last
 * check (that includes `beforeAll` / app start-up, e.g. the catch-up discovery run of B2-08), and
 * attaches the attempts. Whatever is left at the end of the worker fails the worker teardown.
 * A test that provokes attempts on purpose consumes them with `netGuard.take()`.
 *
 * The Rozgar browser (Chrome/Edge the app spawns) gets a second recording proxy: its attempts are
 * refused and reported on the test (annotation + attachment) but do not fail it (Chrome's own
 * background services and preconnects; see `isBrowserAttempt`).
 *
 * Startup watchdog (B2-FA04): every launch also loads `net-guard/startup-watchdog.cjs` (phase log +
 * Node diagnostic report on SIGUSR2). `firstWindow()` fails after {@link STARTUP_WATCHDOG_MS} instead
 * of Playwright's 30 s, and `close()` after {@link CLOSE_WATCHDOG_MS} instead of hanging: on either,
 * the launcher collects diagnostics (phases, the report with JS/native stacks and libuv handles,
 * macOS `sample` of main, the process tree, stdout/stderr, the app's `rozgar.log`) into
 * `test-results/startup-hang-<time>-<pid>/`, kills the app's process tree and throws, naming the
 * directory and the last phase. A hang can no longer stall the suite silently. A `close()` whose
 * main process already ran its `exit` handler (slow native teardown under heavy load) is killed and
 * resolves, with the diagnostics kept and a line on stderr.
 *
 * Teardown isolation (B3-04): `close()` also waits for every Rozgar browser (Chrome/Edge) this app
 * spawned to exit — the preload records each one's pid — for up to {@link BROWSER_EXIT_MS}, then
 * kills its process tree with a line on stderr. A launch first closes any app a previous spec left
 * running, and the worker teardown closes whatever is still open, so a late Chrome request (update
 * check) can no longer land in the next spec, and no spec needs its own "quit" test. Rozgar browser
 * attempts recorded before a close outside a test (`afterAll`) are refused and dropped there, with a
 * count on stderr, instead of being reported on the next spec's first test.
 *
 * Gaps (see BUGS.md B2-R09–R13; full list in `net-guard/preload.cjs`): packaged-build specs spawn a
 * fused binary that refuses NODE_OPTIONS and the proxy/host-resolver switches, so they are not
 * covered (opt-in only); Chrome launched by a spec itself (not by the app) is covered only through
 * `guardedBrowserArgs()` (apply.spec, apply-guard.spec pass it), and its attempts are reported, not
 * failed, like the Rozgar browser's.
 */
import { execFile } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test as base, type ElectronApplication } from '@playwright/test';

export { expect };
export type { ElectronApplication, Page } from '@playwright/test';

export interface NetAttempt {
  at: string;
  pid: number;
  process: string;
  kind: string;
  target: string;
}

export const NET_GUARD_PRELOAD = join(import.meta.dirname, 'net-guard', 'preload.cjs');
/** Not connection attempts: the preload notes each browser it re-launched with the guard switches. */
const INFO_KINDS = new Set(['browser-launch']);

const logDir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-netguard-'));
export const NET_GUARD_LOG = join(logDir, 'attempts.jsonl');
writeFileSync(NET_GUARD_LOG, '');

const record = (kind: string, target: string) =>
  appendFileSync(NET_GUARD_LOG, `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, process: 'proxy', kind, target: target.slice(0, 500) })}\n`);

function startProxy(prefix: string): Promise<{ server: Server; url: string }> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      record(`${prefix}-http`, `${req.method ?? '?'} ${req.url ?? ''}`);
      res.writeHead(403, { 'content-type': 'text/plain', connection: 'close' }).end('blocked by the e2e net guard (B2-08)');
    });
    server.on('connect', (req, socket) => {
      record(`${prefix}-connect`, req.url ?? '');
      socket.on('error', () => undefined);
      socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.unref();
      resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
    });
  });
}

let proxy: Promise<{ server: Server; url: string }> | null = null;
let browserProxy: Promise<{ server: Server; url: string }> | null = null;
/** The recording proxy of the app (Electron's Chromium, non-Node children): refuses (403) and records. */
export function ensureProxy(): Promise<{ server: Server; url: string }> {
  proxy ??= startProxy('proxy');
  return proxy;
}
/** A second recording proxy for Chrome/Edge the app spawns (the Rozgar browser): kinds `browser-proxy-*`. */
export function ensureBrowserProxy(): Promise<{ server: Server; url: string }> {
  browserProxy ??= startProxy('browser-proxy');
  return browserProxy;
}

/**
 * Switches for a Chrome/Edge that a spec launches itself (B2-R13: apply.spec's harness,
 * apply-guard.spec): its traffic goes to the browser recording proxy (refused, reported) and no
 * host name resolves. Playwright's own routes still serve the mocked ATS pages.
 */
export async function guardedBrowserArgs(): Promise<string[]> {
  const { url } = await ensureBrowserProxy();
  return [`--proxy-server=${url}`, '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1'];
}

/** Every recorded line (attempts and info). */
export function readNetLog(): NetAttempt[] {
  if (!existsSync(NET_GUARD_LOG)) return [];
  return readFileSync(NET_GUARD_LOG, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as NetAttempt];
      } catch {
        return [];
      }
    });
}

let cursor = 0;
/** Attempts read by `dropBrowserAttempts` that still need judging by the next check. */
let pending: NetAttempt[] = [];
/** Attempts recorded since the last call (consumed). */
function takeNew(): NetAttempt[] {
  const all = readNetLog();
  const fresh = [...pending, ...all.slice(cursor)];
  pending = [];
  cursor = all.length;
  return fresh.filter((a) => !INFO_KINDS.has(a.kind));
}
/** B3-04: consumes the (reported-only) Rozgar browser attempts recorded so far; every other line stays pending. */
function dropBrowserAttempts(): number {
  const all = readNetLog();
  const fresh = all.slice(cursor);
  cursor = all.length;
  const keep = fresh.filter((a) => !isBrowserAttempt(a));
  pending.push(...keep);
  return fresh.length - keep.length;
}
/** True while a test body runs (between the per-test fixture's set-up and teardown). */
let inTest = false;

type LaunchOptions = NonNullable<Parameters<typeof _electron.launch>[0]>;

/**
 * The preload goes in with Electron's `-r` (Playwright's `_electron.launch` deletes `NODE_OPTIONS`),
 * first, from a copy in the log directory (no spaces in the path). Preloads run in order, so a spec's
 * own later `-r` (Tester A's guard) wraps this one and sees attempts first; whatever it misses still
 * reaches this one.
 */
let preloadCopy: string | null = null;
function preloadPath(): string {
  if (preloadCopy === null) {
    preloadCopy = join(logDir, 'net-guard-preload.cjs');
    copyFileSync(NET_GUARD_PRELOAD, preloadCopy);
  }
  return preloadCopy;
}

export const STARTUP_WATCHDOG_PRELOAD = join(import.meta.dirname, 'net-guard', 'startup-watchdog.cjs');
let watchdogCopy: string | null = null;
function watchdogPath(): string {
  if (watchdogCopy === null) {
    watchdogCopy = join(logDir, 'startup-watchdog.cjs');
    copyFileSync(STARTUP_WATCHDOG_PRELOAD, watchdogCopy);
  }
  return watchdogCopy;
}
let diagSeq = 0;

/** The launch options with the guard applied (exported for the self-test). */
export async function guardedLaunchOptions(options: LaunchOptions): Promise<LaunchOptions> {
  const { url } = await ensureProxy();
  const browser = await ensureBrowserProxy();
  const env: Record<string, string> = { ...((options.env ?? process.env) as Record<string, string>) };
  env['ROZGAR_E2E_NET_LOG'] = NET_GUARD_LOG;
  env['ROZGAR_E2E_NET_PROXY'] = url;
  env['ROZGAR_E2E_NET_PRELOAD'] = NET_GUARD_PRELOAD;
  env['ROZGAR_E2E_NET_BROWSER_PROXY'] = browser.url;
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) env[k] = url;
  env['NO_PROXY'] = env['no_proxy'] = 'localhost,127.0.0.1,::1';
  env['ROZGAR_E2E_DIAG_DIR'] ??= join(logDir, `diag-${process.pid}-${++diagSeq}`);
  // GitHub's macOS runners have FileVault off, so the one-time FileVault notice (B4-05) would appear in
  // every spec. Answer "on" unless a spec sets this itself ('' = run the real probe).
  env['ROZGAR_E2E_FDESETUP'] ??= 'FileVault is On.';
  return {
    ...options,
    env,
    args: ['-r', preloadPath(), '-r', watchdogPath(), ...(options.args ?? []), `--proxy-server=${url}`, '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1'],
  };
}

/** `firstWindow()` gives up after this (Playwright's own default is 30 s). Env `ROZGAR_E2E_STARTUP_WATCHDOG_MS`. */
export const STARTUP_WATCHDOG_MS = Number(process.env['ROZGAR_E2E_STARTUP_WATCHDOG_MS'] ?? 25_000);
/** `close()` gives up after this (a hung main used to block `afterAll` for 60 s). */
export const CLOSE_WATCHDOG_MS = Number(process.env['ROZGAR_E2E_CLOSE_WATCHDOG_MS'] ?? 20_000);

export class StartupHangError extends Error {
  constructor(
    message: string,
    readonly diagnostics: string,
    readonly lastPhase: string | null,
  ) {
    super(message);
    this.name = 'StartupHangError';
  }
}

const run = (file: string, args: readonly string[], timeoutMs: number): Promise<string> =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve(`${stdout}${stderr}${err ? `\n[${file}: ${err.message}]` : ''}`),
    );
  });

/** pid and every descendant, from `ps` (macOS / Linux). */
async function processTree(root: number): Promise<{ pids: number[]; table: string }> {
  if (process.platform === 'win32') return { pids: [root], table: '' };
  const table = await run('ps', ['-ax', '-o', 'pid=,ppid=,stat=,pcpu=,etime=,command='], 5_000);
  const rows = table
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter((r) => r.length >= 2)
    .map((r) => ({ pid: Number(r[0]), ppid: Number(r[1]) }));
  const pids = [root];
  for (let i = 0; i < pids.length; i++) for (const r of rows) if (r.ppid === pids[i] && !pids.includes(r.pid)) pids.push(r.pid);
  const lines = table.split('\n').filter((l) => pids.includes(Number(l.trim().split(/\s+/)[0])));
  return { pids, table: lines.join('\n') };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** B3-04: how long `close()` waits for the app's Rozgar browser to exit before killing it. Env `ROZGAR_E2E_BROWSER_EXIT_MS`. */
export const BROWSER_EXIT_MS = Number(process.env['ROZGAR_E2E_BROWSER_EXIT_MS'] ?? 10_000);
const BROWSER_FILE = /(google chrome|chromium|microsoft edge|msedge|chrome(\.exe)?)/i;

/** Pids of the Rozgar browsers the preload recorded from net-log line `from` on. */
function browserPidsSince(from: number): number[] {
  return [
    ...new Set(
      readNetLog()
        .slice(from)
        .flatMap((a) => (a.kind === 'browser-launch' ? [/^pid:(\d+)$/.exec(a.target)?.[1]] : []))
        .filter((x): x is string => x !== undefined)
        .map(Number),
    ),
  ];
}

/** Whether `pid` is still a running browser (checked by command line on macOS/Linux, so a reused pid does not count). */
async function browserAlive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (process.platform === 'win32') return true;
  const cmd = await run('ps', ['-o', 'stat=,command=', '-p', String(pid)], 5_000);
  const line = cmd.split('\n').find((l) => l.trim() !== '' && !l.startsWith('[')) ?? '';
  // A zombie has exited; it only waits for its parent to reap it.
  return BROWSER_FILE.test(line) && !/^\s*Z/.test(line);
}

/**
 * B3-04: waits up to `ms` for each pid to exit; one still running then is killed with its process
 * tree, with a diagnostic line on stderr. Returns the pids that had to be killed.
 */
async function reapBrowsers(pids: readonly number[], ms: number, what: string): Promise<number[]> {
  const deadline = Date.now() + ms;
  let alive: number[];
  for (;;) {
    alive = [];
    for (const pid of pids) if (await browserAlive(pid)) alive.push(pid);
    if (alive.length === 0 || Date.now() >= deadline) break;
    await sleep(200);
  }
  for (const pid of alive) {
    const tree = await processTree(pid);
    process.stderr.write(`[e2e net guard] B3-04: Rozgar browser pid ${pid} still running ${ms} ms after ${what}; killing ${tree.pids.length} process(es)\n`);
    for (const p of tree.pids.reverse()) {
      try {
        process.kill(p, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
  }
  // SIGKILL is asynchronous: return only once the killed browsers are really gone (bounded).
  const killDeadline = Date.now() + 5_000;
  for (;;) {
    const still: number[] = [];
    for (const pid of alive) if (await browserAlive(pid)) still.push(pid);
    if (still.length === 0) break;
    if (Date.now() >= killDeadline) {
      process.stderr.write(`[e2e net guard] B3-04: Rozgar browser pid(s) ${still.join(', ')} survived SIGKILL for 5 s\n`);
      break;
    }
    await sleep(100);
  }
  return alive;
}

function readPhases(dir: string): { phase: string; ms: number }[] {
  try {
    return readFileSync(join(dir, 'phases.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { phase: string; ms: number });
  } catch {
    return [];
  }
}

/**
 * Collects what a hung app shows (see the header), then kills its process tree. Returns the
 * diagnostics directory and the last start-up phase main reached.
 */
async function diagnoseAndKill(app: ElectronApplication, ctx: { diagDir: string; userData: string | null; output: string[]; what: string }) {
  const child = app.process();
  const pid = child.pid ?? -1;
  const out = join(process.cwd(), 'test-results', `startup-hang-${new Date().toISOString().replace(/[:.]/g, '-')}-${pid}`);
  mkdirSync(out, { recursive: true });
  const notes: string[] = [`${ctx.what}`, `pid ${pid}`, `diag dir ${ctx.diagDir}`];
  if (pid > 0) {
    const tree = await processTree(pid);
    writeFileSync(join(out, 'ps.txt'), tree.table);
    // Node diagnostic report (JS + native stack, libuv handles), written by main itself.
    try {
      process.kill(pid, 'SIGUSR2');
    } catch (e) {
      notes.push(`SIGUSR2 failed: ${String(e)}`);
    }
    if (process.platform === 'darwin') writeFileSync(join(out, 'sample-main.txt'), await run('sample', [String(pid), '3', '-mayDie'], 20_000));
    await sleep(1_500);
    for (const p of tree.pids.reverse()) {
      try {
        process.kill(p, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
  }
  try {
    for (const f of readdirSync(ctx.diagDir)) copyFileSync(join(ctx.diagDir, f), join(out, f));
  } catch {
    notes.push('no diag dir (watchdog preload did not run)');
  }
  writeFileSync(join(out, 'output.txt'), ctx.output.join(''));
  if (ctx.userData) {
    try {
      copyFileSync(join(ctx.userData, 'logs', 'rozgar.log'), join(out, 'rozgar.log'));
    } catch {
      notes.push('no rozgar.log yet');
    }
  }
  const phases = readPhases(ctx.diagDir);
  const last = phases.at(-1) ?? null;
  notes.push(`phases: ${phases.map((p) => `${p.phase}@${p.ms}ms`).join(' → ') || '(none)'}`);
  writeFileSync(join(out, 'README.txt'), `${notes.join('\n')}\n`);
  // Shows up in the run output even when the spec swallows the error.
  process.stderr.write(`[e2e startup watchdog] ${ctx.what}; diagnostics in ${out}; last phase: ${last?.phase ?? 'none'}\n`);
  return { out, lastPhase: last?.phase ?? null };
}

/** Wraps `firstWindow` and `close` of a launched app with the B2-FA04 watchdog. */
function withWatchdog(app: ElectronApplication, options: LaunchOptions, netLogFrom: number): ElectronApplication {
  const env = (options.env ?? {}) as Record<string, string>;
  const diagDir = env['ROZGAR_E2E_DIAG_DIR']!;
  const userData = (options.args ?? []).find((a) => a.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length) ?? null;
  const output: string[] = [];
  const keep = (chunk: Buffer) => {
    output.push(chunk.toString('utf8'));
    if (output.length > 2_000) output.splice(0, output.length - 2_000);
  };
  app.process().stdout?.on('data', keep);
  app.process().stderr?.on('data', keep);
  const startupMs = Number(env['ROZGAR_E2E_STARTUP_WATCHDOG_MS'] ?? STARTUP_WATCHDOG_MS);
  const closeMs = Number(env['ROZGAR_E2E_CLOSE_WATCHDOG_MS'] ?? CLOSE_WATCHDOG_MS);
  const browserExitMs = Number(env['ROZGAR_E2E_BROWSER_EXIT_MS'] ?? BROWSER_EXIT_MS);
  let hung: Promise<{ out: string; lastPhase: string | null }> | null = null;
  const trip = (what: string) => (hung ??= diagnoseAndKill(app, { diagDir, userData, output, what }));
  /**
   * `slowExit`: if main's JS already ran `process.on('exit')` (phase `exit`), the app quit; only
   * Chromium's native teardown is slow (seen at load average 80+, B2-FA04). Then the tree is killed
   * with the diagnostics kept, and close() resolves instead of failing the test.
   */
  const race = async <T>(p: Promise<T>, ms: number, what: string, slowExit?: () => T): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((r) => (timer = setTimeout(() => r('timeout'), ms)));
    try {
      const r = await Promise.race([p, timeout]);
      if (r !== 'timeout') return r;
    } finally {
      clearTimeout(timer);
    }
    p.catch(() => undefined);
    const exited = slowExit && readPhases(diagDir).some((x) => x.phase === 'exit');
    const d = await trip(exited ? `${what}, but main had already exited (slow native teardown)` : what);
    if (exited) return slowExit();
    throw new StartupHangError(`B2-FA04 watchdog: ${what} (last start-up phase: ${d.lastPhase ?? 'none'}). Diagnostics: ${d.out}`, d.out, d.lastPhase);
  };
  const firstWindow = app.firstWindow.bind(app);
  const close = app.close.bind(app);
  Object.assign(app, {
    firstWindow: (opts?: Parameters<ElectronApplication['firstWindow']>[0]) =>
      race(firstWindow({ timeout: startupMs + 5_000, ...opts }), startupMs, `no window ${startupMs} ms after launch`),
    close: () => (closing ??= (async () => {
      try {
        if (!hung) await race(close(), closeMs, `close() did not finish in ${closeMs} ms`, () => undefined);
      } finally {
        // B3-04: the app is gone; its Rozgar browser must be too before the next test or spec.
        await reapBrowsers(browserPidsSince(netLogFrom), browserExitMs, 'the app closed');
        live.delete(app);
        if (!inTest) {
          const n = dropBrowserAttempts();
          if (n > 0) process.stderr.write(`[e2e net guard] ${n} refused Rozgar browser attempt(s) before the app closed outside a test; dropped, not reported on the next test\n`);
        }
      }
    })()),
  });
  let closing: Promise<void> | null = null;
  live.add(app);
  return app;
}

/** Apps launched through {@link electron} and not closed yet (B3-04). */
const live = new Set<ElectronApplication>();

/** B3-04: closes every app still open (a spec that forgot, or a failed `afterAll`), with a line on stderr. */
async function closeLeftovers(why: string): Promise<void> {
  for (const app of [...live]) {
    // M4-4: an app that quit by itself may already be disposed by Playwright, whose `process()` then
    // throws ("reading '_object'"); that app is gone, so it is only reaped like one that exited.
    let p: ReturnType<ElectronApplication['process']> | null;
    try {
      p = app.process();
    } catch {
      p = null;
    }
    // An app that quit by itself (wipe → relaunch) is only reaped (its browsers), silently.
    if (p && p.exitCode === null && p.signalCode === null) process.stderr.write(`[e2e net guard] B3-04: an app (pid ${p.pid ?? '?'}) was still open ${why}; closing it\n`);
    await app.close().catch((e: unknown) => process.stderr.write(`[e2e net guard] closing it failed: ${String(e)}\n`));
  }
}

/** Drop-in for `_electron` from `@playwright/test`: every launch is guarded (and watched, B2-FA04). */
export const electron = {
  async launch(options: LaunchOptions): Promise<ElectronApplication> {
    await closeLeftovers('when the next app launched');
    const guarded = await guardedLaunchOptions(options);
    mkdirSync((guarded.env as Record<string, string>)['ROZGAR_E2E_DIAG_DIR']!, { recursive: true });
    const from = readNetLog().length;
    return withWatchdog(await _electron.launch(guarded), guarded, from);
  },
};

export interface NetGuard {
  /** Consumes and returns the attempts recorded so far (for tests that provoke them on purpose). */
  take(): NetAttempt[];
}

/**
 * Attempts by a Chrome/Edge the app spawned (the Rozgar browser) arrive at the browser proxy, which
 * refuses them: nothing leaves. They are reported (attachment + annotation), not failed, because
 * Chrome itself makes them (component updater, autofill server, gstatic, preconnects to a host a
 * route then serves locally) and the spec cannot turn them off. Everything else fails the test.
 */
const isBrowserAttempt = (a: NetAttempt) => a.kind.startsWith('browser-proxy-');
/**
 * TEST-NET-1 (192.0.2.0/24, RFC 5737) is reserved for guard self-tests (e.g. Tester A's
 * `guardSelfTest`): never routed, so an attempt there can reach nothing. Recorded and reported, not failed.
 */
const isSelfTestProbe = (a: NetAttempt) => /^192\.0\.2\.\d+(:\d+)?$/.test(a.target);
const reportedOnly = (a: NetAttempt) => isBrowserAttempt(a) || isSelfTestProbe(a);

const describeAttempts = (a: readonly NetAttempt[]) => a.map((x) => `  ${x.process}#${x.pid} ${x.kind} ${x.target}`).join('\n');

export const test = base.extend<{ netGuard: NetGuard }, { netGuardWorker: void }>({
  netGuardWorker: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      await use();
      await closeLeftovers('at the end of the worker');
      const left = takeNew().filter((a) => !reportedOnly(a));
      if (left.length > 0) throw new Error(`B2-08 e2e net guard: non-loopback connection attempts after the last test:\n${describeAttempts(left)}`);
    },
    { scope: 'worker', auto: true },
  ],
  netGuard: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use, testInfo) => {
      inTest = true;
      try {
        await use({ take: takeNew });
      } finally {
        inTest = false;
      }
      const all = takeNew();
      const browserOnly = all.filter(isBrowserAttempt);
      if (browserOnly.length > 0) {
        testInfo.annotations.push({ type: 'net-guard: Rozgar browser attempts (refused)', description: [...new Set(browserOnly.map((a) => a.target))].join(', ') });
        await testInfo.attach('net-guard-browser-attempts.json', { body: JSON.stringify(browserOnly, null, 2), contentType: 'application/json' });
      }
      const fresh = all.filter((a) => !reportedOnly(a));
      if (fresh.length > 0) {
        await testInfo.attach('net-guard-attempts.json', { body: JSON.stringify(fresh, null, 2), contentType: 'application/json' });
        throw new Error(`B2-08 e2e net guard: the app tried to reach a non-loopback host:\n${describeAttempts(fresh)}`);
      }
    },
    { auto: true },
  ],
});
