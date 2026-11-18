/**
 * M4-3: the gates behind `npm run security:scan` (Electronegativity) and `npm run security:audit`
 * (npm audit): allowlist matching and expiry, the "bundled into the app" split, the reviewed
 * allowlist files, and that the scanner can only run offline. No network: npm audit is never run here.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..', '..');
const script = (f: string) => join(root, 'scripts', 'security', f);

interface Finding {
  target: string;
  check: string;
  file: string;
  line?: number;
  code?: string;
}
interface ScanEntry {
  check: string;
  target: string;
  file: string;
  match: string;
  count?: number;
  reason: string;
}
interface Advisory {
  id: string;
  package: string;
  severity: string;
  title: string;
  range: string;
  nodes: string[];
}
interface AuditEntry {
  id: string;
  package?: string;
  reason: string;
  expires: string;
}
interface Lib {
  SCANNER_PHONE_HOME_HOSTS: string[];
  isoDay: (d: Date) => string;
  validateAllowlist: (json: unknown, required: string[]) => string[];
  validateScanAllowlist: (json: unknown) => string[];
  applyScanAllowlist: (f: Finding[], e: ScanEntry[]) => { allowed: Finding[]; fresh: Finding[]; stale: ScanEntry[] };
  unexpectedNetAttempts: (r: { kind: string; target: string }[]) => { kind: string; target: string }[];
  auditAdvisories: (report: unknown) => Advisory[];
  evaluateAudit: (a: Advisory[], e: AuditEntry[], o: { level?: string; today: string }) => { blocking: Advisory[]; covered: Advisory[]; expired: AuditEntry[]; ok: boolean };
  importedPackages: (source: string) => Set<string>;
  reachablePackages: (tree: unknown, roots: string[], opts?: { leaves?: string[] }) => Set<string>;
  affectsShipped: (a: Advisory, versions: string[], shipped: Set<string>) => boolean;
}
const lib = async () => (await import(pathToFileURL(script('lib.mjs')).href)) as Lib;

const adv = (id: string, pkg: string, severity = 'moderate'): Advisory => ({ id, package: pkg, severity, title: 't', range: '<1', nodes: [`node_modules/${pkg}`] });

describe('Electronegativity allowlist matching', () => {
  it('matches on check + target + file + source substring; unmatched findings are new; unused entries are stale', async () => {
    const { applyScanAllowlist } = await lib();
    const entries: ScanEntry[] = [
      { check: 'OPEN_EXTERNAL_JS_CHECK', target: 'src', file: 'main/a.ts', match: 'deps.openExternal(url)', reason: 'validated opener, see tests' },
      { check: 'PRELOAD_JS_CHECK', target: 'src', file: 'main/index.ts', match: 'preload:', reason: 'typed bridge only, see tests' },
    ];
    const r = applyScanAllowlist(
      [
        { target: 'src', check: 'OPEN_EXTERNAL_JS_CHECK', file: 'main/a.ts', code: 'await deps.openExternal(url);' },
        { target: 'out', check: 'OPEN_EXTERNAL_JS_CHECK', file: 'main/a.ts', code: 'await deps.openExternal(url);' },
        { target: 'src', check: 'OPEN_EXTERNAL_JS_CHECK', file: 'main/b.ts', code: 'await deps.openExternal(url);' },
        { target: 'src', check: 'NODE_INTEGRATION_JS_CHECK', file: 'main/a.ts', code: 'nodeIntegration: true' },
      ],
      entries,
    );
    expect(r.allowed).toHaveLength(1);
    expect(r.fresh.map((f) => `${f.target}:${f.file}:${f.check}`)).toEqual(['out:main/a.ts:OPEN_EXTERNAL_JS_CHECK', 'src:main/b.ts:OPEN_EXTERNAL_JS_CHECK', 'src:main/a.ts:NODE_INTEGRATION_JS_CHECK']);
    expect(r.stale.map((e) => e.check)).toEqual(['PRELOAD_JS_CHECK']);
  });

  it('B4-B02: entries are counted; the scan allowlist needs a count per entry and no duplicate shapes', async () => {
    const { applyScanAllowlist, validateScanAllowlist } = await lib();
    const e = { check: 'OPEN_EXTERNAL_JS_CHECK', target: 'out', file: 'main/index.js', match: 'await deps.openExternal(url);', count: 2, reason: 'two reviewed call sites, see tests' };
    const f = (line: number) => ({ target: 'out', check: e.check, file: e.file, line, code: e.match });
    expect(applyScanAllowlist([f(1), f(2)], [e])).toMatchObject({ fresh: [], stale: [] });
    expect(applyScanAllowlist([f(1), f(2), f(3)], [e]).fresh.map((x) => x.line)).toEqual([3]);
    expect(applyScanAllowlist([f(1)], [e]).stale).toEqual([expect.objectContaining({ found: 1 })]);
    expect(applyScanAllowlist([], [e]).stale).toEqual([expect.objectContaining({ found: 0 })]);
    // No count → covers exactly one finding.
    const { count: _c, ...one } = e;
    void _c;
    expect(applyScanAllowlist([f(1), f(2)], [one]).fresh).toHaveLength(1);
    expect(validateScanAllowlist({ entries: [e] })).toEqual([]);
    expect(validateScanAllowlist({ entries: [one] }).join()).toMatch(/count/);
    expect(validateScanAllowlist({ entries: [{ ...e, count: 0 }] }).join()).toMatch(/count/);
    expect(validateScanAllowlist({ entries: [{ ...e, count: 1.5 }] }).join()).toMatch(/count/);
    expect(validateScanAllowlist({ entries: [{ ...e, target: 'other' }] }).join()).toMatch(/target/);
    expect(validateScanAllowlist({ entries: [e, { ...e, count: 1 }] }).join()).toMatch(/duplicates/);
  });

  it('only the scanner’s own translation host is a tolerated (refused) network attempt', async () => {
    const { unexpectedNetAttempts, SCANNER_PHONE_HOME_HOSTS } = await lib();
    expect(SCANNER_PHONE_HOME_HOSTS).toEqual(['electronegativity-i18n.s3.us-west-2.amazonaws.com']);
    const rec = (target: string) => ({ kind: 'tcp', target });
    expect(unexpectedNetAttempts([rec('electronegativity-i18n.s3.us-west-2.amazonaws.com:443'), rec('raw.githubusercontent.com:443'), rec('electronegativity-i18n.s3.us-west-2.amazonaws.com.evil.example:443')]).map((r) => r.target)).toEqual([
      'raw.githubusercontent.com:443',
      'electronegativity-i18n.s3.us-west-2.amazonaws.com.evil.example:443',
    ]);
  });

  it('the reviewed allowlist is well-formed: every entry has a real reason, a known check and target, an existing file', async () => {
    const { validateAllowlist, validateScanAllowlist } = await lib();
    const allow = JSON.parse(readFileSync(join(root, 'security', 'electronegativity-allow.json'), 'utf8')) as { entries: ScanEntry[] };
    expect(validateAllowlist(allow, ['check', 'target', 'file', 'match'])).toEqual([]);
    expect(validateScanAllowlist(allow)).toEqual([]);
    const keys = new Set<string>();
    for (const e of allow.entries) {
      expect(['src', 'out']).toContain(e.target);
      expect(e.check).toMatch(/^[A-Z_]+_CHECK$/);
      // Never allowlisted: the checks for the hardening flags themselves (SECURITY §4.4).
      expect(e.check).not.toMatch(/NODE_INTEGRATION|CONTEXT_ISOLATION|SANDBOX|WEB_SECURITY|INSECURE_CONTENT|EXPERIMENTAL_FEATURES|BLINK_FEATURES|REMOTE_MODULE|CERTIFICATE|SECURITY_WARNINGS|HTTP_RESOURCES|PERMISSION_REQUEST|LIMIT_NAVIGATION|DANGEROUS_FUNCTIONS|PROTOCOL_HANDLER/);
      if (e.target === 'src') expect(existsSync(join(root, 'src', e.file)), e.file).toBe(true);
      if (e.target === 'src') expect(readFileSync(join(root, 'src', e.file), 'utf8'), e.match).toContain(e.match);
      const k = `${e.target} ${e.check} ${e.file} ${e.match}`;
      expect(keys.has(k), k).toBe(false);
      keys.add(k);
    }
  });

  it('the runner refuses to scan without the net guard loaded (offline by construction)', () => {
    const r = spawnSync(process.execPath, [script('electronegativity-run.mjs'), join(root, 'src'), '45.3.0', join(root, 'never-written.json')], { encoding: 'utf8', timeout: 30_000, env: { PATH: process.env['PATH'] ?? '' } });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/net guard is not loaded/);
    expect(existsSync(join(root, 'never-written.json'))).toBe(false);
  });

  it('the scanner is pinned exactly in its own integrity-locked install, outside the app tree, installed without scripts', () => {
    const tool = JSON.parse(readFileSync(join(root, 'security', 'electronegativity', 'package.json'), 'utf8')) as { private: boolean; dependencies: Record<string, string> };
    expect(tool.private).toBe(true);
    expect(tool.dependencies).toEqual({ '@doyensec/electronegativity': '1.10.3' });
    const lock = JSON.parse(readFileSync(join(root, 'security', 'electronegativity', 'package-lock.json'), 'utf8')) as {
      lockfileVersion: number;
      packages: Record<string, { version?: string; resolved?: string; integrity?: string; dependencies?: Record<string, string> }>;
    };
    expect(lock.lockfileVersion).toBe(3);
    expect(lock.packages['']!.dependencies).toEqual(tool.dependencies);
    expect(lock.packages['node_modules/@doyensec/electronegativity']!.version).toBe('1.10.3');
    for (const [name, p] of Object.entries(lock.packages)) {
      if (name === '') continue;
      expect(p.resolved, name).toMatch(/^https:\/\/registry\.npmjs\.org\//);
      expect(p.integrity, name).toMatch(/^sha512-/);
    }
    // Not an app dependency: its ~400 packages never enter the app's lockfile or bundle.
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    expect({ ...pkg.dependencies, ...pkg.devDependencies }['@doyensec/electronegativity']).toBeUndefined();
    expect(readFileSync(join(root, 'package-lock.json'), 'utf8')).not.toContain('@doyensec/electronegativity');
    const s = readFileSync(script('electronegativity.mjs'), 'utf8');
    expect(s).toMatch(/\['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', TOOL_DIR\]/);
    expect(s).toMatch(/export const SCANNER_VERSION = '1\.10\.3';/);
  });

  it('the scan script runs each scan under the e2e net guard and excludes the release-list download check', () => {
    const s = readFileSync(script('electronegativity.mjs'), 'utf8');
    expect(s).toMatch(/'tests', 'e2e', 'net-guard', 'preload\.cjs'/);
    expect(s).toMatch(/\['--require', GUARD, RUNNER/);
    expect(readFileSync(script('electronegativity-run.mjs'), 'utf8')).toMatch(/excludeFromScan: \['AvailableSecurityFixesGlobalCheck'\]/);
  });
});

describe('npm audit gate', () => {
  it('reads advisories (GHSA id from the URL) and skips packages that are vulnerable only through others', async () => {
    const { auditAdvisories } = await lib();
    const report = {
      vulnerabilities: {
        uuid: { severity: 'moderate', nodes: ['node_modules/uuid'], via: [{ source: 1119441, url: 'https://github.com/advisories/GHSA-w5hq-g745-h8pq', severity: 'moderate', title: 'uuid', range: '<11.1.1' }] },
        exceljs: { severity: 'moderate', nodes: ['node_modules/exceljs'], via: ['uuid'] },
      },
    };
    expect(auditAdvisories(report).map((a) => `${a.id} ${a.package}`)).toEqual(['GHSA-w5hq-g745-h8pq uuid']);
  });

  it('blocks moderate and above unless allowlisted; low passes; an expired entry fails on its own', async () => {
    const { evaluateAudit } = await lib();
    const a = [adv('GHSA-aaaa', 'x'), adv('GHSA-bbbb', 'y', 'high'), adv('GHSA-cccc', 'z', 'low')];
    const allow = [{ id: 'GHSA-aaaa', package: 'x', reason: 'reviewed, not reachable', expires: '2027-01-01' }];
    let r = evaluateAudit(a, allow, { today: '2026-11-17' });
    expect(r.blocking.map((x) => x.id)).toEqual(['GHSA-bbbb']);
    expect(r.covered.map((x) => x.id)).toEqual(['GHSA-aaaa']);
    expect(r.ok).toBe(false);
    r = evaluateAudit([a[0]!], allow, { today: '2027-01-01' });
    expect(r.ok).toBe(true);
    r = evaluateAudit([a[0]!], allow, { today: '2027-01-02' });
    expect(r.expired).toHaveLength(1);
    expect(r.blocking.map((x) => x.id)).toEqual(['GHSA-aaaa']);
    expect(r.ok).toBe(false);
    // An expired entry fails even when its advisory is gone.
    expect(evaluateAudit([], allow, { today: '2027-02-01' }).ok).toBe(false);
    // A malformed expiry counts as expired; a package-bound entry does not cover another package.
    expect(evaluateAudit([], [{ id: 'GHSA-aaaa', reason: 'x', expires: 'soon' }], { today: '2026-11-17' }).ok).toBe(false);
    expect(evaluateAudit([adv('GHSA-aaaa', 'other')], allow, { today: '2026-11-17' }).blocking).toHaveLength(1);
  });

  it('B4-B03: the Electron runtime is gated as shipped (a leaf: its install-time npm deps are not); evaluateAudit blocks it', async () => {
    const { reachablePackages, affectsShipped, evaluateAudit } = await lib();
    const audit = (await import(pathToFileURL(script('audit.mjs')).href)) as { RUNTIME_PACKAGES: string[]; shippedDevDependencies: (pkg: unknown, src: string) => string[] };
    expect(audit.RUNTIME_PACKAGES).toEqual(['electron']);
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { devDependencies: Record<string, string> };
    const roots = audit.shippedDevDependencies(pkg, join(root, 'src'));
    expect(roots).toContain('electron');
    const tree = {
      dependencies: {
        electron: { version: '45.3.0', dependencies: { '@electron/get': { version: '5.0.0', dependencies: { got: { version: '11.8.6' } } } } },
        react: { version: '19.3.1' },
      },
    };
    const shipped = reachablePackages(tree, roots, { leaves: audit.RUNTIME_PACKAGES });
    expect(affectsShipped(adv('GHSA-elec', 'electron'), ['45.3.0'], shipped)).toBe(true);
    expect(affectsShipped(adv('GHSA-elec', 'electron'), ['44.0.0'], shipped)).toBe(false);
    expect(affectsShipped(adv('GHSA-get', '@electron/get'), ['5.0.0'], shipped)).toBe(false);
    expect(affectsShipped(adv('GHSA-got', 'got'), ['11.8.6'], shipped)).toBe(false);
    // Without `leaves`, the walk still descends (old behaviour for bundled libraries).
    expect(reachablePackages(tree, ['electron']).has('got@11.8.6')).toBe(true);
    expect(evaluateAudit([adv('GHSA-elec', 'electron', 'high')], [], { today: '2026-11-18' }).ok).toBe(false);
  });

  it('finds the packages the sources import (bundled dev dependencies) and what they pull in, by version', async () => {
    const { importedPackages, reachablePackages, affectsShipped } = await lib();
    const names = importedPackages(
      "import x from 'react';\nimport { a } from '@anthropic-ai/sdk/helpers/zod';\nimport fs from 'node:fs';\nimport './local';\nconst e = await import('exceljs');\nrequire('pdfjs-dist/legacy/build/pdf.mjs');\nimport type { T } from 'zod';",
    );
    expect([...names].sort()).toEqual(['@anthropic-ai/sdk', 'exceljs', 'pdfjs-dist', 'react', 'zod']);
    const tree = {
      dependencies: {
        exceljs: { version: '4.4.0', dependencies: { uuid: { version: '8.3.2' }, archiver: { version: '5.3.2', dependencies: { minimatch: { version: '5.1.9' } } } } },
        eslint: { version: '10.0.0', dependencies: { minimatch: { version: '10.2.6' } } },
      },
    };
    const shipped = reachablePackages(tree, ['exceljs']);
    expect([...shipped].sort()).toEqual(['archiver@5.3.2', 'exceljs@4.4.0', 'minimatch@5.1.9', 'uuid@8.3.2']);
    expect(affectsShipped(adv('G1', 'uuid'), ['8.3.2'], shipped)).toBe(true);
    // The vulnerable minimatch is eslint's 10.x copy, not the one exceljs ships.
    expect(affectsShipped(adv('G2', 'minimatch'), ['10.2.6'], shipped)).toBe(false);
    expect(affectsShipped(adv('G3', 'minimatch'), [], shipped)).toBe(true);
  });

  it('the reviewed audit allowlist is well-formed and not expired', async () => {
    const { validateAllowlist, isoDay } = await lib();
    const allow = JSON.parse(readFileSync(join(root, 'security', 'audit-allow.json'), 'utf8')) as { entries: AuditEntry[] };
    expect(validateAllowlist(allow, ['id', 'expires'])).toEqual([]);
    for (const e of allow.entries) {
      expect(e.id).toMatch(/^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/);
      expect(e.expires).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(e.expires >= isoDay(new Date()), `${e.id} expired ${e.expires}: re-review it`).toBe(true);
      // At most a year ahead: every acceptance is re-reviewed.
      expect(Date.parse(e.expires) - Date.now()).toBeLessThan(366 * 24 * 3600 * 1000);
    }
  });

  it('the audit gate runs npm audit --omit=dev --audit-level=moderate and nothing in test:security calls it', () => {
    const s = readFileSync(script('audit.mjs'), 'utf8');
    expect(s).toMatch(/\['audit', '--omit=dev', '--audit-level=moderate', '--json'\]/);
    const testFiles = spawnSync('grep', ['-rlE', "npm(\\.cmd)?'?,? *\\[?'?audit|security:audit", join(root, 'tests')], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean);
    expect(testFiles.filter((f) => !f.endsWith('security-scripts.test.ts') && !f.endsWith('ci-workflow.test.ts'))).toEqual([]);
  });
});
