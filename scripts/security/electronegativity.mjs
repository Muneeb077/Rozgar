#!/usr/bin/env node
/**
 * `npm run security:scan` (SECURITY §5 "Electron security scan", M4-3): Electronegativity on
 *
 * - `src`: the TypeScript sources, and
 * - `out`: the built app (`npm run build`), copied to a temp dir and down-levelled to ES2020 with
 *   esbuild first, because Electronegativity 1.10.3's scope analyser cannot parse ES2022 class
 *   private fields (it would skip out/main/index.js and report false "missing" global checks).
 *
 * Offline: each scan runs in a child Node with the e2e net guard preloaded (every non-loopback
 * socket and DNS query refused and recorded). Electronegativity's own phone-home (its translations
 * file) is refused and tolerated; any other attempt fails the scan. The "available security fixes"
 * check, which downloads Electron's release list, is excluded.
 *
 * Fails (exit 1) on: a finding not in `security/electronegativity-allow.json`, an allowlist entry that
 * covers fewer findings than its `count` (stale), a file the scanner could not parse, an unexpected
 * network attempt.
 *
 * Allowlist entries are counted (B4-B02): `{ check, target, file, match, count, reason }` covers at most
 * `count` findings with that check in that file whose source line contains `match`; one more finding of
 * the same shape is new and fails. The reviewed anchor is the source location: the `src` target (each
 * TypeScript file on its own) is the primary gate; the `out` target is gated too, with exact counts per
 * bundle file, because in it all of main is `main/index.js` and only it sees the built CSP meta tag.
 *
 * The scanner is not an app dependency: it has its own exactly pinned, integrity-locked install in
 * `security/electronegativity/` (package.json + package-lock.json), installed on first use with
 * `npm ci --ignore-scripts` (npm registry only; no install script of its ~400 packages ever runs, e.g.
 * es5-ext's postinstall). That keeps its old toolchain (eslint 7, TypeScript 4.2, tar 4) out of the
 * app's dependency tree, its lockfile and tests/security/supply-chain.test.ts.
 *
 *   node scripts/security/electronegativity.mjs [--json report.json]
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applyScanAllowlist, unexpectedNetAttempts, validateScanAllowlist } from './lib.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const GUARD = path.join(root, 'tests', 'e2e', 'net-guard', 'preload.cjs');
const RUNNER = path.join(import.meta.dirname, 'electronegativity-run.mjs');
const ALLOW_FILE = path.join(root, 'security', 'electronegativity-allow.json');
const TOOL_DIR = path.join(root, 'security', 'electronegativity');
export const SCANNER_VERSION = '1.10.3';

/** Installs the pinned scanner from its lockfile when missing or not the pinned version. */
function ensureScanner() {
  const installed = path.join(TOOL_DIR, 'node_modules', '@doyensec', 'electronegativity', 'package.json');
  const version = existsSync(installed) ? JSON.parse(readFileSync(installed, 'utf8')).version : null;
  if (version === SCANNER_VERSION) return;
  console.log(`security:scan: installing Electronegativity ${SCANNER_VERSION} from security/electronegativity/package-lock.json (npm ci --ignore-scripts)`);
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  execFileSync(npm, ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', TOOL_DIR], { cwd: root, stdio: 'inherit' });
  const now = JSON.parse(readFileSync(installed, 'utf8')).version;
  if (now !== SCANNER_VERSION) throw new Error(`Electronegativity ${now} installed, ${SCANNER_VERSION} expected`);
}

const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

/** Copies `out/` and rewrites every script in it as ES2020 (same semantics, older syntax). */
async function downLevel(outDir, dest) {
  const { transform } = await import('esbuild');
  cpSync(outDir, dest, { recursive: true });
  for (const f of walk(dest).filter((x) => /\.(m?js|cjs)$/.test(x))) {
    const r = await transform(readFileSync(f, 'utf8'), { loader: 'js', target: 'es2020', charset: 'utf8', legalComments: 'none' });
    writeFileSync(f, r.code);
  }
}

function scan(target, input, electronVersion, work) {
  const out = path.join(work, `${target}.json`);
  const netLog = path.join(work, `${target}-net.jsonl`);
  writeFileSync(netLog, '');
  const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', LANG: 'en-US', ROZGAR_E2E_NET_LOG: netLog, ROZGAR_E2E_NET_PROXY: 'http://127.0.0.1:9' };
  execFileSync(process.execPath, ['--require', GUARD, RUNNER, input, electronVersion, out], { cwd: root, env, stdio: ['ignore', 'ignore', 'inherit'], timeout: 600_000 });
  const result = JSON.parse(readFileSync(out, 'utf8'));
  const net = readFileSync(netLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  // The source line of each finding, for allowlist matching (line numbers move; code mostly does not).
  const lines = new Map();
  const code = (file, line) => {
    const abs = path.join(input, file);
    if (!lines.has(abs)) lines.set(abs, existsSync(abs) ? readFileSync(abs, 'utf8').split('\n') : []);
    return (lines.get(abs)[Math.max(0, line - 1)] ?? '').trim().slice(0, 300);
  };
  const findings = result.issues.map((i) => ({ target, ...i, code: i.sample ?? code(i.file, i.line) }));
  return { findings, errors: result.errors, net, checks: result.checks };
}

export async function main(argv = process.argv.slice(2)) {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const electronVersion = String(pkg.devDependencies.electron).replace(/^[^\d]*/, '');
  const allow = JSON.parse(readFileSync(ALLOW_FILE, 'utf8'));
  const problems = validateScanAllowlist(allow);
  if (problems.length) {
    console.error(`security:scan: ${ALLOW_FILE} is invalid:\n  ${problems.join('\n  ')}`);
    return 1;
  }
  const outDir = path.join(root, 'out');
  if (!existsSync(path.join(outDir, 'main', 'index.js'))) {
    console.error('security:scan: out/ is missing; run `npm run build` first (the npm script does).');
    return 1;
  }
  ensureScanner();
  const work = mkdtempSync(path.join(tmpdir(), 'rozgar-scan-'));
  try {
    const built = path.join(work, 'out');
    await downLevel(outDir, built);
    const runs = [scan('src', path.join(root, 'src'), electronVersion, work), scan('out', built, electronVersion, work)];
    const findings = runs.flatMap((r) => r.findings);
    const parseErrors = runs.flatMap((r) => r.errors.filter((e) => !e.tolerable));
    const net = unexpectedNetAttempts(runs.flatMap((r) => r.net));
    const blocked = runs.reduce((n, r) => n + r.net.length, 0) - net.length;
    const { allowed, fresh, stale } = applyScanAllowlist(findings, allow.entries);

    const jsonAt = argv.indexOf('--json');
    if (jsonAt !== -1 && argv[jsonAt + 1]) writeFileSync(argv[jsonAt + 1], JSON.stringify({ electronVersion, findings, allowed, fresh, stale, parseErrors, net }, null, 2));

    console.log(`Electronegativity (Electron ${electronVersion}): ${runs.map((r, i) => `${i === 0 ? 'src' : 'out'} ${r.checks.global}+${r.checks.atomic} checks`).join(', ')}`);
    console.log(`  findings: ${findings.length}, allowlisted: ${allowed.length}, new: ${fresh.length}, stale allowlist entries: ${stale.length}`);
    console.log(`  offline: ${blocked} attempt(s) by the scanner to its translations host refused by the net guard; unexpected attempts: ${net.length}`);
    for (const f of allowed) console.log(`  allowed  ${f.target}:${f.file}:${f.line} ${f.check} [${f.severity}/${f.confidence}]`);
    for (const f of fresh) console.error(`  NEW      ${f.target}:${f.file}:${f.line} ${f.check} [${f.severity}/${f.confidence}] ${f.description}\n           ${f.code}`);
    for (const e of stale) console.error(`  STALE    allowlist entry ${e.target}:${e.file} ${e.check} "${e.match}" covers ${e.count ?? 1} finding(s) but ${e.found} found: remove it or correct its count after review`);
    for (const e of parseErrors) console.error(`  PARSE    ${e.file}: ${e.message}`);
    for (const a of net) console.error(`  NETWORK  ${a.kind} ${a.target}`);
    const ok = fresh.length === 0 && stale.length === 0 && parseErrors.length === 0 && net.length === 0;
    console.log(ok ? 'security:scan passed' : 'security:scan FAILED');
    return ok ? 0 : 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('electronegativity.mjs')) {
  process.exitCode = await main();
}
