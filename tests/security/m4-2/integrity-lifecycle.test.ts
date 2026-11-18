/**
 * M4-F1 (fixer round 1): packaged integrity and the shutdown lifecycle.
 * - B4-B01: the production main bundle (`npm run build`) contains no e2e seams code at all, the e2e
 *   bundle (`--mode e2e`) does; dist:mac refuses an e2e `out/` and an app with e2e code / unpacked JS.
 * - B4-B08: `shippedAppProblems` reports any non-`.node` file outside the archive.
 * - B4-B06: an interrupted wipe leaves a marker, and the next start finishes the wipe.
 * - B4-B04 / B4-A04: the test-build path guard and the checksum verifier edge cases.
 * Builds go to temp dirs only; nothing in the checkout is rewritten.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initCore } from '../../../src/main/db/bootstrap';
import { WIPE_PENDING_FILE, createWipeHandler, markWipePending, resumePendingWipe, wipePending } from '../../../src/main/db/wipe';
import { createNullLogger } from '../../../src/main/log/logger';
import { MIGRATIONS_FOLDER, fakeKeyWrapper, tempDir } from '../../helpers/security-core';

const root = join(import.meta.dirname, '..', '..', '..');
const script = (f: string) => join(root, 'scripts', 'release', f);

type DistMac = {
  E2E_BUNDLE_MARKERS: string[];
  e2eCodeInDir: (dir: string) => string[];
  shippedAppProblems: (app: string) => string[];
};
type MakeTestBuild = { inside: (p: string, dir: string) => boolean; resolveReal: (p: string) => string };
type Checksums = { verifyChecksums: (dir: string) => { ok: boolean; problems: string[]; checked: string[] }; writeChecksums: (dir: string) => string[] };

let tmp: ReturnType<typeof tempDir>;
beforeEach(() => {
  tmp = tempDir('rozgar-m4-f1-');
});
afterEach(() => tmp.cleanup());

describe('B4-B01: the production main bundle has no e2e seams code', () => {
  let builds: { prod: string; e2e: string; cleanup: () => void };
  beforeAll(() => {
    const t = tempDir('rozgar-m4-f1-build-');
    const bin = join(root, 'node_modules', '.bin', 'electron-vite');
    const prod = join(t.dir, 'prod');
    const e2e = join(t.dir, 'e2e');
    execFileSync(bin, ['build', '--outDir', prod, '--logLevel', 'error'], { cwd: root, stdio: 'ignore' });
    execFileSync(bin, ['build', '--mode', 'e2e', '--outDir', e2e, '--logLevel', 'error'], { cwd: root, stdio: 'ignore' });
    builds = { prod, e2e, cleanup: () => t.cleanup() };
    return () => builds.cleanup();
  }, 240_000);

  const mainFiles = (dir: string) => readdirSync(join(dir, 'main'), { recursive: true }).map(String).filter((f) => /\.[cm]?js$/.test(f));
  const allMain = (dir: string) => mainFiles(dir).map((f) => readFileSync(join(dir, 'main', f), 'utf8')).join('\n');

  it('production: no seams loader, no seams env var, no dev-server URL, no e2e chunk; DevTools off, packaged refusals unconditional', async () => {
    const { E2E_BUNDLE_MARKERS, e2eCodeInDir } = (await import(pathToFileURL(script('dist-mac.mjs')).href)) as DistMac;
    const text = allMain(builds.prod);
    for (const m of E2E_BUNDLE_MARKERS) expect(text, m).not.toContain(m);
    expect(text).not.toContain('ELECTRON_RENDERER_URL');
    expect(text).not.toContain('__ROZGAR_E2E__');
    expect(mainFiles(builds.prod).filter((f) => /e2e/i.test(f))).toEqual([]);
    expect(e2eCodeInDir(join(builds.prod, 'main'))).toEqual([]);
    const index = readFileSync(join(builds.prod, 'main', 'index.js'), 'utf8');
    expect(index).toMatch(/devTools: false/);
    expect(index).toMatch(/var forbiddenSwitch = refusedPackagedSwitch\(\);/);
    // Migrations are copied next to the bundle that was built (not into the checkout's out/).
    expect(existsSync(join(builds.prod, 'main', 'migrations'))).toBe(true);
  });

  it('e2e mode: the seams loader is a separate chunk, gated on !app.isPackaged', async () => {
    const { e2eCodeInDir } = (await import(pathToFileURL(script('dist-mac.mjs')).href)) as DistMac;
    expect(e2eCodeInDir(join(builds.e2e, 'main')).length).toBeGreaterThan(0);
    expect(mainFiles(builds.e2e).some((f) => /e2e-seams/.test(f))).toBe(true);
    expect(readFileSync(join(builds.e2e, 'main', 'index.js'), 'utf8')).toMatch(/shippedRules = app\.isPackaged/);
  });

  it('package scripts: dist:mac / security:scan ship the production build; only test:e2e builds the e2e bundle', () => {
    const scripts = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;
    expect(scripts['build']).toBe('electron-vite build');
    expect(scripts['dist:mac']).toBe('npm run build && node scripts/release/dist-mac.mjs');
    expect(scripts['test:e2e']).toBe('electron-vite build --mode e2e && playwright test');
    for (const [name, cmd] of Object.entries(scripts)) if (name !== 'test:e2e') expect(cmd, name).not.toMatch(/--mode e2e/);
    const cfg = readFileSync(join(root, 'electron.vite.config.ts'), 'utf8');
    expect(cfg).toContain("const E2E_MODES = new Set(['development', 'e2e']);");
    expect(cfg).toContain('__ROZGAR_E2E__: JSON.stringify(E2E_MODES.has(mode))');
  });
});

describe('B4-B01 / B4-B08: dist-mac integrity checks', () => {
  function makeApp(files: Record<string, string>, unpackedOnDisk: Record<string, string>, unpackedInHeader: string[] = []): string {
    const app = join(tmp.dir, 'Rozgar.app');
    const res = join(app, 'Contents', 'Resources');
    mkdirSync(res, { recursive: true });
    const header: { files: Record<string, unknown> } = { files: {} };
    const bufs: Buffer[] = [];
    let offset = 0;
    for (const [p, body] of Object.entries(files)) {
      const parts = p.split('/');
      let node = header;
      for (const d of parts.slice(0, -1)) node = ((node.files[d] ??= { files: {} }) as { files: Record<string, unknown> });
      const b = Buffer.from(body);
      if (unpackedInHeader.includes(p)) node.files[parts.at(-1)!] = { size: b.length, unpacked: true };
      else {
        node.files[parts.at(-1)!] = { size: b.length, offset: String(offset) };
        bufs.push(b);
        offset += b.length;
      }
    }
    const json = Buffer.from(JSON.stringify(header));
    const headerPickle = Buffer.alloc(8 + json.length + ((4 - (json.length % 4)) % 4));
    headerPickle.writeUInt32LE(headerPickle.length - 4, 0);
    headerPickle.writeUInt32LE(json.length, 4);
    json.copy(headerPickle, 8);
    const sizePickle = Buffer.alloc(8);
    sizePickle.writeUInt32LE(4, 0);
    sizePickle.writeUInt32LE(headerPickle.length, 4);
    writeFileSync(join(res, 'app.asar'), Buffer.concat([sizePickle, headerPickle, ...bufs]));
    for (const [p, body] of Object.entries(unpackedOnDisk)) {
      const f = join(res, 'app.asar.unpacked', ...p.split('/'));
      mkdirSync(join(f, '..'), { recursive: true });
      writeFileSync(f, body);
    }
    return app;
  }

  it('accepts a clean app: production main bundle, only .node unpacked', async () => {
    const { shippedAppProblems } = (await import(pathToFileURL(script('dist-mac.mjs')).href)) as DistMac;
    const node = 'node_modules/x/prebuilds/darwin-arm64.node';
    const app = makeApp({ 'out/main/index.js': 'main();', [node]: 'NATIVE', 'node_modules/x/lib/index.js': 'js' }, { [node]: 'NATIVE' }, [node]);
    expect(shippedAppProblems(app)).toEqual([]);
  });

  it('reports e2e code in out/main and any JavaScript outside the archive (header or disk)', async () => {
    const { shippedAppProblems } = (await import(pathToFileURL(script('dist-mac.mjs')).href)) as DistMac;
    const js = 'node_modules/x/lib/index.js';
    const app = makeApp(
      { 'out/main/index.js': 'process.env.ROZGAR_E2E_SEAMS', 'out/main/chunks/e2e-seams-1.js': 'x', [js]: 'js' },
      { [js]: 'js', 'node_modules/x/extra.cjs': 'y' },
      [js],
    );
    const problems = shippedAppProblems(app);
    expect(problems).toEqual(
      expect.arrayContaining([
        `${js}: unpacked but not a native binary`,
        `app.asar.unpacked/${js}: not a native binary`,
        'app.asar.unpacked/node_modules/x/extra.cjs: not a native binary',
        expect.stringMatching(/^out\/main\/index\.js: e2e code in the shipped bundle \(ROZGAR_E2E_SEAMS\)/),
      ]),
    );
  });

  it('e2eCodeInDir flags an e2e out/main (dist:mac then refuses to package it)', async () => {
    const { e2eCodeInDir } = (await import(pathToFileURL(script('dist-mac.mjs')).href)) as DistMac;
    mkdirSync(join(tmp.dir, 'main', 'chunks'), { recursive: true });
    writeFileSync(join(tmp.dir, 'main', 'index.js'), 'ok');
    expect(e2eCodeInDir(join(tmp.dir, 'main'))).toEqual([]);
    writeFileSync(join(tmp.dir, 'main', 'chunks', 'a.js'), "log.warn('e2e seams loaded (unpackaged test run)')");
    expect(e2eCodeInDir(join(tmp.dir, 'main'))).toEqual([`${join('chunks', 'a.js')}: e2e code (e2e seams loaded)`]);
    expect(readFileSync(script('dist-mac.mjs'), 'utf8')).toMatch(/e2eCodeInDir\(path\.join\(root, 'out', 'main'\)\)/);
    expect(readFileSync(script('dist-mac.mjs'), 'utf8')).toMatch(/shippedAppProblems\(appDir\)/);
    expect(readFileSync(script('make-test-build.mjs'), 'utf8')).toMatch(/shippedAppProblems\(installed\)/);
  });
});

describe('B4-B06: an interrupted wipe is finished by the next start', () => {
  it('the handler writes the pending marker after the confirmation and hands the deleting work to track() before restart', async () => {
    const calls: string[] = [];
    let tracked: Promise<void> | null = null;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const handler = createWipeHandler<string>({
      confirm: () => {
        calls.push('confirm');
        return Promise.resolve(true);
      },
      markPending: () => calls.push('markPending'),
      track: (w) => {
        calls.push('track');
        tracked = w;
      },
      close: () => calls.push('close'),
      wipe: async () => {
        calls.push('wipe');
        await gate;
        calls.push('wiped');
        return { gmailRevoked: true };
      },
      restart: () => calls.push('restart'),
      log: createNullLogger(),
    });
    const done = handler('s');
    await vi.waitFor(() => expect(calls).toContain('wipe'));
    expect(calls).toEqual(['confirm', 'track', 'markPending', 'close', 'wipe']);
    let settled = false;
    void tracked!.then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 10));
    expect(settled).toBe(false);
    release();
    await done;
    expect(settled).toBe(true);
    expect(calls.slice(-2)).toEqual(['wiped', 'restart']);
  });

  it('a cancelled wipe writes no marker and tracks nothing', async () => {
    const markPending = vi.fn();
    const track = vi.fn();
    const handler = createWipeHandler<string>({ confirm: () => Promise.resolve(false), markPending, track, close: vi.fn(), wipe: vi.fn(), restart: vi.fn(), log: createNullLogger() });
    await expect(handler('s')).rejects.toThrow(/cancelled/);
    expect(markPending).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
  });

  it('a failing wipe still settles the tracked work (the signal handler never waits forever)', async () => {
    let tracked: Promise<void> | null = null;
    const handler = createWipeHandler<string>({
      confirm: () => Promise.resolve(true),
      track: (w) => {
        tracked = w;
      },
      close: vi.fn(),
      wipe: () => Promise.reject(new Error('disk')),
      restart: vi.fn(),
      log: createNullLogger(),
    });
    await expect(handler('s')).rejects.toThrow('disk');
    await expect(tracked).resolves.toBeUndefined();
  });

  it('marker → resumePendingWipe removes keys, DB, secrets, logs and the marker, destroys the OS key, reports an unrevoked Gmail token', async () => {
    const core = await initCore({ userData: tmp.dir, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER, version: '0.1.0' });
    core.close();
    writeFileSync(join(tmp.dir, 'gmail-token.enc'), 'wrapped');
    expect(wipePending(tmp.dir)).toBe(false);
    expect(markWipePending(tmp.dir)).toBe(true);
    expect(wipePending(tmp.dir)).toBe(true);
    if (process.platform !== 'win32') expect(statSync(join(tmp.dir, WIPE_PENDING_FILE)).mode & 0o777).toBe(0o600);
    const destroyOsKey = vi.fn(() => Promise.resolve(true));
    const r = await resumePendingWipe(tmp.dir, { gmailTokenFile: join(tmp.dir, 'gmail-token.enc'), destroyOsKey });
    expect(r.gmailTokenDeleted).toBe(true);
    expect(r.removed).toEqual(expect.arrayContaining(['secrets', 'database', 'database key', 'field key', 'logs', 'keychain item']));
    expect(destroyOsKey).toHaveBeenCalledOnce();
    expect(readdirSync(tmp.dir)).toEqual([]);
    expect(wipePending(tmp.dir)).toBe(false);
    // A fresh profile opens afterwards.
    const fresh = await initCore({ userData: tmp.dir, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER, version: '0.1.0' });
    fresh.close();
  });

  it('no Gmail token: nothing to report', async () => {
    markWipePending(tmp.dir);
    const r = await resumePendingWipe(tmp.dir, { gmailTokenFile: join(tmp.dir, 'gmail-token.enc') });
    expect(r.gmailTokenDeleted).toBe(false);
    expect(wipePending(tmp.dir)).toBe(false);
  });

  it('index.ts: startCore finishes a pending wipe before initCore; the signal handler awaits the wipe and the wipe does not relaunch then', () => {
    const index = readFileSync(join(root, 'src', 'main', 'index.ts'), 'utf8');
    const startCore = index.slice(index.indexOf('async function startCore('), index.indexOf('// Enforce the sandbox'));
    expect(startCore.indexOf('wipePending(userData)')).toBeGreaterThan(0);
    expect(startCore.indexOf('resumePendingWipe(')).toBeLessThan(startCore.indexOf('initCore('));
    const signal = index.slice(index.indexOf('const onShutdownSignal = '), index.indexOf('const onEarlySignal = '));
    expect(signal).toMatch(/const wipeDone = wipeWork;/);
    expect(signal).toMatch(/\(wipeDone \?\? Promise\.resolve\(\)\)\s*\.then\(\(\) => stopServices\(\)\)/);
    expect(index).toMatch(/restart\(\) \{\s*\/\/[^\n]*\n\s*if \(shutdownSignal !== null\) return;/);
    expect(index).toMatch(/track\(work\) \{\s*wipeWork = work;/);
  });
});

describe('B4-B04: make-test-build path guard', () => {
  it('resolves links and (on macOS / Windows) case before comparing', async () => {
    const { inside, resolveReal } = (await import(pathToFileURL(script('make-test-build.mjs')).href)) as MakeTestBuild;
    const real = join(tmp.dir, 'release');
    mkdirSync(real);
    const link = join(tmp.dir, 'link');
    symlinkSync(real, link);
    expect(inside(join(link, 'x', 'y'), real)).toBe(true);
    expect(inside(join(tmp.dir, 'other'), real)).toBe(false);
    expect(inside(join(tmp.dir, 'release-other'), real)).toBe(false);
    expect(resolveReal(join(link, 'missing', 'deeper'))).toBe(join(resolveReal(real), 'missing', 'deeper'));
    if (process.platform === 'darwin' || process.platform === 'win32') {
      expect(inside(join(tmp.dir, 'RELEASE', 'x'), real)).toBe(true);
      expect(inside('/applications/Rozgar', '/Applications')).toBe(true);
    }
  });
});

describe('B4-A04: checksums --verify reports, never throws', () => {
  it('directory entries and unreadable files are problems, and the CLI exits 1 without a stack trace', async () => {
    const { verifyChecksums, writeChecksums } = (await import(pathToFileURL(script('checksums.mjs')).href)) as Checksums;
    const dir = join(tmp.dir, 'rel');
    mkdirSync(dir);
    writeFileSync(join(dir, 'Rozgar-0.1.0-arm64.dmg'), 'dmg');
    writeChecksums(dir);
    const sums = readFileSync(join(dir, 'SHA256SUMS'), 'utf8');
    mkdirSync(join(dir, 'folder.dmg'));
    writeFileSync(join(dir, 'SHA256SUMS'), `${sums}${'a'.repeat(64)}  ..\n${'b'.repeat(64)}  folder.dmg\n`);
    const r = verifyChecksums(dir);
    expect(r.ok).toBe(false);
    expect(r.checked).toEqual(['Rozgar-0.1.0-arm64.dmg']);
    expect(r.problems).toEqual(['..: not a regular file', 'folder.dmg: not a regular file']);
    let status = 0;
    let stderr = '';
    try {
      execFileSync(process.execPath, [script('checksums.mjs'), '--verify', dir], { encoding: 'utf8', stdio: 'pipe' });
    } catch (err) {
      const e = err as { status: number; stderr: string };
      status = e.status;
      stderr = e.stderr;
    }
    expect(status).toBe(1);
    expect(stderr).toContain('..: not a regular file');
    expect(stderr).not.toMatch(/EISDIR|\n\s+at /);
  });
});
