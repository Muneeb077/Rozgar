/**
 * Shipped-bundle checks (B4-B01 / B4-B08 / B4-X03), shared by `dist-mac.mjs`, `make-test-build.mjs`
 * and electron-builder's `afterPack` hook (`build/after-pack.cjs`), so every electron-builder run —
 * `npm run dist:mac`, `dist:win` or a direct `npx electron-builder` after `npm run test:e2e` — refuses
 * an app whose archive holds the e2e bundle or JavaScript outside the archive.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { listAsar, readAsarFile } from './asar.mjs';

/**
 * B4-B01: strings that only the e2e bundle (`electron-vite build --mode e2e`) contains: the seams
 * loader, its env var and its log line. The production main bundle has none of them.
 */
export const E2E_BUNDLE_MARKERS = ['ROZGAR_E2E_SEAMS', 'e2e-seams', 'loadE2eSeams', 'e2e seams loaded', 'ROZGAR_E2E_FDESETUP'];

/** The e2e markers found in `text` (a main-process bundle file). */
export const e2eMarkersIn = (text) => E2E_BUNDLE_MARKERS.filter((m) => text.includes(m));

/** Problems with a main bundle directory on disk (`out/main`): any `.js` holding e2e code. */
export function e2eCodeInDir(dir) {
  const problems = [];
  for (const rel of readdirSync(dir, { recursive: true }).map(String)) {
    if (!/\.[cm]?js$/.test(rel)) continue;
    const found = e2eMarkersIn(readFileSync(path.join(dir, rel), 'utf8'));
    if (found.length > 0) problems.push(`${rel}: e2e code (${found.join(', ')})`);
  }
  return problems;
}

/**
 * Integrity checks of a packed `app.asar` (any platform); returns the problems, empty when fine:
 * - only native `.node` binaries live outside the archive (`app.asar.unpacked`, both the header's
 *   `unpacked` entries and the files on disk), so all JavaScript is covered by asar integrity;
 * - the main bundle in the archive (`out/main/**`) contains no e2e seams code.
 */
export function asarProblems(asar) {
  if (!existsSync(asar)) return [`${path.basename(asar)}: missing (the app must be packed into an asar archive)`];
  const problems = [];
  const entries = listAsar(asar);
  for (const e of entries) if (e.unpacked && !e.path.endsWith('.node')) problems.push(`${e.path}: unpacked but not a native binary`);
  const unpackedDir = `${asar}.unpacked`;
  if (existsSync(unpackedDir)) {
    for (const rel of readdirSync(unpackedDir, { recursive: true }).map(String)) {
      const p = path.join(unpackedDir, rel);
      if (statSync(p).isFile() && !rel.endsWith('.node')) problems.push(`app.asar.unpacked/${rel}: not a native binary`);
    }
  }
  if (!entries.some((e) => e.path === 'out/main/index.js')) problems.push('out/main/index.js: missing from the archive');
  for (const e of entries) {
    if (!e.path.startsWith('out/main/') || !/\.[cm]?js$/.test(e.path)) continue;
    const found = e2eMarkersIn(readAsarFile(asar, e.path).toString('utf8'));
    if (found.length > 0) problems.push(`${e.path}: e2e code in the shipped bundle (${found.join(', ')})`);
  }
  return problems;
}

/** {@link asarProblems} of a built macOS `.app`. */
export function shippedAppProblems(appDir) {
  return asarProblems(path.join(appDir, 'Contents', 'Resources', 'app.asar'));
}
