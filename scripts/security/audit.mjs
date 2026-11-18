#!/usr/bin/env node
/**
 * `npm run security:audit` (SECURITY §5 "npm audit", §4.10, M4-3). The only Rozgar script that
 * reaches the network (the npm registry, through `npm audit`); it is not part of `test:security`.
 *
 * 1. Gate: `npm audit --omit=dev --audit-level=moderate` — the production dependencies.
 * 2. Gate: development dependencies that are **bundled into the shipped app** (electron-vite bundles
 *    every package the sources import, e.g. react, exceljs, the Anthropic SDK), found by scanning the
 *    import specifiers in src/ and walking `npm ls --all` from them. A moderate+ advisory on any package
 *    they pull in fails like a production one. The same gate covers the **Electron runtime**
 *    (`RUNTIME_PACKAGES`, B4-B03): a devDependency for electron-builder, but its binary ships, so an
 *    advisory against the pinned `electron` fails it (its install-time npm deps stay report-only).
 * 3. Report only: every other development dependency (build and test tooling that never ships).
 *
 * A gate failure can be accepted only through `security/audit-allow.json` entries
 * `{ id: "GHSA-…", package?, reason, expires: "YYYY-MM-DD" }`; an expired entry fails the gate.
 *
 *   node scripts/security/audit.mjs [--report-file report.json]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { affectsShipped, auditAdvisories, evaluateAudit, importedPackages, isoDay, reachablePackages, validateAllowlist } from './lib.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const ALLOW_FILE = path.join(root, 'security', 'audit-allow.json');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

/** `npm audit` exits non-zero when it finds something; its JSON is on stdout either way. */
function npmJson(args) {
  try {
    return JSON.parse(execFileSync(npm, args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));
  } catch (err) {
    if (err && typeof err.stdout === 'string' && err.stdout.trim().startsWith('{')) return JSON.parse(err.stdout);
    throw err;
  }
}

/** Development dependencies imported by src/ (so bundled into out/ by electron-vite). */
export function shippedDevDependencies(pkg, srcDir) {
  const dev = new Set(Object.keys(pkg.devDependencies ?? {}));
  const seen = new Set();
  const walk = (d) => {
    for (const e of readdirSync(d)) {
      const p = path.join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(tsx?|mjs|cjs|js)$/.test(e)) for (const n of importedPackages(readFileSync(p, 'utf8'))) seen.add(n);
    }
  };
  walk(srcDir);
  // B4-B03: `electron` is a devDependency only because electron-builder wants it there; its binary is
  // the runtime every user runs, so an advisory against it gates like a production one.
  for (const n of RUNTIME_PACKAGES) if (dev.has(n)) seen.add(n);
  return [...seen].filter((n) => dev.has(n)).sort();
}

/**
 * Packages shipped as the app's runtime binary rather than bundled as code. Their own npm dependencies
 * (`@electron/get`, `extract-zip`, `@types/node`) only download the binary at install time and never
 * ship, so they are gated as leaves: the package itself, not its dependency tree (that stays in the
 * report-only tooling section).
 */
export const RUNTIME_PACKAGES = ['electron'];

function print(title, rows) {
  console.log(`  ${title}: ${rows.length}`);
  for (const a of rows) console.log(`    ${a.severity.padEnd(8)} ${a.id} ${a.package} ${a.range} — ${a.title}${a.reason ? `\n             allowlisted until ${a.expires}: ${a.reason}` : ''}`);
}

export function main(argv = process.argv.slice(2)) {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const allow = JSON.parse(readFileSync(ALLOW_FILE, 'utf8'));
  const problems = validateAllowlist(allow, ['id', 'expires']);
  if (problems.length) {
    console.error(`security:audit: ${ALLOW_FILE} is invalid:\n  ${problems.join('\n  ')}`);
    return 1;
  }
  const today = isoDay(new Date());

  // 1. Production dependencies (the documented gate command, JSON for the allowlist).
  const prodReport = npmJson(['audit', '--omit=dev', '--audit-level=moderate', '--json']);
  const prod = evaluateAudit(auditAdvisories(prodReport), allow.entries, { level: 'moderate', today });

  // 2 + 3. Everything, split into "bundled into the app" and "tooling only".
  const fullReport = npmJson(['audit', '--json']);
  const tree = npmJson(['ls', '--all', '--json']);
  const shippedRoots = shippedDevDependencies(pkg, path.join(root, 'src'));
  const shipped = reachablePackages(tree, shippedRoots, { leaves: RUNTIME_PACKAGES });
  const all = auditAdvisories(fullReport);
  const prodIds = new Set(auditAdvisories(prodReport).map((a) => `${a.id} ${a.package}`));
  const versionsOf = (a) =>
    a.nodes.flatMap((n) => {
      const f = path.join(root, n, 'package.json');
      return existsSync(f) ? [String(JSON.parse(readFileSync(f, 'utf8')).version)] : [];
    });
  const isShipped = (a) => affectsShipped(a, versionsOf(a), shipped);
  const bundledAdvisories = all.filter((a) => isShipped(a) && !prodIds.has(`${a.id} ${a.package}`));
  const bundled = evaluateAudit(bundledAdvisories, allow.entries, { level: 'moderate', today });
  const tooling = all.filter((a) => !isShipped(a) && !prodIds.has(`${a.id} ${a.package}`));

  console.log(`npm audit (${today})`);
  console.log(`1. production dependencies (npm audit --omit=dev --audit-level=moderate): ${prodReport.metadata?.vulnerabilities?.total ?? 0} vulnerable package(s)`);
  print('blocking', prod.blocking);
  print('allowlisted', prod.covered);
  console.log(`2. development dependencies shipped in the app: bundled code and the Electron runtime (${shippedRoots.join(', ')}; ${shipped.size} installed packages)`);
  print('blocking', bundled.blocking);
  print('allowlisted', bundled.covered);
  console.log('3. development tooling, report only (never shipped)');
  print('advisories', tooling);
  // The Electronegativity install has its own lockfile (security/electronegativity); audited from it.
  const scanner = auditAdvisories(npmJson(['audit', '--json', '--package-lock-only', '--prefix', path.join(root, 'security', 'electronegativity')]));
  console.log('4. security scanner install (security/electronegativity, npm ci --ignore-scripts), report only (never shipped)');
  print('advisories', scanner);

  const expired = [...new Set([...prod.expired, ...bundled.expired])];
  for (const e of expired) console.error(`  EXPIRED allowlist entry ${e.id} (${e.package ?? 'any package'}) expired ${e.expires}: re-review or remove it`);
  const used = new Set([...prod.covered, ...bundled.covered].map((a) => a.id));
  for (const e of allow.entries.filter((x) => !used.has(x.id) && !expired.includes(x))) console.log(`  note: allowlist entry ${e.id} matches no current advisory (it can be removed)`);

  const at = argv.indexOf('--report-file');
  if (at !== -1 && argv[at + 1]) writeFileSync(argv[at + 1], JSON.stringify({ today, prod, bundled, shippedRoots, tooling, scanner }, null, 2));
  const ok = prod.ok && bundled.ok;
  console.log(ok ? 'security:audit passed' : 'security:audit FAILED');
  return ok ? 0 : 1;
}

if (process.argv[1]?.endsWith('audit.mjs')) process.exitCode = main();
