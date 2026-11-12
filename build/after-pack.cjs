/**
 * electron-builder `afterPack` hook: flips the Electron fuses of the packaged binary (SECURITY §4.4).
 * Runs before signing; on macOS the app is then re-signed ad hoc **with the hardened runtime**
 * (`--options runtime`, B1-RB2-05) so arm64 builds still launch and dyld ignores `DYLD_*`
 * variables (no `DYLD_INSERT_LIBRARIES` code injection into the binary the keychain item trusts).
 * The entitlements are the ones Electron's V8 needs under the hardened runtime, plus library
 * validation off (ad-hoc code has no Team ID; `allow-dyld-environment-variables` is NOT granted).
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

/** Hardened-runtime entitlements for the ad-hoc signature. Exported for tests. */
const HARDENED_ENTITLEMENTS = {
  'com.apple.security.cs.allow-jit': true,
  'com.apple.security.cs.allow-unsigned-executable-memory': true,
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

async function afterPack(context) {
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
