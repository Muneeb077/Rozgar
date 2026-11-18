/**
 * M4-2 install test: Rozgar installed from the `.dmg` (into a private temp dir) is signed, fused,
 * trimmed, and starts, migrates, reports LaTeX readiness and quits cleanly.
 *
 * Opt-in, like packaged.spec.ts. Run it through the installer script, which attaches the `.dmg`
 * read-only without Finder, copies `Rozgar.app` into a private temp dir, detaches, verifies
 * `release/SHA256SUMS` and the signature, then runs this spec with ROZGAR_INSTALLED_APP set:
 *
 *   npm run dist:mac && npm run release:install-test            (this spec)
 *   npm run release:install-test -- --all                       (+ every packaged spec)
 *
 * The app is the binary in `Rozgar.app/Contents/MacOS/`, spawned directly (never Finder / `open`), with
 * a fresh `--user-data-dir`. A packaged build is fused (no `--inspect`, no CDP, refuses the proxy and
 * host-resolver switches and NODE_OPTIONS), so Playwright's Electron launcher and the net guard's
 * switches cannot be applied: it is observed from outside (its log, files, exit status), and every
 * socket of its process tree is watched with `lsof` during each run — any non-loopback connection
 * fails the test. A fresh profile has no sources, no master resume and no tracker folder, so nothing
 * may connect. No secret, Gmail, wipe, cloud-AI or export path is touched, so no Touch ID prompt can
 * appear. The `rozgar Safe Storage` keychain item is deleted before and after (B2-10).
 *
 * The setup screen itself (renderer content) cannot be observed from outside a fused build without
 * screen capture, which is not allowed (WORKFLOW rule 9); the unpackaged specs (m3-testerA-setup,
 * m3-5-flows) cover it. Here "the window opened" is main's `renderer loaded` log line, written from the
 * app's own BrowserWindow `did-finish-load` with the app:// origin.
 *
 * pdf.js text extraction and the tracker worker are run from the *packaged files* (the installed
 * app.asar, extracted) under the same Electron's Node (ELECTRON_RUN_AS_NODE on the unfused dev
 * binary; the installed one refuses it), with nothing else on the module path — so the shipped file
 * set, without @napi-rs/canvas (B1-03), is what is tested.
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FuseV1Options, FuseVersion, getCurrentFuseWire } from '@electron/fuses';
import { expect, test } from './net-guard';
import { detectTexEngine } from '../../src/main/resume/compiler';
import { buildCsp } from '../../src/main/security';
// @ts-expect-error -- plain .mjs release script without type declarations
import * as keychainGuardModule from '../../scripts/release/keychain-guard.mjs';
const keychainGuard = keychainGuardModule as { deleteKeychainItem: () => boolean };

const exe = process.env['ROZGAR_INSTALLED_APP'] ?? '';
const dmg = process.env['ROZGAR_INSTALLED_DMG'] ?? '';
const appRoot = join(import.meta.dirname, '..', '..');
const binary = () => join(exe, 'Contents', 'MacOS', 'Rozgar');
const asarFile = () => join(exe, 'Contents', 'Resources', 'app.asar');
/** `FuseState.ENABLE` (ASCII '1'). */
const FUSE_ENABLED = 49;

// Only an item this run created is deleted; an installed Rozgar's item stops the run (keychain-guard).
const deleteKeychainItem = () => keychainGuard.deleteKeychainItem();
const node = (script: string, args: string[]) => execFileSync(process.execPath, [join(appRoot, 'scripts', 'release', script), ...args], { encoding: 'utf8' });

interface AsarEntry {
  path: string;
  size: number;
  unpacked: boolean;
}

/** The unfused Electron binary of node_modules/electron (same version as the packaged app). */
function devElectron(): string {
  const rel = readFileSync(join(appRoot, 'node_modules', 'electron', 'path.txt'), 'utf8').trim();
  return join(appRoot, 'node_modules', 'electron', 'dist', rel);
}

/** A one-page PDF with `text` in Helvetica (xref offsets computed). */
function makePdf(text: string): Buffer {
  const stream = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** pid and all descendants. */
function processTree(root: number): number[] {
  const rows = execFileSync('/bin/ps', ['-ax', '-o', 'pid=,ppid='], { encoding: 'utf8' })
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter((r) => r.length === 2);
  const pids = [root];
  for (let i = 0; i < pids.length; i++) for (const [pid, ppid] of rows) if (ppid === pids[i] && !pids.includes(pid!)) pids.push(pid!);
  return pids;
}

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|\[::1\]|localhost|\*)(:\d+|:\*)?$/;
/** Non-loopback internet sockets of the process tree (lsof NAME column, e.g. `10.0.0.2:5->1.2.3.4:443`). */
function foreignSockets(root: number): string[] {
  const r = spawnSync('/usr/sbin/lsof', ['-nP', '-i', '-a', '-p', processTree(root).join(',')], { encoding: 'utf8' });
  return r.stdout
    .split('\n')
    .slice(1)
    .filter(Boolean)
    .map((l) => l.trim().split(/\s+/))
    .map((cols) => cols.slice(8).join(' ').replace(/\s*\((LISTEN|ESTABLISHED|SYN_SENT|CLOSED|[A-Z_]+)\)$/, ''))
    .filter((name) => name.split('->').some((end) => !LOOPBACK.test(end.trim())));
}

interface Run {
  proc: ChildProcess;
  out: () => string;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  sockets: Set<string>;
  stopWatch: () => void;
}

function launch(userData: string): Run {
  const proc = spawn(binary(), [`--user-data-dir=${userData}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  proc.stdout?.on('data', (d: Buffer) => (out += d.toString()));
  proc.stderr?.on('data', (d: Buffer) => (out += d.toString()));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => proc.on('exit', (code, signal) => resolve({ code, signal })));
  const sockets = new Set<string>();
  const timer = setInterval(() => {
    if (proc.pid && proc.exitCode === null) for (const s of foreignSockets(proc.pid)) sockets.add(s);
  }, 300);
  return { proc, out: () => out, exited, sockets, stopWatch: () => clearInterval(timer) };
}

async function waitFor(fn: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return fn();
}

const readLog = (userData: string) => {
  const f = join(userData, 'logs', 'rozgar.log');
  return existsSync(f) ? readFileSync(f, 'utf8') : '';
};

/** Processes still running from the installed bundle (main, helpers). */
const bundleProcesses = () =>
  execFileSync('/bin/ps', ['-ax', '-o', 'pid=,command='], { encoding: 'utf8' })
    .split('\n')
    .filter((l) => l.includes(exe));

/** Sends `signal`, expects a clean, logged shutdown with exit 0 and nothing left running. */
async function quitWith(r: Run, userData: string, signal: NodeJS.Signals): Promise<void> {
  r.proc.kill(signal);
  const res = await Promise.race([r.exited, new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 20_000))]);
  r.stopWatch();
  if (res === 'timeout') r.proc.kill('SIGKILL');
  expect(res, r.out()).toEqual({ code: 0, signal: null });
  const log = readLog(userData);
  expect(log).toContain(`"msg":"shutdown signal","signal":"${signal}"`);
  expect(log).toContain(`"msg":"shutdown complete","signal":"${signal}"`);
  expect(log).not.toContain('shutdown timed out');
  expect(await waitFor(() => bundleProcesses().length === 0, 10_000), bundleProcesses().join('\n')).toBe(true);
}

test.describe.serial('M4-2: installed from the .dmg', () => {
  test.skip(!exe, 'set ROZGAR_INSTALLED_APP (npm run release:install-test)');
  test.setTimeout(180_000);
  const dirs: string[] = [];
  const newDir = (prefix: string) => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    dirs.push(d);
    return d;
  };
  let entries: AsarEntry[] = [];
  let extracted = '';
  let userData = '';

  test.beforeAll(() => {
    deleteKeychainItem();
    entries = JSON.parse(node('asar.mjs', ['list', asarFile()])) as AsarEntry[];
    extracted = newDir('rozgar-m42-asar-');
    node('asar.mjs', ['extract', asarFile(), extracted]);
    userData = newDir('rozgar-m42-ud-');
  });
  test.afterAll(() => {
    for (const p of bundleProcesses()) {
      const pid = Number(p.trim().split(/\s+/)[0]);
      if (pid > 0) process.kill(pid, 'SIGKILL');
    }
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    deleteKeychainItem();
  });

  test('the .dmg matches release/SHA256SUMS', () => {
    test.skip(!dmg, 'set ROZGAR_INSTALLED_DMG');
    expect(node('checksums.mjs', ['--verify', dirname(dmg)])).toContain(`${dmg.split('/').pop()}: OK`);
  });

  test('the installed copy is signed ad hoc with the hardened runtime, without DYLD entitlements', () => {
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', exe]);
    const details = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=2', exe], { encoding: 'utf8' }).stderr;
    expect(details).toMatch(/flags=0x10002\(adhoc,runtime\)/);
    expect(details).toMatch(/Identifier=ca\.rozgar\.app/);
    const ent = spawnSync('/usr/bin/codesign', ['-d', '--entitlements', '-', '--xml', exe], { encoding: 'utf8' }).stdout;
    expect(ent).toContain('com.apple.security.cs.allow-jit');
    expect(ent).not.toMatch(/allow-dyld-environment-variables|get-task-allow/);
  });

  test('fuses are set', async () => {
    const wire = await getCurrentFuseWire(exe);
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

  test('the package is trimmed: no canvas (B1-03), maps, typings, sources or other-platform prebuilds', () => {
    const paths = entries.map((e) => e.path);
    for (const p of ['out/main/index.js', 'out/main/pdf-worker.js', 'out/main/tracker-worker.js', 'out/preload/index.cjs', 'out/renderer/index.html', 'package.json']) {
      expect(paths, p).toContain(p);
    }
    expect(paths.some((p) => p.startsWith('out/main/migrations/'))).toBe(true);
    expect(paths.filter((p) => /@napi-rs|canvas/i.test(p))).toEqual([]);
    expect(paths.filter((p) => /\.map$|\.d\.[cm]?ts$/.test(p))).toEqual([]);
    expect(paths.filter((p) => p.startsWith('node_modules/zod/src/') || p.startsWith('node_modules/playwright-core/lib/vite/'))).toEqual([]);
    expect(paths.filter((p) => /^node_modules\/pdfjs-dist\/(build|web|image_decoders)\//.test(p))).toEqual([]);
    expect(paths).toContain('node_modules/pdfjs-dist/legacy/build/pdf.mjs');
    expect(paths).toContain('node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs');
    // SQLCipher: only this platform/arch's prebuild, unpacked from the asar (native code cannot load from it).
    const prebuilds = entries.filter((e) => e.path.endsWith('.node'));
    expect(prebuilds.map((e) => e.path)).toEqual([`node_modules/better-sqlite3-multiple-ciphers/prebuilds/darwin-${process.arch}.node`]);
    expect(prebuilds.every((e) => e.unpacked)).toBe(true);
    const unpackedRoot = `${asarFile()}.unpacked`;
    const unpacked = readdirSync(unpackedRoot, { recursive: true }).map(String);
    expect(unpacked.filter((p) => /@napi-rs|canvas/i.test(p))).toEqual([]);
    expect(existsSync(join(unpackedRoot, prebuilds[0]!.path))).toBe(true);
    // Chromium UI strings: English and French only.
    const res = join(exe, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Resources');
    const lproj = readdirSync(res).filter((n) => n.endsWith('.lproj'));
    expect(lproj).toEqual(expect.arrayContaining(['en.lproj', 'en_GB.lproj', 'fr.lproj']));
    // Chromium's grammatical-gender variants of the same languages (en_FEMININE, fr_NEUTER, …) stay.
    expect(lproj.filter((n) => !/^(en|en_GB|fr)(_(FEMININE|MASCULINE|NEUTER))?\.lproj$/.test(n))).toEqual([]);
  });

  test('the packaged renderer has the production CSP and no inline script', () => {
    const html = readFileSync(join(extracted, 'out', 'renderer', 'index.html'), 'utf8');
    const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1];
    expect(meta).toBe(buildCsp());
    for (const tag of html.match(/<script\b[^>]*>/g) ?? []) expect(tag).toMatch(/\bsrc="\.\/assets\/[^"]+\.js"/);
    expect(html).not.toMatch(/<script\b[^>]*>[^<\s]/);
    expect(html).not.toMatch(/https?:\/\//);
  });

  test('pdf.js extracts text with the packaged files, without @napi-rs/canvas (B1-03)', () => {
    const work = newDir('rozgar-m42-pdf-');
    const pdf = join(work, 'probe.pdf');
    writeFileSync(pdf, makePdf('Rozgar packaged ATS check'));
    const worker = pathToFileURL(join(extracted, 'out', 'main', 'pdf-worker.js')).href;
    const probe = [
      "import { Worker } from 'node:worker_threads';",
      "import { readFileSync } from 'node:fs';",
      'const [worker, file] = process.argv.slice(1);',
      // Like pdf-host.ts: no inherited exec flags (here `--input-type`).
      'const w = new Worker(new URL(worker), { execArgv: [] });',
      'const bytes = readFileSync(file);',
      "w.once('message', (m) => { console.log(JSON.stringify(m)); w.terminate(); });",
      "w.once('error', (e) => { console.log(JSON.stringify({ ok: false, message: String(e) })); process.exit(1); });",
      'const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);',
      'w.postMessage({ id: 1, pdf: ab, options: {} }, [ab]);',
    ].join('\n');
    const run = spawnSync(devElectron(), ['--input-type=module', '-e', probe, worker, pdf], {
      cwd: work,
      env: { PATH: process.env['PATH'] ?? '', HOME: work, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    const stdout = run.stdout;
    const reply = JSON.parse(stdout.trim().split('\n').pop()!) as { ok: boolean; text?: { pageCount: number; pages: { visualLines: { text: string }[] }[] }; message?: string };
    expect(reply.ok, reply.message).toBe(true);
    expect(reply.text!.pageCount).toBe(1);
    expect(reply.text!.pages[0]!.visualLines.map((l) => l.text)).toEqual(['Rozgar packaged ATS check']);
  });

  test('the packaged tracker worker runs under Electron and survives bombs past the guard', () => {
    const work = newDir('rozgar-m42-tracker-');
    const stdout = execFileSync(devElectron(), ['--import', 'tsx', join(import.meta.dirname, 'tracker-worker-probe.ts'), join(extracted, 'out', 'main', 'tracker-worker.js'), work], {
      cwd: appRoot,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
      timeout: 170_000,
    });
    const result = JSON.parse(stdout.trim().split('\n').pop()!) as Record<string, unknown>;
    expect(result['ensure']).toMatchObject({ ok: true, value: { created: true } });
    expect(result['append']).toMatchObject({ ok: true, value: { appended: true } });
    expect(result['read']).toEqual({ 'RZ-1': 'Applied' });
    expect(result['bomb_merge']).toBe('too_large');
    expect(result['afterBombs']).toBe(true);
  });

  test('first launch: window loads app://rozgar, DB encrypted and migrated, LaTeX readiness matches this Mac, SIGTERM quits cleanly', async () => {
    const r = launch(userData);
    try {
      expect(await waitFor(() => readLog(userData).includes('"msg":"renderer loaded"'), 30_000), r.out()).toBe(true);
      // checkReadiness runs right after the services start; give its probe time to finish.
      await new Promise((res) => setTimeout(res, 3_000));
      const log = readLog(userData);
      expect(log).toContain('"msg":"database opened","migrations":"applied"');
      expect(log).toContain('"msg":"services started"');
      expect(log).toContain('"origin":"app://rozgar","packaged":true');
      expect(log).not.toMatch(/startup failed|database open failed|services failed|e2e seams/);
      // Same search as the app (PATH, then the TeX install dirs): pdflatex is installed here.
      const host = await detectTexEngine();
      if (host) expect(log).not.toMatch(/"msg":"readiness","tex":false/);
      else expect(log).toMatch(/"msg":"readiness","tex":false/);
      expect(r.proc.exitCode).toBeNull();
    } finally {
      await quitWith(r, userData, 'SIGTERM');
    }
    expect([...r.sockets]).toEqual([]);
    const db = join(userData, 'data', 'rozgar.db');
    expect(readFileSync(db).subarray(0, 15).toString('latin1')).not.toBe('SQLite format 3');
  });

  test('second launch reopens the same DB; SIGINT quits cleanly', async () => {
    const r = launch(userData);
    try {
      const count = () => (readLog(userData).match(/"msg":"renderer loaded"/g) ?? []).length;
      expect(await waitFor(() => count() >= 2, 30_000), r.out()).toBe(true);
      expect(readLog(userData)).not.toMatch(/database open failed|startup failed/);
    } finally {
      await quitWith(r, userData, 'SIGINT');
    }
    expect([...r.sockets]).toEqual([]);
  });
});
