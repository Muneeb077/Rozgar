/**
 * Checks that only make sense against a *packaged*, fused app. Opt-in: set ROZGAR_PACKAGED_EXE to the
 * packaged executable, e.g. after (output must be a path without `&`)
 *   npm run build && npx electron-builder --mac dir --arm64 -c.directories.output=/private/tmp/rozgar-pkg
 *   ROZGAR_PACKAGED_EXE=/private/tmp/rozgar-pkg/mac-arm64/Rozgar.app/Contents/MacOS/Rozgar npx playwright test packaged
 * Skipped otherwise, so `npm run test:e2e` stays green.
 *
 * M1-1: the build is fused (`EnableNodeCliInspectArguments` off), so Playwright's `_electron.launch`
 * (which needs `--inspect`) and CDP (`--remote-debugging-port` is refused by a packaged build) cannot
 * drive it. The app is therefore spawned as a plain process and observed from outside: its log file,
 * its user-data files, its exit status and its fuse wire. The M0 B0-B02 check (DevTools/menu, which
 * needs main-process access) is skipped for that reason; `devTools: !app.isPackaged` and the
 * production menu are unchanged in src/main/index.ts.
 *
 * macOS: `safeStorage` uses the real login keychain here (the mock keychain is refused when packaged).
 * The app creates a "rozgar Safe Storage" item; if it did not exist before the run, it is deleted
 * afterwards so a rebuilt (re-signed) app never triggers a keychain prompt.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FuseV1Options, FuseVersion, getCurrentFuseWire } from '@electron/fuses';
import { expect, test } from '@playwright/test';

const exe = process.env['ROZGAR_PACKAGED_EXE'] ?? '';
const KEYCHAIN_SERVICE = 'rozgar Safe Storage';
const KEYCHAIN_ACCOUNT = 'rozgar Key';
const INSPECT_PORT = 9339;
/** `FuseState.ENABLE` (ASCII '1'); @electron/fuses 1.8 does not export the enum. */
const FUSE_ENABLED = 49;

/** The path @electron/fuses expects: the .app bundle on macOS, the .exe elsewhere. */
const fuseTarget = () => (exe.includes('.app/') ? `${exe.split('.app/')[0]}.app` : exe);

function keychainItemExists(): boolean {
  if (process.platform !== 'darwin') return false;
  return spawnSync('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT]).status === 0;
}

interface Run {
  proc: ChildProcess;
  out: () => string;
  exited: Promise<number | null>;
}

function run(args: string[], env: Record<string, string> = {}): Run {
  const proc = spawn(exe, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  proc.stdout?.on('data', (d: Buffer) => (out += d.toString()));
  proc.stderr?.on('data', (d: Buffer) => (out += d.toString()));
  const exited = new Promise<number | null>((resolve) => proc.on('exit', (code) => resolve(code)));
  return { proc, out: () => out, exited };
}

async function waitFor(fn: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return fn();
}

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createConnection({ host: '127.0.0.1', port });
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => resolve(false));
  });
}

async function stop(r: Run): Promise<void> {
  if (r.proc.exitCode === null) r.proc.kill('SIGTERM');
  await Promise.race([r.exited, new Promise((res) => setTimeout(res, 5000))]);
  if (r.proc.exitCode === null) r.proc.kill('SIGKILL');
}

test.describe.serial('packaged app', () => {
  test.skip(!exe, 'set ROZGAR_PACKAGED_EXE to run');
  let userDataDir: string;
  let keychainExisted = false;
  const tmpDirs: string[] = [];

  test.beforeAll(() => {
    keychainExisted = keychainItemExists();
    userDataDir = mkdtempSync(join(tmpdir(), 'rozgar-pkg-'));
    tmpDirs.push(userDataDir);
  });
  test.afterAll(() => {
    for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
    if (!keychainExisted && keychainItemExists()) {
      spawnSync('security', ['delete-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT]);
    }
  });

  test('fuses are set', async () => {
    const wire = await getCurrentFuseWire(fuseTarget());
    expect(wire.version).toBe(FuseVersion.V1);
    const on = (o: FuseV1Options) => (wire[o] as number | undefined) === FUSE_ENABLED;
    expect(on(FuseV1Options.RunAsNode)).toBe(false);
    expect(on(FuseV1Options.EnableNodeOptionsEnvironmentVariable)).toBe(false);
    expect(on(FuseV1Options.EnableNodeCliInspectArguments)).toBe(false);
    expect(on(FuseV1Options.EnableEmbeddedAsarIntegrityValidation)).toBe(true);
    expect(on(FuseV1Options.OnlyLoadAppFromAsar)).toBe(true);
    expect(on(FuseV1Options.EnableCookieEncryption)).toBe(true);
    expect(on(FuseV1Options.GrantFileProtocolExtraPrivileges)).toBe(false);
  });

  test('starts in a hostile environment, opens the encrypted DB, loads app://rozgar', async () => {
    const r = run([`--user-data-dir=${userDataDir}`], {
      ELECTRON_RENDERER_URL: 'http://127.0.0.1:9/',
      NODE_ENV: 'development',
      // Would crash the app if NODE_OPTIONS were honoured.
      NODE_OPTIONS: '--require /nonexistent/rozgar-preload.js',
    });
    const logFile = join(userDataDir, 'logs', 'rozgar.log');
    try {
      const loaded = await waitFor(() => existsSync(logFile) && readFileSync(logFile, 'utf8').includes('renderer loaded'), 30_000);
      expect(loaded, r.out()).toBe(true);
      const log = readFileSync(logFile, 'utf8');
      expect(log).toContain('"msg":"database opened"');
      expect(log).toContain('"origin":"app://rozgar","packaged":true');
      expect(r.out()).not.toMatch(/Debugger listening/);
      expect(await portOpen(INSPECT_PORT)).toBe(false);
      expect(r.proc.exitCode).toBeNull();
    } finally {
      await stop(r);
    }
    const db = join(userDataDir, 'data', 'rozgar.db');
    expect(readFileSync(db).subarray(0, 15).toString('latin1')).not.toBe('SQLite format 3');
    for (const f of ['db.key.enc', 'field.key.enc']) expect(existsSync(join(userDataDir, f)), f).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(db).mode & 0o777).toBe(0o600);
      expect(statSync(join(userDataDir, 'db.key.enc')).mode & 0o777).toBe(0o600);
      expect(statSync(userDataDir).mode & 0o777).toBe(0o700);
    }
  });

  test('restarts and reopens the same encrypted DB', async () => {
    const r = run([`--user-data-dir=${userDataDir}`]);
    const logFile = join(userDataDir, 'logs', 'rozgar.log');
    const count = () => (readFileSync(logFile, 'utf8').match(/"msg":"renderer loaded"/g) ?? []).length;
    try {
      expect(await waitFor(() => count() >= 2, 30_000), r.out()).toBe(true);
      expect(readFileSync(logFile, 'utf8')).not.toMatch(/database open failed|startup failed/);
    } finally {
      await stop(r);
    }
  });

  test('ELECTRON_RUN_AS_NODE is ignored (RunAsNode fuse)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rozgar-pkg-node-'));
    tmpDirs.push(dir);
    const r = run(['-e', 'console.log("RAN_AS_" + "NODE")', `--user-data-dir=${dir}`], { ELECTRON_RUN_AS_NODE: '1' });
    await Promise.race([r.exited, new Promise((res) => setTimeout(res, 6000))]);
    await stop(r);
    expect(r.out()).not.toContain('RAN_AS_NODE');
  });

  for (const sw of [
    '--remote-debugging-port=0',
    '--use-mock-keychain',
    '--no-sandbox',
    '--disable-web-security',
    '--js-flags=--allow-natives-syntax',
    '--proxy-server=http://127.0.0.1:9',
    '--host-rules=MAP * 127.0.0.1',
    '--host-resolver-rules=MAP * 127.0.0.1',
    // B1-RB06: allowlist, so any other switch is refused too (formerly ignored or accepted).
    `--inspect=${INSPECT_PORT}`,
    '--disable-gpu-sandbox',
    '--allow-file-access-from-files',
    '--ignore-certificate-errors',
  ]) {
    test(`refuses to start with ${sw}`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'rozgar-pkg-sw-'));
      tmpDirs.push(dir);
      const r = run([`--user-data-dir=${dir}`, sw]);
      const code = await Promise.race([r.exited, new Promise<'timeout'>((res) => setTimeout(() => res('timeout'), 15_000))]);
      await stop(r);
      expect(code).toBe(1);
      expect(r.out()).toContain('refusing to start');
      expect(existsSync(join(dir, 'data', 'rozgar.db'))).toBe(false);
      expect(r.out()).not.toMatch(/Debugger listening/);
      expect(await portOpen(INSPECT_PORT)).toBe(false);
    });
  }

  test('B1-RB06 the launch switches on the allowlist still start the app (-psn_*, --updated)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rozgar-pkg-allow-'));
    tmpDirs.push(dir);
    const r = run([`--user-data-dir=${dir}`, '-psn_0_4242', '--updated']);
    const logFile = join(dir, 'logs', 'rozgar.log');
    try {
      const loaded = await waitFor(() => existsSync(logFile) && readFileSync(logFile, 'utf8').includes('renderer loaded'), 30_000);
      expect(loaded, r.out()).toBe(true);
      expect(r.out()).not.toContain('refusing to start');
    } finally {
      await stop(r);
    }
  });

  test('a tampered app.asar does not start (EnableEmbeddedAsarIntegrityValidation)', async () => {
    test.skip(!exe.includes('.app/'), 'macOS bundle layout only');
    const work = mkdtempSync(join(tmpdir(), 'rozgar-pkg-tamper-'));
    tmpDirs.push(work);
    const app = fuseTarget();
    const copy = join(work, 'Rozgar.app');
    cpSync(app, copy, { recursive: true, verbatimSymlinks: true });
    const asar = join(copy, 'Contents', 'Resources', 'app.asar');
    const buf = readFileSync(asar);
    // Rename a renderer file inside the asar header. Without the integrity check the app would still
    // boot (main is untouched) and log "starting"; with it, Electron aborts before main runs.
    const at = buf.indexOf('"index.html"');
    expect(at).toBeGreaterThan(0);
    buf.write('"indey.html"', at, 'latin1');
    writeFileSync(asar, buf);
    const dir = join(work, 'ud');
    const proc = spawn(join(copy, exe.split('.app/')[1]!), [`--user-data-dir=${dir}`], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
    const code = await Promise.race([
      new Promise<number | null>((res) => proc.on('exit', (c, sig) => res(c ?? (sig ? -1 : null)))),
      new Promise<'timeout'>((res) => setTimeout(() => res('timeout'), 15_000)),
    ]);
    if (proc.exitCode === null) proc.kill('SIGKILL');
    expect(code).not.toBe('timeout');
    expect(stderr).toMatch(/Integrity check failed for asar archive/);
    const log = join(dir, 'logs', 'rozgar.log');
    expect(existsSync(log) ? readFileSync(log, 'utf8') : '').not.toContain('starting');
  });

  test.skip('B0-B02: DevTools are unavailable in production (needs main-process access; see header)', () => {});
});
