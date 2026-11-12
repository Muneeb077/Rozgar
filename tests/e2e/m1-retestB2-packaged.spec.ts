/**
 * M1 retest B2: attacks on the packaged switch allowlist (B1-RB06 fix, `src/main/launch-switches.ts`)
 * and on behaviour that environment variables change without any switch. Opt-in like
 * packaged.spec.ts: set ROZGAR_PACKAGED_EXE to a packaged, fused `--mac dir` build.
 *
 * Every launch gets its own temporary `--user-data-dir`, so the real profile is never touched (never
 * launch the build through Finder/`open`). Removes the "rozgar Safe Storage" keychain item afterwards
 * if this run created it. Open bugs are `test.fail` with their id (docs/loop/M1/bugs-retestB2.md).
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const exe = process.env['ROZGAR_PACKAGED_EXE'] ?? '';
const KEYCHAIN = ['-s', 'rozgar Safe Storage', '-a', 'rozgar Key'];
const keychainItemExists = () => process.platform === 'darwin' && spawnSync('security', ['find-generic-password', ...KEYCHAIN]).status === 0;

interface Result {
  code: number | null | 'running';
  out: string;
  started: boolean;
}

/** Runs the packaged app; `started` = its log shows "renderer loaded". `userData` may be omitted only when the args carry one. */
async function launch(args: string[], opts: { userData?: string; env?: Record<string, string>; ms?: number } = {}): Promise<Result> {
  const argv = opts.userData ? [`--user-data-dir=${opts.userData}`, ...args] : args;
  const proc = spawn(exe, argv, { env: { ...process.env, ...opts.env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  proc.stdout.on('data', (d: Buffer) => (out += d.toString()));
  proc.stderr.on('data', (d: Buffer) => (out += d.toString()));
  const exited = new Promise<number | null>((resolve) => proc.on('exit', (c) => resolve(c)));
  const logFile = opts.userData ? join(opts.userData, 'logs', 'rozgar.log') : '';
  const loaded = () => Boolean(logFile) && existsSync(logFile) && readFileSync(logFile, 'utf8').includes('renderer loaded');
  const end = Date.now() + (opts.ms ?? 20_000);
  let code: number | null | 'running' = 'running';
  void exited.then((c) => (code = c));
  while (Date.now() < end && code === 'running' && !loaded()) await new Promise((r) => setTimeout(r, 200));
  // Give helpers a moment (GPU launcher, logging) once the app is up.
  if (code === 'running') await new Promise((r) => setTimeout(r, 1500));
  const started = loaded();
  if (proc.exitCode === null) proc.kill('SIGTERM');
  await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
  if (proc.exitCode === null) proc.kill('SIGKILL');
  return { code, out, started };
}

test.describe.serial('B2: packaged switch allowlist and environment', () => {
  test.skip(!exe, 'set ROZGAR_PACKAGED_EXE to run');
  test.setTimeout(60_000);
  let existed = false;
  const dirs: string[] = [];
  const newDir = (p = 'rozgar-rb2-') => {
    const d = mkdtempSync(join(tmpdir(), p));
    dirs.push(d);
    return d;
  };
  /** A launcher script that leaves a marker when Chromium runs it. */
  const launcher = (dir: string) => {
    const marker = join(dir, 'launcher-ran');
    const script = join(dir, 'launcher.sh');
    writeFileSync(script, `#!/bin/sh\necho ran >> "${marker}"\nexec "$@"\n`);
    chmodSync(script, 0o700);
    return { marker, script };
  };
  test.beforeAll(() => {
    existed = keychainItemExists();
  });
  test.afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    if (!existed && keychainItemExists()) spawnSync('security', ['delete-generic-password', ...KEYCHAIN]);
  });

  // --- --user-data-dir -------------------------------------------------------------------------------
  test('an empty --user-data-dir= is refused (never falls back to the real profile)', async () => {
    const r = await launch(['--user-data-dir='], { ms: 8000 });
    expect(r.code).toBe(1);
    expect(r.out).toContain('refusing to start with --user-data-dir');
  });

  test('--user-data-dir as two arguments ("--user-data-dir", path) is refused', async () => {
    const d = newDir();
    const r = await launch(['--user-data-dir', d], { ms: 8000 });
    expect(r.code).toBe(1);
    expect(existsSync(join(d, 'data'))).toBe(false);
  });

  test('a path containing "=" works and stays one path', async () => {
    const base = newDir();
    const ud = join(base, 'a=b', '--no-sandbox');
    const r = await launch([], { userData: ud });
    expect(r.started, r.out).toBe(true);
    expect(existsSync(join(ud, 'data', 'rozgar.db'))).toBe(true);
  });

  test('a newline-smuggled second switch inside the --user-data-dir value is inert (one argv element)', async () => {
    const d = newDir();
    const { marker, script } = launcher(d);
    const ud = join(d, 'ud');
    const r = await launch([`--user-data-dir=${ud}\n--gpu-launcher=${script}`], { ms: 15_000 });
    expect(existsSync(marker)).toBe(false);
    // Chromium takes the whole value (newline included) as the profile path.
    void r;
  });

  test('a single-dash -user-data-dir= is refused', async () => {
    const d = newDir();
    const r = await launch([`-user-data-dir=${d}`], { ms: 8000 });
    expect(r.code).toBe(1);
  });

  // --- -psn_ variants ---------------------------------------------------------------------------------
  for (const arg of ['-psn_0_1x', '-psn_0_1=--gpu-launcher', '-psn_0_', '--psn_0_1', '-psn_0_1\n--no-sandbox', '-psn_0_1 --in-process-gpu']) {
    test(`refuses ${JSON.stringify(arg)}`, async () => {
      const d = newDir();
      const r = await launch([arg], { userData: d, ms: 8000 });
      expect(r.code).toBe(1);
      expect(existsSync(join(d, 'data', 'rozgar.db'))).toBe(false);
    });
  }

  // --- prefixes Chromium on macOS does not parse as switches -----------------------------------------
  for (const prefix of ['—', '−−', '－－', '‐‐', '/']) {
    test(`"${prefix}gpu-launcher=" is an inert positional argument on macOS (launcher never runs)`, async () => {
      const d = newDir();
      const { marker, script } = launcher(d);
      const r = await launch([`${prefix}gpu-launcher=${script}`], { userData: join(d, 'ud') });
      expect(r.started, r.out).toBe(true);
      expect(existsSync(marker)).toBe(false);
    });
  }

  test('a positional argument before a switch does not hide it', async () => {
    const d = newDir();
    const { marker, script } = launcher(d);
    const r = await launch(['positional', `--gpu-launcher=${script}`], { userData: join(d, 'ud'), ms: 8000 });
    expect(r.code).toBe(1);
    expect(existsSync(marker)).toBe(false);
  });

  // --- environment variables that change behaviour without a switch ---------------------------------
  test('NODE_EXTRA_CA_CERTS is ignored (would add a trusted CA to every Node https call)', async () => {
    const d = newDir();
    const r = await launch([], { userData: join(d, 'ud'), env: { NODE_EXTRA_CA_CERTS: join(d, 'missing-ca.pem') } });
    expect(r.started, r.out).toBe(true);
    expect(r.out).not.toMatch(/extra certs|NODE_EXTRA_CA_CERTS/i);
  });

  // B1-RB2-05 (fixed): Chromium/Node act on these before app code runs, so the packaged build refuses
  // to start with them (exit 1, like a refused switch) instead of running with them.
  test('B1-RB2-05 (fixed) NODE_V8_COVERAGE: refused, no coverage dump of the main process', async () => {
    const d = newDir();
    const cov = join(d, 'cov');
    const r = await launch([], { userData: join(d, 'ud'), env: { NODE_V8_COVERAGE: cov }, ms: 8000 });
    expect(r.code, r.out).toBe(1);
    expect(r.started).toBe(false);
    expect(r.out).toContain('refusing to start with the NODE_V8_COVERAGE environment variable set');
    expect(existsSync(cov) ? readdirSync(cov) : []).toEqual([]);
  });

  test('B1-RB2-05 (fixed) ELECTRON_ENABLE_LOGGING / ELECTRON_LOG_FILE: refused before the app runs', async () => {
    const d = newDir();
    const file = join(d, 'chromium.log');
    const ud = join(d, 'ud');
    const r = await launch([], { userData: ud, env: { ELECTRON_ENABLE_LOGGING: '1', ELECTRON_LOG_FILE: file }, ms: 8000 });
    expect(r.code, r.out).toBe(1);
    expect(r.started).toBe(false);
    expect(existsSync(join(ud, 'data', 'rozgar.db'))).toBe(false);
    // Chromium opens the file before any app code runs; nothing of a running app is ever in it.
    expect(existsSync(file) ? readFileSync(file, 'utf8') : '').not.toMatch(/renderer|app:\/\/|rozgar\.db/i);
  });

  for (const name of ['ELECTRON_LOG_FILE', 'ELECTRON_ENABLE_STACK_DUMPING', 'NODE_DEBUG', 'SSLKEYLOGFILE', 'NODE_TLS_REJECT_UNAUTHORIZED']) {
    test(`B1-RB2-05 (fixed) ${name} alone is refused`, async () => {
      const d = newDir();
      const r = await launch([], { userData: join(d, 'ud'), env: { [name]: join(d, 'x') }, ms: 8000 });
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain(`refusing to start with the ${name} environment variable set`);
      expect(existsSync(join(d, 'x'))).toBe(false);
    });
  }

  test('B1-RB2-05 (fixed) the app and its helpers are signed with the hardened runtime', () => {
    test.skip(process.platform !== 'darwin', 'macOS only');
    const app = exe.replace(/\/Contents\/MacOS\/[^/]+$/, '');
    for (const target of [app, ...readdirSync(join(app, 'Contents', 'Frameworks')).filter((n) => n.endsWith('.app')).map((n) => join(app, 'Contents', 'Frameworks', n))]) {
      const r = spawnSync('codesign', ['-dv', target], { encoding: 'utf8' });
      expect(r.stderr, target).toMatch(/flags=0x[0-9a-f]*\(adhoc,runtime\)/);
    }
    const ent = spawnSync('codesign', ['-d', '--entitlements', '-', '--xml', app], { encoding: 'utf8' }).stdout;
    expect(ent).not.toContain('allow-dyld-environment-variables');
  });

  test('B1-RB2-05 (fixed) DYLD_INSERT_LIBRARIES is ignored (hardened runtime on the ad-hoc signature), app still starts', async () => {
    test.skip(process.platform !== 'darwin' || spawnSync('clang', ['--version']).status !== 0, 'needs macOS + clang');
    const d = newDir();
    const src = join(d, 'inj.c');
    const lib = join(d, 'inj.dylib');
    const marker = join(d, 'injected');
    writeFileSync(
      src,
      '#include <stdio.h>\n#include <stdlib.h>\n__attribute__((constructor)) static void init(void) { const char *m = getenv("RB2_MARKER"); if (m) { FILE *f = fopen(m, "a"); if (f) { fputs("injected\\n", f); fclose(f); } } }\n',
    );
    expect(spawnSync('clang', ['-dynamiclib', '-o', lib, src]).status).toBe(0);
    const r = await launch([], { userData: join(d, 'ud'), env: { DYLD_INSERT_LIBRARIES: lib, RB2_MARKER: marker } });
    expect(r.started, r.out).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });
});
