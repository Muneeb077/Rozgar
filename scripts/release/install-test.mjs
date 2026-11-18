#!/usr/bin/env node
/**
 * `npm run release:install-test` (after `npm run dist:mac`): installs Rozgar from the `.dmg` the way a
 * user would, but into a private temp dir, and runs the installed copy's checks.
 *
 * 1. `release/SHA256SUMS` verifies (every artifact listed and matching).
 * 2. The `.dmg` for this Mac's architecture is attached read-only, without Finder (`hdiutil attach
 *    -nobrowse -readonly -noautoopen`) at a mount point inside the temp dir; `Rozgar.app` is copied
 *    out with `ditto` (keeps the signature intact); the image is detached (always, also on failure).
 * 3. The copy's signature verifies (`codesign --verify --deep --strict`).
 * 4. Playwright runs `tests/e2e/m4-2-install.spec.ts` against the copy (ROZGAR_INSTALLED_APP,
 *    ROZGAR_INSTALLED_DMG). With `--all`, also every existing packaged spec (ROZGAR_PACKAGED_EXE).
 *    The app is launched as the binary inside `Rozgar.app/Contents/MacOS/`, never through Finder or
 *    `open`.
 * 5. The `rozgar Safe Storage` keychain item is deleted before and after (B2-10), the temp dir is
 *    removed (unless `--keep`).
 *
 * Never touches /Applications. No shell: every tool runs with an argument list.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { verifyChecksums } from './checksums.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const releaseDir = path.join(root, 'release');
// B4-B01 / B4-B07 / B4-B08: Tester B's spoof / entitlement / tamper probes run against the installed copy too.
const PACKAGED_SPECS = ['packaged.spec.ts', 'm1-retestB-packaged.spec.ts', 'm1-retestB2-packaged.spec.ts', 'm2-0b-packaged-env.spec.ts', 'm4-testerB-ispackaged-spoof.spec.ts'];

export function deleteKeychainItem() {
  // Exit 44 = not found; anything else is reported but not fatal.
  const r = spawnSync('/usr/bin/security', ['delete-generic-password', '-s', 'rozgar Safe Storage'], { encoding: 'utf8' });
  return r.status === 0;
}

function detach(mount) {
  for (const extra of [[], ['-force']]) {
    const r = spawnSync('/usr/bin/hdiutil', ['detach', mount, ...extra], { encoding: 'utf8' });
    if (r.status === 0) return true;
  }
  console.error(`could not detach ${mount}; run: hdiutil detach -force "${mount}"`);
  return false;
}

function main() {
  if (process.platform !== 'darwin') throw new Error('the install test runs on macOS only');
  const args = process.argv.slice(2);
  const keep = args.includes('--keep');
  const all = args.includes('--all');
  const arch = process.arch;

  const sums = verifyChecksums(releaseDir);
  if (!sums.ok) throw new Error(`release/SHA256SUMS does not verify:\n  ${sums.problems.join('\n  ')}`);
  console.log(`  • SHA256SUMS verified: ${sums.checked.join(', ')}`);
  const dmgName = readdirSync(releaseDir).find((n) => n.endsWith(`-${arch}.dmg`));
  if (!dmgName) throw new Error(`no ${arch} .dmg in release/ (run npm run dist:mac)`);
  const dmg = path.join(releaseDir, dmgName);

  const work = realpathSync(mkdtempSync(path.join(tmpdir(), 'rozgar-install-')));
  chmodSync(work, 0o700);
  const mount = path.join(work, 'mnt');
  const apps = path.join(work, 'Applications');
  mkdirSync(mount);
  mkdirSync(apps);
  const app = path.join(apps, 'Rozgar.app');
  const removed = deleteKeychainItem();
  console.log(`  • keychain item ${removed ? 'deleted' : 'not present'} before the run`);
  let status;
  try {
    execFileSync('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount, dmg], { stdio: ['ignore', 'ignore', 'inherit'] });
    try {
      const src = path.join(mount, 'Rozgar.app');
      if (!existsSync(src)) throw new Error('the .dmg has no Rozgar.app at its root');
      execFileSync('/usr/bin/ditto', [src, app], { stdio: 'inherit' });
    } finally {
      if (!detach(mount)) status = 1;
    }
    if (status === 1) throw new Error(`the .dmg stayed mounted at ${mount}`);
    console.log(`  • installed to ${app} (image detached)`);
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
    console.log('  • codesign --verify --deep --strict: OK');

    const exe = path.join(app, 'Contents', 'MacOS', 'Rozgar');
    const specs = ['m4-2-install', ...(all ? PACKAGED_SPECS : [])];
    const env = { ...process.env, ROZGAR_INSTALLED_APP: app, ROZGAR_INSTALLED_DMG: dmg, ...(all ? { ROZGAR_PACKAGED_EXE: exe } : {}) };
    const r = spawnSync(path.join(root, 'node_modules', '.bin', 'playwright'), ['test', ...specs, '--workers=1'], { cwd: root, env, stdio: 'inherit' });
    status = r.status ?? 1;
  } finally {
    const after = deleteKeychainItem();
    console.log(`  • keychain item ${after ? 'deleted' : 'not present'} after the run`);
    if (keep) console.log(`  • kept ${work}`);
    else rmSync(work, { recursive: true, force: true });
  }
  return status;
}

try {
  process.exit(main());
} catch (err) {
  console.error(`install test failed: ${err instanceof Error ? err.message : String(err)}`);
  deleteKeychainItem();
  process.exit(1);
}
