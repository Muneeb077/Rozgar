/**
 * electron-builder `afterPack` hook. First (B4-X03) it refuses the packed app when its `app.asar`
 * holds the e2e bundle (seams loader, `npm run test:e2e` leaves it in `out/`) or any non-`.node` file
 * outside the archive: `shippedAppProblems` / `asarProblems` from scripts/release/bundle-checks.mjs,
 * so packaging that skips `npm run build` (a direct `npx electron-builder --mac`) fails here too.
 * Then it flips the Electron fuses of the packaged binary (SECURITY §4.4).
 * Runs before signing; on macOS the app is then re-signed ad hoc **with the hardened runtime**
 * (`--options runtime`, B1-RB2-05) so arm64 builds still launch and dyld ignores `DYLD_*`
 * variables (no `DYLD_INSERT_LIBRARIES` code injection into the binary the keychain item trusts).
 * The entitlements are `allow-jit` (V8) and library validation off (ad-hoc code has no Team ID);
 * `allow-unsigned-executable-memory` and `allow-dyld-environment-variables` are NOT granted.
 * A real Developer ID signature later (electron-builder `identity`) keeps `hardenedRuntime: true`.
 * Verify with:
 *   npx @electron/fuses read --app <path to Rozgar.app or Rozgar.exe>
 *   codesign -dv --entitlements - <path to Rozgar.app>   (flags=0x10002(adhoc,runtime))
 */
'use strict';
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');

/** The fuse configuration Rozgar ships with. Exported for tests. */
const ROZGAR_FUSES = {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.EnableCookieEncryption]: true,
  // Not in SECURITY §4.4's list, but the app never uses file:// (it serves app://rozgar).
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
};

function electronBinaryPath(context) {
  const name = context.packager.appInfo.productFilename;
  switch (context.electronPlatformName) {
    case 'darwin':
    case 'mas':
      return path.join(context.appOutDir, `${name}.app`);
    case 'win32':
      return path.join(context.appOutDir, `${name}.exe`);
    default:
      return path.join(context.appOutDir, context.packager.executableName);
  }
}

/**
 * Hardened-runtime entitlements for the ad-hoc signature, least privilege (B4-B07; evidence in
 * docs/setup/SIGNING.md). Exported for tests.
 * - `allow-jit`: V8 maps its code pages with MAP_JIT (without it the app dies with SIGTRAP at start).
 * - `disable-library-validation`: ad-hoc code has no Team ID, so with library validation on dyld
 *   refuses to map `Electron Framework` ("different Team IDs", SIGABRT at start).
 * `allow-unsigned-executable-memory` is NOT granted: nothing needs W+X pages without MAP_JIT (the
 * packaged flow, pdf.js worker and tracker utilityProcess included, runs without it).
 */
const HARDENED_ENTITLEMENTS = {
  'com.apple.security.cs.allow-jit': true,
  'com.apple.security.cs.disable-library-validation': true,
};

function entitlementsPlist(entitlements) {
  const body = Object.entries(entitlements)
    .map(([k, v]) => `  <key>${k}</key>\n  <${v ? 'true' : 'false'}/>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n${body}\n</dict>\n</plist>\n`;
}

/** The `codesign` arguments for the ad-hoc hardened-runtime signature. Exported for tests. */
function adHocHardenedSignArgs(appPath, entitlementsFile) {
  return ['--force', '--deep', '--sign', '-', '--options', 'runtime', '--entitlements', entitlementsFile, '--timestamp=none', appPath];
}

/** Re-signs the .app ad hoc with the hardened runtime (macOS hosts only; no shell). */
function signAdHocHardened(appPath) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rozgar-entitlements-'));
  try {
    const file = path.join(dir, 'entitlements.plist');
    writeFileSync(file, entitlementsPlist(HARDENED_ENTITLEMENTS));
    execFileSync('/usr/bin/codesign', adHocHardenedSignArgs(appPath, file), { stdio: 'inherit' });
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The packed archive of the app electron-builder just produced. */
function appAsarPath(context) {
  const name = context.packager.appInfo.productFilename;
  return context.electronPlatformName === 'darwin' || context.electronPlatformName === 'mas'
    ? path.join(context.appOutDir, `${name}.app`, 'Contents', 'Resources', 'app.asar')
    : path.join(context.appOutDir, 'resources', 'app.asar');
}

/** B4-X03: throws when the packed app fails the shipped-bundle checks (e2e code, unpacked JS). */
async function refuseUnshippableBundle(asar) {
  const { asarProblems } = await import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'release', 'bundle-checks.mjs')).href);
  const problems = asarProblems(asar);
  if (problems.length > 0) {
    throw new Error(`rozgar: refusing to package this app (run \`npm run build\`; the e2e bundle is never shipped):\n  ${problems.join('\n  ')}`);
  }
  console.log('  • rozgar bundle checked  no e2e code, only native binaries unpacked');
}

async function afterPack(context) {
  await refuseUnshippableBundle(appAsarPath(context));
  const target = electronBinaryPath(context);
  const darwin = context.electronPlatformName === 'darwin';
  await flipFuses(target, {
    ...ROZGAR_FUSES,
    // Flipping fuses edits the binary; re-sign ad hoc so macOS (arm64 especially) still runs it.
    resetAdHocDarwinSignature: darwin,
  });
  console.log(`  • rozgar fuses flipped  target=${path.basename(target)}`);
  // B1-RB2-05: the plain ad-hoc signature has no hardened runtime, so dyld honours DYLD_*.
  if (darwin && process.platform === 'darwin') {
    signAdHocHardened(target);
    console.log(`  • rozgar signed ad hoc with hardened runtime  target=${path.basename(target)}`);
  }
}

module.exports = afterPack;
module.exports.default = afterPack;
module.exports.ROZGAR_FUSES = ROZGAR_FUSES;
module.exports.HARDENED_ENTITLEMENTS = HARDENED_ENTITLEMENTS;
module.exports.adHocHardenedSignArgs = adHocHardenedSignArgs;
module.exports.entitlementsPlist = entitlementsPlist;
module.exports.appAsarPath = appAsarPath;
module.exports.refuseUnshippableBundle = refuseUnshippableBundle;
