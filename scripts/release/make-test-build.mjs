#!/usr/bin/env node
/**
 * M4-4: the packaged flow test (after `npm run dist:mac`).
 *
 *   node scripts/release/make-test-build.mjs [--keep]
 *
 * 1. `release/SHA256SUMS` verifies; the `.dmg` for this Mac's architecture is attached read-only without
 *    Finder, `Rozgar.app` is copied with `ditto` into a private (0700) temp dir, the image is detached
 *    (always), and the installed copy's signature verifies. This is the **installed build**: fused,
 *    exactly as shipped. Its bundle must pass `shippedAppProblems` (dist-mac.mjs): no e2e seams code in
 *    its main bundle, only native `.node` files outside the archive (B4-B01 / B4-B08).
 * 2. {@link makeTestBuild} makes the **test build** next to it. The shipped main bundle cannot load the
 *    e2e seams at all (B4-B01: they are compiled out, `__ROZGAR_E2E__`), so the test build carries a
 *    separately built **e2e bundle**: a copy of the installed `Rozgar.app` whose `app.asar` is the
 *    installed archive with `out/` replaced by `electron-vite build --mode e2e --outDir <temp>` (same
 *    sources; every `node_modules` file and the unpacked `.node` are the installed bytes), repacked
 *    with electron-builder's own `@electron/asar` (only `*.node` unpacked) and its new header hash
 *    written to `ElectronAsarIntegrity` in Info.plist. Also:
 *    - the main executable renamed `Rozgar` → `Electron` (`CFBundleExecutable` too). Electron decides
 *      `app.isPackaged` by the executable's name; the e2e bundle runs unpackaged-only branches (seams,
 *      the net guard's switches, Playwright's `--inspect` / CDP) only when it is false;
 *    - only the `EnableNodeCliInspectArguments` fuse turned on (Playwright needs `--inspect`); every
 *      other fuse stays as shipped (no run-as-node, no NODE_OPTIONS, asar integrity, asar only, cookie
 *      encryption);
 *    - an ad-hoc hardened-runtime signature with the shipped entitlements (`build/after-pack.cjs`).
 *    It is written only inside the temp dir: never `release/`, never `/Applications`.
 * 3. Playwright runs `tests/e2e/m4-4-packaged-flow.spec.ts` with ROZGAR_TEST_BUILD_EXE (the test build,
 *    driven through the net guard) and ROZGAR_INSTALLED_APP (the installed build, observed from outside).
 * 4. The `rozgar Safe Storage` keychain item is deleted before and after; the temp dir is removed
 *    (unless `--keep`).
 *
 * No shell: every tool runs with an argument list.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractAsar } from './asar.mjs';
import { verifyChecksums } from './checksums.mjs';
import { e2eCodeInDir, shippedAppProblems } from './dist-mac.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const releaseDir = path.join(root, 'release');
const require = createRequire(import.meta.url);

// Deletes the "rozgar Safe Storage" item only if this run created it; refuses (throws) when it belongs
// to an installed Rozgar (keychain-guard.mjs).
import { deleteKeychainItem } from './keychain-guard.mjs';
export { deleteKeychainItem };

function detach(mount) {
  for (const extra of [[], ['-force']]) {
    const r = spawnSync('/usr/bin/hdiutil', ['detach', mount, ...extra], { encoding: 'utf8' });
    if (r.status === 0) return true;
  }
  console.error(`could not detach ${mount}; run: hdiutil detach -force "${mount}"`);
  return false;
}

/**
 * `p` with every symlink resolved: the nearest existing ancestor goes through `realpathSync.native`
 * (which also returns the on-disk case of each component), the missing rest is appended as given.
 */
export function resolveReal(p) {
  let head = path.resolve(p);
  const rest = [];
  for (;;) {
    try {
      return path.join(realpathSync.native(head), ...rest);
    } catch {
      const parent = path.dirname(head);
      if (parent === head) return path.join(head, ...rest);
      rest.unshift(path.basename(head));
      head = parent;
    }
  }
}

/** macOS (default APFS / HFS+) and Windows compare paths case-insensitively. */
const fold = (p) => (process.platform === 'darwin' || process.platform === 'win32' ? p.toLowerCase() : p);

/**
 * True when `p` is `dir` or inside it, after resolving links on both sides and ignoring case where
 * the file system does (B4-B04: `<root>/RELEASE/x`, `/applications/x` or a link into release/).
 */
export const inside = (p, dir) => {
  const rel = path.relative(fold(resolveReal(dir)), fold(resolveReal(p)));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * B4-B01: swaps the shipped main/preload/renderer bundle of `app` (a copy of the installed bundle) for
 * the e2e bundle, built from the same sources into `work`. Everything else in the archive stays the
 * installed bytes. Rewrites the asar integrity hash in Info.plist (the bundle is re-signed after).
 */
async function replaceWithE2eBundle(app, work) {
  const e2eOut = path.join(work, 'e2e-out');
  const src = path.join(work, 'app-src');
  execFileSync(path.join(root, 'node_modules', '.bin', 'electron-vite'), ['build', '--mode', 'e2e', '--outDir', e2eOut, '--logLevel', 'warn'], { cwd: root, stdio: 'inherit' });
  if (e2eCodeInDir(path.join(e2eOut, 'main')).length === 0) throw new Error('the e2e bundle has no seams loader');
  const resources = path.join(app, 'Contents', 'Resources');
  const asar = path.join(resources, 'app.asar');
  extractAsar(asar, src);
  rmSync(path.join(src, 'out'), { recursive: true, force: true });
  cpSync(e2eOut, path.join(src, 'out'), { recursive: true, filter: (p) => !p.endsWith('.map') });
  rmSync(asar);
  rmSync(`${asar}.unpacked`, { recursive: true, force: true });
  // electron-builder's own archive writer (a dependency of electron-builder, the version that packed
  // the shipped app.asar): per-file integrity blocks, `*.node` unpacked as in electron-builder.yml.
  const asarLib = createRequire(require.resolve('app-builder-lib/package.json'))('@electron/asar');
  await asarLib.createPackageWithOptions(src, asar, { unpack: '*.node' });
  const headerHash = createHash('sha256').update(asarLib.getRawHeader(asar).headerString).digest('hex');
  const integrity = { 'Resources/app.asar': { algorithm: 'SHA256', hash: headerHash } };
  execFileSync('/usr/bin/plutil', ['-replace', 'ElectronAsarIntegrity', '-json', JSON.stringify(integrity), path.join(app, 'Contents', 'Info.plist')]);
  rmSync(src, { recursive: true, force: true });
  rmSync(e2eOut, { recursive: true, force: true });
}

/**
 * Copies `installedApp` (a fused `Rozgar.app`) to `outDir/Rozgar.app` as the test-only build (see the
 * header) and returns the path of its executable. Refuses any destination inside `release/` or
 * `/Applications`.
 */
export async function makeTestBuild(installedApp, outDir) {
  if (inside(outDir, releaseDir) || inside(outDir, '/Applications')) throw new Error(`refusing to write the test build to ${outDir}`);
  const app = path.join(outDir, 'Rozgar.app');
  if (existsSync(app)) throw new Error(`${app} already exists`);
  mkdirSync(outDir, { recursive: true });
  execFileSync('/usr/bin/ditto', [installedApp, app], { stdio: 'inherit' });
  await replaceWithE2eBundle(app, outDir);
  const macos = path.join(app, 'Contents', 'MacOS');
  renameSync(path.join(macos, 'Rozgar'), path.join(macos, 'Electron'));
  execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleExecutable', '-string', 'Electron', path.join(app, 'Contents', 'Info.plist')]);
  const { flipFuses, FuseV1Options, FuseVersion } = require('@electron/fuses');
  await flipFuses(app, { version: FuseVersion.V1, [FuseV1Options.EnableNodeCliInspectArguments]: true });
  // Same signature shape as the shipped build: ad hoc, hardened runtime, the shipped entitlements.
  const afterPack = require(path.join(root, 'build', 'after-pack.cjs'));
  const ent = path.join(outDir, 'entitlements.plist');
  writeFileSync(ent, afterPack.entitlementsPlist(afterPack.HARDENED_ENTITLEMENTS));
  execFileSync('/usr/bin/codesign', afterPack.adHocHardenedSignArgs(app, ent), { stdio: 'inherit' });
  rmSync(ent);
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  return path.join(macos, 'Electron');
}

async function main() {
  if (process.platform !== 'darwin') throw new Error('the packaged flow test runs on macOS only');
  const keep = process.argv.includes('--keep');
  const arch = process.arch;
  const sums = verifyChecksums(releaseDir);
  if (!sums.ok) throw new Error(`release/SHA256SUMS does not verify:\n  ${sums.problems.join('\n  ')}`);
  console.log(`  • SHA256SUMS verified: ${sums.checked.join(', ')}`);
  const dmgName = readdirSync(releaseDir).find((n) => n.endsWith(`-${arch}.dmg`));
  if (!dmgName) throw new Error(`no ${arch} .dmg in release/ (run npm run dist:mac)`);
  const dmg = path.join(releaseDir, dmgName);

  const work = realpathSync(mkdtempSync(path.join(tmpdir(), 'rozgar-flow-')));
  chmodSync(work, 0o700);
  const mount = path.join(work, 'mnt');
  const installedDir = path.join(work, 'Applications');
  const testDir = path.join(work, 'test-build');
  mkdirSync(mount);
  mkdirSync(installedDir);
  const installed = path.join(installedDir, 'Rozgar.app');
  console.log(`  • keychain item ${deleteKeychainItem() ? 'deleted' : 'not present'} before the run`);
  let status;
  try {
    execFileSync('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount, dmg], { stdio: ['ignore', 'ignore', 'inherit'] });
    let detached;
    try {
      const src = path.join(mount, 'Rozgar.app');
      if (!existsSync(src)) throw new Error('the .dmg has no Rozgar.app at its root');
      execFileSync('/usr/bin/ditto', [src, installed], { stdio: 'inherit' });
    } finally {
      detached = detach(mount);
    }
    if (!detached) throw new Error(`the .dmg stayed mounted at ${mount}`);
    console.log(`  • installed to ${installed} (image detached)`);
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', installed], { stdio: 'inherit' });
    console.log('  • installed build: codesign --verify --deep --strict OK');
    const problems = shippedAppProblems(installed);
    if (problems.length > 0) throw new Error(`the installed build fails the integrity checks:\n  ${problems.join('\n  ')}`);
    console.log('  • installed build: no e2e code, only native binaries unpacked');

    const exe = await makeTestBuild(installed, testDir);
    console.log(`  • test-only unfused build: ${exe}`);

    const env = { ...process.env, ROZGAR_TEST_BUILD_EXE: exe, ROZGAR_INSTALLED_APP: installed };
    const r = spawnSync(path.join(root, 'node_modules', '.bin', 'playwright'), ['test', 'm4-4-packaged-flow', '--workers=1'], { cwd: root, env, stdio: 'inherit' });
    status = r.status ?? 1;
  } finally {
    console.log(`  • keychain item ${deleteKeychainItem() ? 'deleted' : 'not present'} after the run`);
    if (keep) console.log(`  • kept ${work}`);
    else rmSync(work, { recursive: true, force: true });
  }
  return status;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(`packaged flow test failed: ${err instanceof Error ? err.message : String(err)}`);
      deleteKeychainItem();
      process.exit(1);
    },
  );
}
