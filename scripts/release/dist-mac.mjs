#!/usr/bin/env node
/**
 * `npm run dist:mac` (after `npm run build`): packages Rozgar for macOS into `release/`.
 *
 * 1. electron-builder builds the `.app` and `.dmg` for this Mac's architecture (or `--arch x64|arm64`)
 *    into a private temp dir — electron-builder refuses output paths with shell-special characters
 *    such as `&`, which the project path may contain. `build/after-pack.cjs` refuses an archive with
 *    e2e code or unpacked JavaScript (B4-X03), flips the fuses and signs the app ad hoc with the
 *    hardened runtime.
 * 2. The `.app` signature is verified (`codesign --verify --deep --strict`, ad hoc + runtime flags).
 * 3. The artifacts (`.dmg`, its `.blockmap`, `.zip` / `latest-mac.yml` if produced) are copied to
 *    `release/` and `release/SHA256SUMS` is regenerated (scripts/release/checksums.mjs).
 *
 * Signing (docs/setup/SIGNING.md): ad hoc by default. The Developer ID + notarization path is opt-in
 * and env-driven, unused today: `ROZGAR_MAC_IDENTITY="Developer ID Application: … (TEAMID)"` signs with
 * that keychain identity, and `ROZGAR_MAC_NOTARIZE=1` notarizes with the credentials electron-builder
 * reads from the environment (APPLE_API_KEY / APPLE_API_KEY_ID / APPLE_API_ISSUER, or APPLE_ID /
 * APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID). Nothing secret is stored in the repo.
 *
 * No shell: every tool runs with execFileSync and an argument list.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { e2eCodeInDir, shippedAppProblems } from './bundle-checks.mjs';
import { isArtifact, SUMS_FILE, writeChecksums } from './checksums.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const releaseDir = path.join(root, 'release');

function parseArch(argv) {
  const i = argv.indexOf('--arch');
  const arch = i >= 0 ? argv[i + 1] : process.arch;
  if (arch !== 'arm64' && arch !== 'x64') throw new Error(`unsupported arch: ${arch}`);
  return arch;
}

/** The electron-builder CLI arguments (exported for tests). */
export function builderArgs(arch, outDir, env = process.env) {
  const args = ['--mac', 'dmg', `--${arch}`, '--publish', 'never', `-c.directories.output=${outDir}`];
  const identity = env['ROZGAR_MAC_IDENTITY'];
  if (identity) {
    args.push(`-c.mac.identity=${identity}`);
    if (env['ROZGAR_MAC_NOTARIZE'] === '1') args.push('-c.mac.notarize=true');
  }
  return args;
}

// B4-X03: the shipped-bundle checks live in bundle-checks.mjs, shared with build/after-pack.cjs (which
// runs them on every electron-builder invocation). Re-exported here for make-test-build.mjs and tests.
export { E2E_BUNDLE_MARKERS, asarProblems, e2eCodeInDir, e2eMarkersIn, shippedAppProblems } from './bundle-checks.mjs';

/** `codesign -dv` details of a bundle (stderr). */
export function codesignDetails(app) {
  // codesign prints the details on stderr.
  const r = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=2', app], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`codesign -dv failed: ${r.stderr}`);
  return `${r.stdout}${r.stderr}`;
}

function main() {
  if (process.platform !== 'darwin') throw new Error('dist:mac builds on macOS only');
  const arch = parseArch(process.argv.slice(2));
  if (!existsSync(path.join(root, 'out', 'main', 'index.js'))) throw new Error('run `npm run build` first (out/main/index.js is missing)');
  // B4-B01: out/ may hold the e2e bundle (`npm run test:e2e` builds it); it is never packaged.
  const e2e = e2eCodeInDir(path.join(root, 'out', 'main'));
  if (e2e.length > 0) throw new Error(`out/main is the e2e bundle, not the production one (run \`npm run build\`):\n  ${e2e.join('\n  ')}`);
  const work = mkdtempSync(path.join(tmpdir(), 'rozgar-dist-'));
  try {
    const builder = path.join(root, 'node_modules', '.bin', 'electron-builder');
    execFileSync(builder, builderArgs(arch, work), { cwd: root, stdio: 'inherit' });

    const appDir = path.join(work, arch === 'arm64' ? 'mac-arm64' : 'mac', 'Rozgar.app');
    if (!existsSync(appDir)) throw new Error(`no app bundle at ${appDir}`);
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', appDir], { stdio: 'inherit' });
    const details = codesignDetails(appDir);
    if (!/flags=0x[0-9a-f]+\([^)]*runtime[^)]*\)/.test(details)) throw new Error(`the app is not signed with the hardened runtime:\n${details}`);
    console.log(`  • rozgar signature verified  ${/flags=\S+/.exec(details)?.[0] ?? ''}`);
    const integrity = shippedAppProblems(appDir);
    if (integrity.length > 0) throw new Error(`the app bundle fails the integrity checks:\n  ${integrity.join('\n  ')}`);
    console.log('  • rozgar bundle: only native binaries unpacked, no e2e code');

    mkdirSync(releaseDir, { recursive: true });
    // Old artifacts of this platform/arch would get a checksum they were never verified with.
    for (const n of readdirSync(releaseDir)) {
      if (n === SUMS_FILE || (isArtifact(n) && (n.includes(`-${arch}.`) || n === 'latest-mac.yml'))) unlinkSync(path.join(releaseDir, n));
    }
    const produced = readdirSync(work).filter(isArtifact);
    if (!produced.some((n) => n.endsWith('.dmg'))) throw new Error('electron-builder produced no .dmg');
    for (const n of produced) copyFileSync(path.join(work, n), path.join(releaseDir, n));
    for (const l of writeChecksums(releaseDir)) console.log(`  • ${l}`);
    console.log(`  • release artifacts in ${releaseDir}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main();
  } catch (err) {
    console.error(`dist:mac failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
