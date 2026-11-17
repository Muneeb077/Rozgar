/**
 * M2-0b (B1-RC05): environment variables that change how the packaged main process loads code.
 * Opt-in like packaged.spec.ts: set ROZGAR_PACKAGED_EXE to a packaged, fused `--mac dir` build.
 *
 * Every launch gets its own temporary `--user-data-dir` (never Finder/`open`). Removes the
 * "rozgar Safe Storage" keychain item afterwards if this run created it.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './net-guard';
import { REVIEWED_HARMLESS_PACKAGED_ENV } from '../../src/main/launch-switches';

const exe = process.env['ROZGAR_PACKAGED_EXE'] ?? '';
const KEYCHAIN = ['-s', 'rozgar Safe Storage', '-a', 'rozgar Key'];
const keychainItemExists = () => process.platform === 'darwin' && spawnSync('security', ['find-generic-password', ...KEYCHAIN]).status === 0;

interface Result {
  code: number | null | 'running';
  out: string;
  started: boolean;
}

/** Runs the packaged app with a temp profile; `started` = its log shows "renderer loaded". */
async function launch(userData: string, env: Record<string, string>, ms = 20_000): Promise<Result> {
  const proc = spawn(exe, [`--user-data-dir=${userData}`], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  proc.stdout.on('data', (d: Buffer) => (out += d.toString()));
  proc.stderr.on('data', (d: Buffer) => (out += d.toString()));
  const exited = new Promise<number | null>((resolve) => proc.on('exit', (c) => resolve(c)));
  const logFile = join(userData, 'logs', 'rozgar.log');
  const loaded = () => existsSync(logFile) && readFileSync(logFile, 'utf8').includes('renderer loaded');
  const end = Date.now() + ms;
  let code: number | null | 'running' = 'running';
  void exited.then((c) => (code = c));
  while (Date.now() < end && code === 'running' && !loaded()) await new Promise((r) => setTimeout(r, 200));
  const started = loaded();
  if (proc.exitCode === null) proc.kill('SIGTERM');
  await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
  if (proc.exitCode === null) proc.kill('SIGKILL');
  return { code, out, started };
}

const filesIn = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name) : [];

test.describe.serial('M2-0b: packaged environment (B1-RC05)', () => {
  test.skip(!exe, 'set ROZGAR_PACKAGED_EXE to run');
  test.setTimeout(120_000);
  let existed = false;
  const dirs: string[] = [];
  const newDir = () => {
    const d = mkdtempSync(join(tmpdir(), 'rozgar-m20b-'));
    dirs.push(d);
    return d;
  };
  test.beforeAll(() => {
    existed = keychainItemExists();
  });
  test.afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    if (!existed && keychainItemExists()) spawnSync('security', ['delete-generic-password', ...KEYCHAIN]);
  });

  test('B1-RC05 (fixed) NODE_COMPILE_CACHE: refused, and no code cache entry is written', async () => {
    const d = newDir();
    const cache = join(d, 'cache');
    for (let i = 0; i < 2; i++) {
      const r = await launch(join(d, 'ud'), { NODE_COMPILE_CACHE: cache }, 10_000);
      expect(r.code, r.out).toBe(1);
      expect(r.started).toBe(false);
      expect(r.out).toContain('refusing to start with the NODE_COMPILE_CACHE environment variable set');
      // Node creates the versioned folder while bootstrapping; entries are only flushed at a normal exit.
      expect(filesIn(cache)).toEqual([]);
    }
    expect(existsSync(join(d, 'ud', 'data', 'rozgar.db'))).toBe(false);
  });

  test('B1-RC05 (fixed) ELECTRON_LOG_ASAR_READS: refused', async () => {
    const d = newDir();
    const r = await launch(join(d, 'ud'), { ELECTRON_LOG_ASAR_READS: '1', TMPDIR: `${d}/` }, 10_000);
    expect(r.code, r.out).toBe(1);
    expect(r.started).toBe(false);
    expect(r.out).toContain('refusing to start with the ELECTRON_LOG_ASAR_READS environment variable set');
  });

  test('B1-RC05 (fixed) ELECTRON_DISABLE_SANDBOX: refused (Electron turns it into --no-sandbox)', async () => {
    const d = newDir();
    const r = await launch(join(d, 'ud'), { ELECTRON_DISABLE_SANDBOX: '1' }, 10_000);
    expect(r.code, r.out).toBe(1);
    expect(r.started).toBe(false);
    expect(r.out).toMatch(/refusing to start with (--no-sandbox|the ELECTRON_DISABLE_SANDBOX environment variable set)/);
  });

  test('B1-RC05 reviewed-harmless variables: the app starts normally with each', async () => {
    test.setTimeout(600_000);
    const d = newDir();
    const badConf = join(d, 'bad.cnf');
    writeFileSync(badConf, 'openssl_conf = x\n[x]\nthis is not ( valid\n');
    const value = (name: string) =>
      ({ OPENSSL_CONF: badConf, NODE_ICU_DATA: join(d, 'missing'), SSL_CERT_FILE: join(d, 'missing'), SSL_CERT_DIR: d, CHROME_LOG_FILE: join(d, 'chrome.log'), NODE_CHANNEL_FD: '3' })[name] ?? '1';
    const failures: string[] = [];
    for (const name of REVIEWED_HARMLESS_PACKAGED_ENV) {
      // Electron itself refuses this one with the NodeOptions fuse off (exit 9); not a startable case.
      if (name === 'NODE_REPL_EXTERNAL_MODULE') continue;
      const r = await launch(join(d, `ud-${name}`), { [name]: value(name) }, 20_000);
      if (!r.started) failures.push(`${name}: ${String(r.code)} ${r.out.slice(0, 200)}`);
    }
    expect(failures).toEqual([]);
    expect(existsSync(join(d, 'chrome.log'))).toBe(false);
  });
});
