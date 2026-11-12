/**
 * M1 retest B: bypass attempts against the packaged-switch refusal (TesterB note 3). Opt-in like
 * packaged.spec.ts: set ROZGAR_PACKAGED_EXE to a packaged, fused build. B1-RB06 is fixed (allowlist).
 * Removes the "rozgar Safe Storage" keychain item afterwards if the run created it.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const exe = process.env['ROZGAR_PACKAGED_EXE'] ?? '';
const KEYCHAIN = ['-s', 'rozgar Safe Storage', '-a', 'rozgar Key'];
const keychainItemExists = () => process.platform === 'darwin' && spawnSync('security', ['find-generic-password', ...KEYCHAIN]).status === 0;

async function launch(dir: string, args: string[]): Promise<{ code: number | null | 'running'; out: string }> {
  const proc = spawn(exe, [`--user-data-dir=${dir}`, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  proc.stdout.on('data', (d: Buffer) => (out += d.toString()));
  proc.stderr.on('data', (d: Buffer) => (out += d.toString()));
  const exited = new Promise<number | null>((resolve) => proc.on('exit', (c) => resolve(c)));
  const code = await Promise.race([exited, new Promise<'running'>((r) => setTimeout(() => r('running'), 6000))]);
  if (proc.exitCode === null) proc.kill('SIGTERM');
  await Promise.race([exited, new Promise((r) => setTimeout(r, 4000))]);
  if (proc.exitCode === null) proc.kill('SIGKILL');
  return { code, out };
}

test.describe.serial('packaged switch refusal: bypass attempts', () => {
  test.skip(!exe, 'set ROZGAR_PACKAGED_EXE to run');
  let existed = false;
  const dirs: string[] = [];
  const newDir = () => {
    const d = mkdtempSync(join(tmpdir(), 'rozgar-rb-sw-'));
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

  for (const sw of ['--no-sandbox=1', '-no-sandbox', '--no-sandbox=0', '-remote-debugging-port=9333', '--remote-debugging-pipe', '--js-flags', '--host-resolver-rules=']) {
    test(`refuses ${sw}`, async () => {
      const dir = newDir();
      const r = await launch(dir, [sw]);
      expect(r.code).toBe(1);
      expect(r.out).toContain('refusing to start');
      expect(existsSync(join(dir, 'data', 'rozgar.db'))).toBe(false);
    });
  }

  // B1-RB06 allowlist: spellings Chromium on macOS would ignore are refused as well now.
  for (const sw of ['--NO-SANDBOX', '--no_sandbox', '--in-process-gpu', '--single-process', '--disable-site-isolation-trials', '--log-net-log=/tmp/rozgar-net.json', '--enable-logging', '--', '-e']) {
    test(`refuses ${sw} (not on the allowlist)`, async () => {
      const dir = newDir();
      const r = await launch(dir, [sw]);
      expect(r.code).toBe(1);
      expect(r.out).toContain('refusing to start');
      expect(existsSync(join(dir, 'data', 'rozgar.db'))).toBe(false);
    });
  }

  test('B1-RB06 --gpu-launcher (runs an arbitrary command as the GPU helper) is refused', async () => {
    const dir = newDir();
    const marker = join(dir, 'gpu-launcher-ran');
    const script = join(dir, 'launcher.sh');
    writeFileSync(script, `#!/bin/sh\necho ran > "${marker}"\nexec "$@"\n`);
    chmodSync(script, 0o700);
    const r = await launch(join(dir, 'ud'), [`--gpu-launcher=${script}`]);
    expect(existsSync(marker) ? readFileSync(marker, 'utf8') : '').toBe('');
    expect(r.code).toBe(1);
  });

  test('B1-RB06 --disable-gpu-sandbox is refused', async () => {
    const r = await launch(newDir(), ['--disable-gpu-sandbox']);
    expect(r.code).toBe(1);
  });
});
