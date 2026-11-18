/**
 * M4 Tester B — B4-B01: every packaged-only guard of the shipped binary hangs on `app.isPackaged`,
 * which Electron derives from the **executable's file name** (`electron` → unpackaged). The shipped,
 * signed, fused Mach-O, started under the name `Electron` (a hard link inside a copy of the bundle —
 * not one byte of it changed, so its code-directory hash, which is what the ad-hoc keychain ACL
 * trusts, is the same), runs the shipped main code on its *unpackaged* path:
 *
 *   - `ROZGAR_E2E_SEAMS` is imported → arbitrary JavaScript in the main process,
 *   - which runs after the core opened the encrypted DB with the key the keychain released to it,
 *     and can itself call `safeStorage.decryptString` on the wrapped keys / secrets,
 *   - the packaged switch / env refusals (`--remote-debugging-port`, `ELECTRON_ENABLE_LOGGING`, ...)
 *     are skipped as well.
 *
 * This is exactly how `scripts/release/make-test-build.mjs` turns the shipped asar into a drivable
 * build (it also re-signs; this spec does not need to). SECURITY §4.4 / §4.10 say the fuses and the
 * packaged-only refusals stop code injection into the binary the keychain trusts (B1-RB2-05); the
 * M4-4 card asks for seams that are not a backdoor in the shipped binary.
 *
 * Opt-in (packaged): ROZGAR_INSTALLED_APP=<copy of Rozgar.app installed from the .dmg in a temp dir>.
 * Started directly (never Finder / `open`) with a fresh temp `--user-data-dir`; nothing is configured,
 * so nothing may connect (sockets watched with lsof, as in m4-2-install). The seams module records only
 * booleans and lengths, never key material. The `rozgar Safe Storage` keychain item is deleted before
 * and after.
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, linkSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './net-guard';
// @ts-expect-error -- plain .mjs release script without type declarations
import { listAsar as listAsarUntyped, readAsarHeader as readAsarHeaderUntyped } from '../../scripts/release/asar.mjs';
// @ts-expect-error -- plain .mjs release script without type declarations
import * as keychainGuardModule from '../../scripts/release/keychain-guard.mjs';
const keychainGuard = keychainGuardModule as { deleteKeychainItem: () => boolean };

const listAsar = listAsarUntyped as (asar: string) => { path: string; size: number; unpacked: boolean; offset: number | null }[];
const readAsarHeader = readAsarHeaderUntyped as (asar: string) => { dataOffset: number };

const exe = process.env['ROZGAR_INSTALLED_APP'] ?? '';
// Only an item this run created is deleted; an installed Rozgar's item stops the run (keychain-guard).
const deleteKeychainItem = () => keychainGuard.deleteKeychainItem();

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|\[::1\]|localhost|\*)(:\d+|:\*)?$/;
function processTree(root: number): number[] {
  const rows = execFileSync('/bin/ps', ['-ax', '-o', 'pid=,ppid='], { encoding: 'utf8' })
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter((r) => r.length === 2);
  const pids = [root];
  for (let i = 0; i < pids.length; i++) for (const [pid, ppid] of rows) if (ppid === pids[i] && !pids.includes(pid!)) pids.push(pid!);
  return pids;
}
function foreignSockets(root: number): string[] {
  const r = spawnSync('/usr/sbin/lsof', ['-nP', '-i', '-a', '-p', processTree(root).join(',')], { encoding: 'utf8' });
  return r.stdout
    .split('\n')
    .slice(1)
    .filter(Boolean)
    .map((l) => l.trim().split(/\s+/).slice(8).join(' ').replace(/\s*\([A-Z_]+\)$/, ''))
    .filter((name) => name.split('->').some((end) => !LOOPBACK.test(end.trim())));
}
async function waitFor(fn: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return fn();
}
const readLog = (ud: string) => {
  const f = join(ud, 'logs', 'rozgar.log');
  return existsSync(f) ? readFileSync(f, 'utf8') : '';
};
const cdhash = (bin: string) => /CDHash=([0-9a-f]+)/.exec(spawnSync('/usr/bin/codesign', ['-dvvv', bin], { encoding: 'utf8' }).stderr)?.[1] ?? '';
const processesMatching = (s: string) =>
  execFileSync('/bin/ps', ['-ax', '-o', 'pid=,command='], { encoding: 'utf8' })
    .split('\n')
    .filter((l) => l.includes(s))
    .map((l) => Number(l.trim().split(/\s+/)[0]))
    .filter((p) => p > 0);

interface Run {
  proc: ChildProcess;
  out: () => string;
  exited: Promise<number | null>;
  sockets: Set<string>;
  stop: () => void;
}
function start(bin: string, ud: string, env: NodeJS.ProcessEnv): Run {
  const proc = spawn(bin, [`--user-data-dir=${ud}`], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  proc.stdout?.on('data', (d: Buffer) => (out += d.toString()));
  proc.stderr?.on('data', (d: Buffer) => (out += d.toString()));
  const exited = new Promise<number | null>((r) => proc.on('exit', (c) => r(c)));
  const sockets = new Set<string>();
  const timer = setInterval(() => {
    if (proc.pid && proc.exitCode === null) for (const s of foreignSockets(proc.pid)) sockets.add(s);
  }, 300);
  return { proc, out: () => out, exited, sockets, stop: () => clearInterval(timer) };
}
async function sigterm(r: Run): Promise<number | null | 'timeout'> {
  r.proc.kill('SIGTERM');
  const code = await Promise.race([r.exited, new Promise<'timeout'>((res) => setTimeout(() => res('timeout'), 20_000))]);
  r.stop();
  if (code === 'timeout') r.proc.kill('SIGKILL');
  return code;
}

test.describe.serial('B4-B01: the shipped binary under the name "Electron"', () => {
  test.skip(!exe, 'set ROZGAR_INSTALLED_APP (a temp copy of Rozgar.app installed from the .dmg)');
  test.setTimeout(180_000);
  let work = '';

  test.beforeAll(() => {
    deleteKeychainItem();
    work = realpathSync(mkdtempSync(join(tmpdir(), 'rozgar-e2e-testerB-spoof-')));
  });
  test.afterAll(() => {
    for (const p of [...processesMatching(exe), ...processesMatching(work)]) {
      try {
        process.kill(p, 'SIGKILL');
      } catch {
        // Gone.
      }
    }
    if (work) rmSync(work, { recursive: true, force: true });
    deleteKeychainItem();
  });

  test('B4-B01: loads ROZGAR_E2E_SEAMS (main-process code) with the keychain trust of the shipped binary', async () => {
    const ud = join(work, 'userData');
    // 1. The genuine installed binary creates the profile: DB key wrapped by the keychain item it owns.
    const genuine = start(join(exe, 'Contents', 'MacOS', 'Rozgar'), ud, { ...process.env });
    try {
      expect(await waitFor(() => readLog(ud).includes('"msg":"services started"') && readLog(ud).includes('"msg":"renderer loaded"'), 40_000), genuine.out()).toBe(true);
      expect(readLog(ud)).toContain('"packaged":true');
    } finally {
      expect(await sigterm(genuine)).toBe(0);
    }
    expect([...genuine.sockets]).toEqual([]);
    expect(existsSync(join(ud, 'db.key.enc'))).toBe(true);

    // 2. A copy of the bundle with the *same* Mach-O hard-linked as Contents/MacOS/Electron.
    const copy = join(work, 'Copy.app');
    execFileSync('/usr/bin/ditto', [exe, copy]);
    const macos = join(copy, 'Contents', 'MacOS');
    linkSync(join(macos, 'Rozgar'), join(macos, 'Electron'));
    const original = cdhash(join(exe, 'Contents', 'MacOS', 'Rozgar'));
    expect(original).toMatch(/^[0-9a-f]{40}$/);
    // Not re-signed, not modified: the code identity the keychain ACL trusts is unchanged.
    expect(cdhash(join(macos, 'Electron'))).toBe(original);

    const marker = join(work, 'seams-marker.json');
    const seams = join(work, 'seams.mjs');
    writeFileSync(
      seams,
      [
        "import { readFileSync, writeFileSync } from 'node:fs';",
        "import { join } from 'node:path';",
        "import { app, safeStorage } from 'electron';",
        'export async function createSeams({ userData }) {',
        '  let decrypted = false; let length = 0;',
        "  try { const v = await safeStorage.decryptStringAsync(readFileSync(join(userData, 'db.key.enc'))); decrypted = /^[0-9a-f]{64}$/.test(v.result); length = v.result.length; } catch {}",
        `  writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ isPackaged: app.isPackaged, decrypted, length }));`,
        '  return {};',
        '}',
      ].join('\n'),
    );
    const spoof = start(join(macos, 'Electron'), ud, { ...process.env, ROZGAR_E2E_SEAMS: seams });
    try {
      // Wait for either outcome: the seams ran, or the app logged that it started without them.
      await waitFor(() => existsSync(marker) || readLog(ud).split('"msg":"services started"').length > 2, 40_000);
    } finally {
      await sigterm(spoof);
    }
    expect([...spoof.sockets]).toEqual([]);
    if (existsSync(marker)) console.log(`B4-B01 seams marker: ${readFileSync(marker, 'utf8')}`);
    // Fixed (B4-B01): the shipped binary never imports a seams module, whatever it is called: the
    // production bundle has no loader (`__ROZGAR_E2E__` compiled it out).
    expect(existsSync(marker), spoof.out()).toBe(false);
    // The renamed copy still applies the shipped-build rules (production bundle): it started normally.
    expect(readLog(ud).split('"msg":"services started"').length, spoof.out()).toBeGreaterThan(2);
    expect(readLog(ud)).not.toMatch(/e2e seams/);
    // ...and refuses the switches a packaged build refuses (remote debugging), under the name Electron.
    const refused = spawnSync(join(macos, 'Electron'), [`--user-data-dir=${ud}`, '--remote-debugging-port=0'], { encoding: 'utf8', timeout: 30_000 });
    expect(refused.status, `${refused.stdout}${refused.stderr}`).toBe(1);
    expect(refused.stderr).toContain('refusing to start with --remote-debugging-port');
  });

  // B4-B07 probe: the shipped entitlements include `allow-unsigned-executable-memory` (writable +
  // executable pages without MAP_JIT), which weakens the hardened runtime beyond V8's `allow-jit`.
  // A copy re-signed ad hoc with the hardened runtime and only `allow-jit` + `disable-library-validation`
  // must still start, open the DB and load its window.
  test('B4-B07: the app runs without com.apple.security.cs.allow-unsigned-executable-memory', async () => {
    const ud = join(work, 'userData-ent');
    const copy = join(work, 'Ent.app');
    execFileSync('/usr/bin/ditto', [exe, copy]);
    const ent = join(work, 'ent.plist');
    writeFileSync(
      ent,
      '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>' +
        '<key>com.apple.security.cs.allow-jit</key><true/><key>com.apple.security.cs.disable-library-validation</key><true/></dict></plist>\n',
    );
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', '--options', 'runtime', '--entitlements', ent, '--timestamp=none', copy]);
    expect(spawnSync('/usr/bin/codesign', ['-d', '--entitlements', '-', copy], { encoding: 'utf8' }).stdout).not.toContain('unsigned-executable-memory');
    deleteKeychainItem();
    const run = start(join(copy, 'Contents', 'MacOS', 'Rozgar'), ud, { ...process.env });
    let ok: boolean;
    try {
      ok = await waitFor(() => readLog(ud).includes('"msg":"renderer loaded"') && readLog(ud).includes('"msg":"services started"'), 40_000);
      await new Promise((r) => setTimeout(r, 3_000));
    } finally {
      expect(await sigterm(run)).toBe(0);
      deleteKeychainItem();
    }
    expect([...run.sockets]).toEqual([]);
    expect(ok, run.out()).toBe(true);
    expect(readLog(ud)).not.toMatch(/"level":"error"/);
  });

  // Probe for SECURITY §4.10 "fuses + ASAR integrity stop tampering with the installed app's code":
  // the SQLCipher driver's JavaScript lives in app.asar.unpacked (outside the archive). Is a change
  // there refused at load (the header carries an integrity hash for it), or does it run in main?
  // Fixed (B4-B08): only native `.node` files are unpacked; the driver's JavaScript is read from the
  // archive, where asar integrity checks every block. A same-length change to it inside app.asar (the
  // header and its hash in Info.plist untouched) must not run.
  test('B4-B08: no JavaScript outside the archive; a modified driver JS inside app.asar does not run', async () => {
    const resources = join(exe, 'Contents', 'Resources');
    const unpackedRoot = join(resources, 'app.asar.unpacked');
    const unpacked = existsSync(unpackedRoot) ? readdirSync(unpackedRoot, { recursive: true }).map(String) : [];
    expect(unpacked.filter((p) => /\.(js|cjs|mjs)$/i.test(p))).toEqual([]);
    expect(unpacked.filter((p) => statSync(join(unpackedRoot, p)).isFile() && !p.endsWith('.node'))).toEqual([]);
    const driverJs = 'node_modules/better-sqlite3-multiple-ciphers/lib/database.js';
    const entry = listAsar(join(resources, 'app.asar')).find((e) => e.path === driverJs);
    expect(entry).toMatchObject({ unpacked: false });

    const ud = join(work, 'userData-unpacked');
    const copy = join(work, 'Tampered.app');
    execFileSync('/usr/bin/ditto', [exe, copy]);
    const marker = join(work, 'unpacked-marker');
    const asar = join(copy, 'Contents', 'Resources', 'app.asar');
    const payload = Buffer.from(`require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran');`);
    expect(payload.length).toBeLessThan(entry!.size);
    const fd = openSync(asar, 'r+');
    try {
      writeSync(fd, Buffer.concat([payload, Buffer.alloc(entry!.size - payload.length, 0x20)]), 0, entry!.size, readAsarHeader(asar).dataOffset + entry!.offset!);
    } finally {
      closeSync(fd);
    }
    deleteKeychainItem();
    const run = start(join(copy, 'Contents', 'MacOS', 'Rozgar'), ud, { ...process.env });
    try {
      await waitFor(() => existsSync(marker) || readLog(ud).includes('"msg":"services started"') || run.proc.exitCode !== null || run.proc.signalCode !== null, 40_000);
    } finally {
      await sigterm(run);
      deleteKeychainItem();
    }
    expect([...run.sockets]).toEqual([]);
    console.log(`asar tamper probe: marker=${existsSync(marker)} exit=${run.proc.exitCode}/${run.proc.signalCode} log=${readLog(ud).split('\n').slice(0, 3).join(' | ')}`);
    expect(existsSync(marker), run.out()).toBe(false);
    expect(readLog(ud)).not.toContain('"msg":"services started"');
  });
});
