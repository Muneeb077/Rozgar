/**
 * M4 exit check, B4-B01 variants: where the "never package the e2e bundle" check runs.
 * B4-X03 (fixed in M4-F3): electron-builder's `afterPack` hook runs the shared bundle checks
 * (scripts/release/bundle-checks.mjs), so every electron-builder run refuses an e2e archive.
 */
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('B4-B01 variants: packaging paths', () => {
  it('every npm packaging script builds the production bundle first', () => {
    const scripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts;
    for (const name of ['dist:mac', 'dist:win']) expect(scripts[name], name).toMatch(/^npm run build && /);
    expect(scripts['build']).toBe('electron-vite build');
    // The e2e mode is only used by the test script.
    const e2eUsers = Object.entries(scripts).filter(([, v]) => /--mode\s+e2e/.test(v)).map(([k]) => k);
    expect(e2eUsers).toEqual(['test:e2e']);
  });

  it('electron.vite.config.ts turns the e2e flag on only for development and e2e modes', () => {
    const cfg = read('electron.vite.config.ts');
    expect(cfg).toMatch(/E2E_MODES = new Set\(\['development', 'e2e'\]\)/);
    expect(cfg).toMatch(/__ROZGAR_E2E__: JSON\.stringify\(E2E_MODES\.has\(mode\)\)/);
  });

  // B4-X03: electron-builder's afterPack hook refuses an e2e `out/`, so packaging without
  // `npm run build` (a direct `electron-builder --mac` after `npm run test:e2e`) fails too.
  it('B4-X03: build/after-pack.cjs refuses an app whose main bundle holds e2e code', () => {
    const hook = read('build/after-pack.cjs');
    expect(hook).toMatch(/e2eCodeInDir|shippedAppProblems|ROZGAR_E2E_SEAMS|e2e-seams/);
    // dist-mac.mjs keeps its own check of out/ before it calls the builder.
    expect(read('scripts/release/dist-mac.mjs')).toMatch(/const e2e = e2eCodeInDir\(path\.join\(root, 'out', 'main'\)\);/);
  });
});

describe('B4-X03: the afterPack hook runs the shipped-bundle checks', () => {
  type Hook = ((ctx: unknown) => Promise<void>) & { appAsarPath: (ctx: unknown) => string };
  const hook = createRequire(import.meta.url)(join(ROOT, 'build', 'after-pack.cjs')) as Hook;
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  /** A minimal asar archive (header pickle + data) holding `files`, inside `<out>/Rozgar.app`. */
  function packedApp(files: Record<string, string>, platform: 'darwin' | 'win32', unpackedOnDisk: Record<string, string> = {}) {
    const appOutDir = mkdtempSync(join(tmpdir(), 'rozgar-afterpack-'));
    dirs.push(appOutDir);
    const ctx = { appOutDir, electronPlatformName: platform, packager: { appInfo: { productFilename: 'Rozgar' }, executableName: 'rozgar' } };
    const asar = hook.appAsarPath(ctx);
    mkdirSync(join(asar, '..'), { recursive: true });
    const header: { files: Record<string, unknown> } = { files: {} };
    const bufs: Buffer[] = [];
    let offset = 0;
    for (const [p, body] of Object.entries(files)) {
      const parts = p.split('/');
      let node = header;
      for (const d of parts.slice(0, -1)) node = (node.files[d] ??= { files: {} }) as { files: Record<string, unknown> };
      const b = Buffer.from(body);
      node.files[parts.at(-1)!] = { size: b.length, offset: String(offset) };
      bufs.push(b);
      offset += b.length;
    }
    const json = Buffer.from(JSON.stringify(header));
    const headerPickle = Buffer.alloc(8 + json.length + ((4 - (json.length % 4)) % 4));
    headerPickle.writeUInt32LE(headerPickle.length - 4, 0);
    headerPickle.writeUInt32LE(json.length, 4);
    json.copy(headerPickle, 8);
    const sizePickle = Buffer.alloc(8);
    sizePickle.writeUInt32LE(4, 0);
    sizePickle.writeUInt32LE(headerPickle.length, 4);
    writeFileSync(asar, Buffer.concat([sizePickle, headerPickle, ...bufs]));
    for (const [p, body] of Object.entries(unpackedOnDisk)) {
      const f = join(`${asar}.unpacked`, ...p.split('/'));
      mkdirSync(join(f, '..'), { recursive: true });
      writeFileSync(f, body);
    }
    return ctx;
  }

  it('macOS: an archive with the e2e seams loader fails the build before the fuses are touched', async () => {
    const ctx = packedApp({ 'out/main/index.js': 'if (process.env.ROZGAR_E2E_SEAMS) loadE2eSeams();', 'out/main/chunks/e2e-seams-x.js': 'x' }, 'darwin');
    await expect(hook(ctx)).rejects.toThrow(/refusing to package[\s\S]*out\/main\/index\.js: e2e code/);
  });

  it('Windows layout too: e2e code or JavaScript outside the archive fails the build', async () => {
    await expect(hook(packedApp({ 'out/main/index.js': 'e2e seams loaded' }, 'win32'))).rejects.toThrow(/refusing to package/);
    await expect(hook(packedApp({ 'out/main/index.js': 'main();' }, 'win32', { 'node_modules/x/index.js': 'js' }))).rejects.toThrow(/app\.asar\.unpacked\/node_modules\/x\/index\.js: not a native binary/);
  });

  it('a missing archive (asar disabled) fails the build', async () => {
    const appOutDir = mkdtempSync(join(tmpdir(), 'rozgar-afterpack-'));
    dirs.push(appOutDir);
    await expect(hook({ appOutDir, electronPlatformName: 'darwin', packager: { appInfo: { productFilename: 'Rozgar' } } })).rejects.toThrow(/app\.asar: missing/);
  });
});
