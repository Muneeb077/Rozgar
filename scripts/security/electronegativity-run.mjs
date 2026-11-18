/**
 * Child process of `scripts/security/electronegativity.mjs`: runs Electronegativity's programmatic
 * runner on one input and writes `{ issues, errors, checks }` as JSON. Always started with the net
 * guard preloaded (`tests/e2e/net-guard/preload.cjs`), which refuses every non-loopback connection;
 * it refuses to run when the guard is not active.
 *
 *   node --require tests/e2e/net-guard/preload.cjs scripts/security/electronegativity-run.mjs <input> <electronVersion> <out.json>
 */
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

if (!globalThis[Symbol.for('rozgar.e2e.netGuard')]) {
  console.error('electronegativity-run: the net guard is not loaded; refusing to run (the scan must be offline).');
  process.exit(2);
}

const [input, electronVersion, outFile] = process.argv.slice(2);
// The scanner lives in its own lockfile-pinned install (security/electronegativity), not the app tree.
const toolPkg = new URL('../../security/electronegativity/package.json', import.meta.url);
const run = createRequire(toolPkg)('@doyensec/electronegativity');

const result = await run({
  input,
  isRelative: true,
  electronVersionOverride: electronVersion,
  // Downloads Electron's release list from GitHub; the Electron version is pinned in package.json and
  // kept current by `npm audit` / the dependency schedule instead (SECURITY §4.4, §4.10).
  excludeFromScan: ['AvailableSecurityFixesGlobalCheck'],
  customScan: [],
  severitySet: undefined,
  confidenceSet: undefined,
});

const issues = result.issues.map((i) => ({
  check: i.id,
  file: i.file,
  line: i.location?.line ?? 0,
  column: i.location?.column ?? 0,
  severity: typeof i.severity?.name === 'string' ? i.severity.name : String(i.severity?.format?.() ?? ''),
  confidence: typeof i.confidence?.name === 'string' ? i.confidence.name : String(i.confidence?.format?.() ?? ''),
  manualReview: i.manualReview === true,
  description: String(i.description ?? ''),
  sample: typeof i.sample === 'string' ? i.sample : undefined,
}));
writeFileSync(outFile, JSON.stringify({ checks: { global: result.globalChecks, atomic: result.atomicChecks }, issues, errors: result.errors }, null, 2));
