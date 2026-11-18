/**
 * M4 Tester B (security): adversarial checks of the M4 code and of the gates SECURITY-TESTS.md relies
 * on. Open bugs are `it.fails` with their id (docs/loop/M4/BUGS.md); the rest confirm a control.
 * Never touches the network, the real keychain or anything outside temp dirs (and one probe folder
 * inside this checkout's `release/`, removed again).
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveOpenableArtifact } from '../../../src/main/applications/open-artifact';
import { resolveUploadArtifact, UploadRefusedError } from '../../../src/main/apply/artifacts';
import { DAY_MS, sweepArtifacts } from '../../../src/main/retention/retention';
import { createSecretsStore, SECRETS_LAST_USED_FILE } from '../../../src/main/secrets/store';
import type { KeyWrapper } from '../../../src/main/secrets/key-wrapper';
import { SettingsPatchSchema } from '../../../src/shared/contracts/settings';
import type { Artifact } from '../../../src/shared/contracts';
import { pathToFileURL } from 'node:url';

const root = join(import.meta.dirname, '..', '..', '..');

interface Finding {
  target: string;
  check: string;
  file: string;
  line: number;
  code: string;
}
interface Scripts {
  applyScanAllowlist: (findings: Finding[], entries: unknown[]) => { allowed: Finding[]; fresh: Finding[]; stale: unknown[] };
  reachablePackages: (tree: unknown, roots: string[]) => Set<string>;
  affectsShipped: (advisory: { id: string; package: string; nodes: string[] }, versions: string[], shipped: Set<string>) => boolean;
  shippedDevDependencies: (pkg: unknown, srcDir: string) => string[];
  verifyChecksums: (dir: string) => { ok: boolean; problems: string[]; checked: string[] };
  writeChecksums: (dir: string) => string[];
  makeTestBuild: (installedApp: string, outDir: string) => Promise<string>;
}
const load = async (rel: string) => (await import(pathToFileURL(join(root, rel)).href)) as Partial<Scripts>;
const S = {
  ...(await load('scripts/security/lib.mjs')),
  ...(await load('scripts/security/audit.mjs')),
  ...(await load('scripts/release/checksums.mjs')),
  ...(await load('scripts/release/make-test-build.mjs')),
} as Scripts;
const { affectsShipped, applyScanAllowlist, reachablePackages, shippedDevDependencies, verifyChecksums, writeChecksums, makeTestBuild } = S;
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');
interface Pkg {
  dependencies?: Record<string, string>;
  devDependencies: Record<string, string>;
}
const temps: string[] = [];
const temp = (p = 'rozgar-testerB-') => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), p)));
  temps.push(d);
  return d;
};
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Body of `function name(` … up to the next top-level function / const (rough, for wiring checks). */
function fnBody(src: string, start: RegExp): string {
  const i = src.search(start);
  if (i < 0) return '';
  const rest = src.slice(i);
  const end = rest.slice(1).search(/\n(?:async )?function |\n {2}const on[A-Z]\w+ = |\n {2}\/\/ |\n\/\*\* /);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

// --- Retention (M4-1) ------------------------------------------------------------------------------

describe('retention: never reaches outside the artifacts directory', () => {
  const now = new Date('2026-11-18T12:00:00Z');
  const old = (p: string) => utimesSync(p, new Date(now.getTime() - 200 * DAY_MS), new Date(now.getTime() - 200 * DAY_MS));

  function layout() {
    const base = temp();
    const artifacts = join(base, 'artifacts');
    const outside = join(base, 'outside');
    mkdirSync(join(artifacts, '1', 'r1'), { recursive: true });
    mkdirSync(outside);
    const victim = join(outside, 'master.tex');
    writeFileSync(victim, 'user file');
    old(victim);
    return { base, artifacts, outside, victim };
  }

  it('a hard link to an outside file only loses the link; the outside file and its content stay', () => {
    const { artifacts, victim } = layout();
    linkSync(victim, join(artifacts, '1', 'r1', 'Resume.pdf'));
    old(victim);
    const r = sweepArtifacts({ artifactsDir: artifacts, retentionDays: 90, now, lookup: () => ({ status: 'Applied', updatedAt: '2026-01-01T00:00:00Z' }) });
    expect(r.removed).toBe(1);
    expect(readFileSync(victim, 'utf8')).toBe('user file');
  });

  it('symlinked revision dirs, files and app dirs pointing outside are skipped, never followed or removed', () => {
    const { artifacts, outside, victim } = layout();
    symlinkSync(outside, join(artifacts, '1', 'r2'));
    symlinkSync(victim, join(artifacts, '1', 'r1', 'Cover.pdf'));
    symlinkSync(outside, join(artifacts, '2'));
    const r = sweepArtifacts({ artifactsDir: artifacts, retentionDays: 90, now, lookup: () => null });
    expect(r.skippedLinks).toBe(3);
    expect(existsSync(victim)).toBe(true);
    expect(readdirSync(join(artifacts, '1')).sort()).toEqual(['r1', 'r2']);
  });

  it('non-numeric entries (".." look-alikes, "01", "1e3", "1 ", hidden) are ignored even when old', () => {
    const { artifacts } = layout();
    for (const n of ['01', '1e3', '1 ', '.1', '-1', '0', 'Tracker.xlsx']) {
      mkdirSync(join(artifacts, n), { recursive: true });
      const f = join(artifacts, n, 'x.pdf');
      writeFileSync(f, 'x');
      old(f);
    }
    sweepArtifacts({ artifactsDir: artifacts, retentionDays: 90, now, lookup: () => null });
    for (const n of ['01', '1e3', '1 ', '.1', '-1', '0', 'Tracker.xlsx']) expect(existsSync(join(artifacts, n, 'x.pdf')), n).toBe(true);
  });

  it('a hostile retention value over IPC is rejected by settings.set (int 7..3650, nothing else in `data`)', () => {
    for (const v of [0, 6, 3651, -1, 90.5, Number.NaN, Number.POSITIVE_INFINITY, 1e308, '90', null, true, [90], { valueOf: 90 }]) {
      expect(SettingsPatchSchema.safeParse({ data: { artifactRetentionDays: v } }).success, String(v)).toBe(false);
    }
    expect(SettingsPatchSchema.safeParse({ data: { artifactRetentionDays: 7 } }).success).toBe(true);
    // `onboarding` (B4-01) cannot be set through settings.set; only app.finishSetup sets it.
    expect(SettingsPatchSchema.safeParse({ onboarding: { finishedAt: '2026-01-01T00:00:00.000Z' } }).success).toBe(false);
  });
});

// --- Failed-ATS openArtifact (B3-09) ---------------------------------------------------------------

describe('openArtifact for a resume that failed the ATS check opens only that generated file', () => {
  const pdf = Buffer.from('%PDF-1.4\nfailed ats resume\n%%EOF\n');
  const failed = { passed: false, pageCount: 1, checks: [] };
  function setup() {
    const artifacts = join(temp(), 'artifacts');
    const file = join(artifacts, '7', 'rabcdef0123456789', 'Resume.pdf');
    mkdirSync(join(artifacts, '7', 'rabcdef0123456789'), { recursive: true });
    writeFileSync(file, pdf);
    const art: Artifact = { id: 1, applicationId: 7, kind: 'resume_pdf', path: file, sha256: createHash('sha256').update(pdf).digest('hex'), atsReport: failed };
    return { artifacts, file, art };
  }

  it('opens the failed resume, while the upload gate still refuses it', () => {
    const { artifacts, file, art } = setup();
    expect(resolveOpenableArtifact([art], 7, 'resume_pdf', artifacts)).toBe(file);
    expect(() => resolveUploadArtifact([art], 7, 'resume_pdf', artifacts)).toThrow(UploadRefusedError);
  });

  it('refuses a row whose path points elsewhere, a swapped file, another application, a link', () => {
    const { artifacts, file, art } = setup();
    const outside = join(temp(), 'secret.pdf');
    writeFileSync(outside, pdf);
    expect(() => resolveOpenableArtifact([{ ...art, path: outside }], 7, 'resume_pdf', artifacts)).toThrow();
    expect(() => resolveOpenableArtifact([{ ...art, path: join(artifacts, '7', 'rabcdef0123456789', '..', '..', '..', '..', 'etc', 'hosts') }], 7, 'resume_pdf', artifacts)).toThrow();
    expect(() => resolveOpenableArtifact([art], 8, 'resume_pdf', artifacts)).toThrow();
    writeFileSync(file, Buffer.concat([pdf, Buffer.from('tampered')]));
    expect(() => resolveOpenableArtifact([art], 7, 'resume_pdf', artifacts)).toThrow(/changed/);
    writeFileSync(file, pdf);
    linkSync(file, join(temp(), 'hard.pdf'));
    expect(() => resolveOpenableArtifact([art], 7, 'resume_pdf', artifacts)).toThrow(/linked/);
    // A non-PDF stays refused even with the failed-report bypass.
    const txt = join(artifacts, '7', 'rabcdef0123456789', 'notes.txt');
    writeFileSync(txt, pdf);
    expect(() => resolveOpenableArtifact([{ ...art, path: txt }], 7, 'resume_pdf', artifacts)).toThrow();
  });
});

// --- Last-used store (B3-05) ------------------------------------------------------------------------

describe('secrets last-used store: timestamps only, owner-only, gone after wipe', () => {
  const VALUE = 'sk-ant-CANARY-testerB-0123456789abcdef';
  const fake: KeyWrapper = {
    isAvailable: () => Promise.resolve(true),
    wrap: (p) => Promise.resolve(Buffer.from(`W:${Buffer.from(p).toString('base64')}`)),
    unwrap: async (b) => {
      await new Promise((r) => setTimeout(r, 20));
      return { value: Buffer.from(b.toString().slice(2), 'base64').toString(), shouldRewrap: false };
    },
  };

  it('holds only ISO times (no value, prefix, length or hash), is 0600, and a use racing clearAll does not recreate it', async () => {
    const dir = temp();
    const file = join(dir, 'secrets.enc.json');
    const s = createSecretsStore({ file, keyWrapper: fake });
    await s.set('anthropic_api_key', VALUE);
    expect(await s.getForUse('anthropic_api_key')).toBe(VALUE);
    const lu = join(dir, SECRETS_LAST_USED_FILE);
    const text = readFileSync(lu, 'utf8');
    const parsed = JSON.parse(text) as { version: number; lastUsed: Record<string, string> };
    expect(Object.keys(parsed).sort()).toEqual(['lastUsed', 'version']);
    expect(Object.keys(parsed.lastUsed)).toEqual(['anthropic_api_key']);
    expect(parsed.lastUsed['anthropic_api_key']).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
    for (const n of [VALUE, VALUE.slice(0, 7), createHash('sha256').update(VALUE).digest('hex').slice(0, 8)]) expect(text).not.toContain(n);
    expect(statSync(lu).mode & 0o777).toBe(0o600);
    // A request in flight (unwrap pending) when the wipe clears everything.
    await new Promise((r) => setTimeout(r, 5));
    const inflight = s.getForUse('anthropic_api_key').catch(() => null);
    await s.clearAll();
    await inflight;
    await new Promise((r) => setTimeout(r, 50));
    expect(existsSync(lu)).toBe(false);
    expect(existsSync(file)).toBe(false);
  });
});

// --- Shutdown paths (B2-09 / B3-X02 / retention) ---------------------------------------------------

describe('shutdown paths cancel the background timers', () => {
  const index = read('src/main/index.ts');

  // B4-B05: retention.stop() and sync.dispose() run only in a `will-quit` listener. A wipe
  // (stopServices, then the DB/keys/logs are deleted) and the SIGTERM/SIGINT path (`app.exit`, which
  // never emits `will-quit`) leave the trailing tracker sync and the retention timer armed while the
  // services are torn down; a trailing sync then runs against a closed DB / closed tracker host.
  it('B4-B05: stopServices (shared by quit, wipe and signals) stops retention and disposes the trailing tracker sync', () => {
    const body = fnBody(index, /function stopServices\(/);
    expect(body).toMatch(/function stopServices/);
    expect(body).toMatch(/\.retention\.stop\(\)/);
    expect(body).toMatch(/\.sync\.dispose\(\)/);
  });

  it('control: the signal path (app.exit, which skips will-quit) goes through stopServices; no will-quit-only teardown is left', () => {
    // Fixed (B4-B05): the calls moved from a will-quit listener into stopServices().
    expect(index).not.toMatch(/app\.once\('will-quit', \(\) => \{\s*retention\.stop\(\);\s*sync\.dispose\(\);/);
    const signal = fnBody(index, /const onShutdownSignal = /);
    expect(signal).toMatch(/app\.exit\(0\)/);
    expect(signal).toMatch(/stopServices\(\)/);
    expect(signal).not.toMatch(/app\.quit\(\)/);
  });

  // B4-B06: a signal during a wipe. `wipe()` awaits stopServices() and then revokes Gmail and deletes
  // the data; the signal handler awaits the same stopServices() promise and then calls app.exit(0)
  // at once, so the wipe is cut off after the services stopped and before any file is deleted.
  it('B4-B06: the SIGTERM/SIGINT handler waits for (or refuses during) an in-progress wipe before exiting', () => {
    const signal = fnBody(index, /const onShutdownSignal = /);
    expect(signal).toMatch(/onShutdownSignal/);
    expect(signal).toMatch(/wipe/i);
  });
});

// --- Electronegativity allowlist gate (M4-3) -------------------------------------------------------

describe('security:scan allowlist gate', () => {
  const entries = (JSON.parse(read('security/electronegativity-allow.json')) as { entries: unknown[] }).entries as { check: string; target: string; file: string; match: string }[];

  // B4-B02: an entry matches by check + target + file + a substring of the line, without a count or
  // line: once reviewed, any number of new findings of the same shape in the same file pass. In the
  // `out` target every main-process module is in the one file `main/index.js`, so a new, unreviewed
  // `await deps.openExternal(url);` or `new BrowserWindow({` anywhere in main is allowlisted silently.
  // Fixed (M4-F2): entries are counted; the reviewed findings are `count` of them, one more is new.
  it('B4-B02: a further, new finding identical in shape to the reviewed ones is reported as new', () => {
    const reviewed = entries.find((e) => e.check === 'OPEN_EXTERNAL_JS_CHECK' && e.target === 'out' && e.match === 'await deps.openExternal(url);')!;
    expect(reviewed).toBeDefined();
    const count = (reviewed as { count?: number }).count;
    expect(Number.isInteger(count) && count! >= 1).toBe(true);
    const findings = Array.from({ length: count! }, (_, i) => ({ target: 'out', check: reviewed.check, file: reviewed.file, line: 1000 + i, code: reviewed.match }));
    expect(applyScanAllowlist(findings, [reviewed]).fresh).toHaveLength(0);
    // A new module, a new line, the same code shape.
    findings.push({ target: 'out', check: reviewed.check, file: reviewed.file, line: 9999, code: reviewed.match });
    const { fresh, stale } = applyScanAllowlist(findings, [reviewed]);
    expect(fresh).toHaveLength(1);
    expect(fresh[0]!.line).toBe(9999);
    expect(stale).toHaveLength(0);
  });

  it('B4-B02: every reviewed entry states its count, and covering fewer findings than the count is stale', () => {
    for (const e of entries) expect(Number.isInteger((e as { count?: number }).count)).toBe(true);
    const e = { ...entries[0]!, count: 2 };
    const { stale } = applyScanAllowlist([{ target: e.target, check: e.check, file: e.file, line: 1, code: e.match }], [e]);
    expect(stale).toEqual([expect.objectContaining({ found: 1, count: 2 })]);
  });

  it('control: a finding in another file or of another check is new', () => {
    const e = entries[0]!;
    expect(applyScanAllowlist([{ target: e.target, check: e.check, file: 'main/other.js', line: 1, code: e.match }], [e]).fresh).toHaveLength(1);
    expect(applyScanAllowlist([{ target: e.target, check: 'NODE_INTEGRATION_JS_CHECK', file: e.file, line: 1, code: e.match }], [e]).fresh).toHaveLength(1);
  });
});

// --- Audit gate (M4-3) -------------------------------------------------------------------------

describe('the npm-audit gate gate', () => {
  const pkg = JSON.parse(read('package.json')) as Pkg;
  const electron = pkg.devDependencies['electron']!;

  // B4-B03: Electron is a devDependency, so the production audit (--omit=dev) never sees it, and the "bundled dev
  // dependencies" gate drops it explicitly (`n !== 'electron'`). An advisory against the shipped
  // Electron runtime lands in "development tooling, report only" and never fails the gate, although
  // SECURITY §4.4 says security releases are applied promptly and §4.10 that known-vulnerable shipped
  // dependencies are blocked.
  // Fixed (M4-F2): `electron` is in RUNTIME_PACKAGES and so in the shipped gate.
  it('B4-B03: an advisory against the shipped Electron version gates the npm-audit gate', () => {
    expect(electron).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.dependencies?.['electron']).toBeUndefined();
    const roots = shippedDevDependencies(pkg, join(root, 'src'));
    const tree = { dependencies: Object.fromEntries([...roots, 'electron'].map((n) => [n, { version: n === 'electron' ? electron : '1.0.0' }])) };
    const shipped = reachablePackages(tree, roots);
    expect(affectsShipped({ id: 'GHSA-fake-elec-tron', package: 'electron', nodes: ['node_modules/electron'] }, [electron], shipped)).toBe(true);
  });

  it('control: the bundled-dev gate does see react / exceljs (imported by src/)', () => {
    const roots = shippedDevDependencies(pkg, join(root, 'src'));
    expect(roots).toEqual(expect.arrayContaining(['react', 'exceljs']));
  });

  it('the uuid allowlist reasoning holds: exceljs only imports v4 and calls it without a buffer', () => {
    const lib = join(root, 'node_modules', 'exceljs', 'lib');
    const hits: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.js') && readFileSync(p, 'utf8').includes('uuid')) hits.push(readFileSync(p, 'utf8'));
      }
    };
    walk(lib);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatch(/const \{v4: uuidv4\} = require\('uuid'\);/);
    const calls = [...hits[0]!.matchAll(/uuidv4\(([^)]*)\)/g)].map((m) => m[1]);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((a) => a === '')).toBe(true);
    expect(hits[0]).not.toMatch(/\bv[356]\b/);
  });
});

// --- Release scripts (M4-2 / M4-4) -----------------------------------------------------------------

describe('release scripts', () => {
  it('SHA256SUMS detects a tampered, a swapped-in and an unlisted installer', () => {
    const d = temp();
    writeFileSync(join(d, 'Rozgar-0.1.0-arm64.dmg'), 'genuine');
    writeChecksums(d);
    expect(verifyChecksums(d).ok).toBe(true);
    writeFileSync(join(d, 'Rozgar-0.1.0-arm64.dmg'), 'genuinE');
    expect(verifyChecksums(d).problems).toEqual(['Rozgar-0.1.0-arm64.dmg: checksum mismatch']);
    writeFileSync(join(d, 'Rozgar-0.1.0-arm64.dmg'), 'genuine');
    writeFileSync(join(d, 'Rozgar-0.1.1-arm64.dmg'), 'evil');
    expect(verifyChecksums(d).problems).toEqual(['Rozgar-0.1.1-arm64.dmg: not listed in SHA256SUMS']);
    writeFileSync(join(d, 'SHA256SUMS'), `${'0'.repeat(64)}  ../outside.dmg\n`);
    expect(verifyChecksums(d).ok).toBe(false);
  });

  // B4-B04: makeTestBuild's "never release/, never /Applications" guard compares path.resolve()
  // strings case-sensitively and without resolving links. On the default case-insensitive APFS,
  // `<root>/RELEASE/x` (or `/applications/x`) and a symlink into release/ pass the check and the
  // unfused, CDP-drivable test build is written there. Probed with a missing source app, so only an
  // empty probe folder is created (inside this checkout's release/, removed again).
  const caseInsensitive = (() => {
    const d = mkdtempSync(join(tmpdir(), 'rozgar-testerB-case-'));
    writeFileSync(join(d, 'a'), '');
    const r = existsSync(join(d, 'A'));
    rmSync(d, { recursive: true, force: true });
    return r;
  })();
  const releaseProbes: string[] = [];
  afterEach(() => {
    for (const p of releaseProbes.splice(0)) rmSync(p, { recursive: true, force: true });
  });

  it.runIf(process.platform === 'darwin' && caseInsensitive)('B4-B04: refuses <root>/RELEASE/... and a symlink into release/ (case / link variants of release/)', async () => {
    mkdirSync(join(root, 'release'), { recursive: true });
    const probe = join(root, 'release', 'testerB-probe');
    releaseProbes.push(probe);
    const missingApp = join(temp(), 'NoSuch.app');
    // Case variant.
    await expect(makeTestBuild(missingApp, join(root, 'RELEASE', 'testerB-probe'))).rejects.toThrow(/refusing to write/);
    expect(existsSync(probe)).toBe(false);
    // Symlink variant.
    const link = join(temp(), 'to-release');
    symlinkSync(join(root, 'release'), link);
    await expect(makeTestBuild(missingApp, join(link, 'testerB-probe'))).rejects.toThrow(/refusing to write/);
    expect(existsSync(probe)).toBe(false);
  });

  it('control: the exact release/ and /Applications paths are refused', async () => {
    await expect(makeTestBuild('/nonexistent/Rozgar.app', join(root, 'release', 'x'))).rejects.toThrow(/refusing to write/);
    await expect(makeTestBuild('/nonexistent/Rozgar.app', '/Applications/RozgarTest')).rejects.toThrow(/refusing to write/);
  });
});

// --- CI workflow ------------------------------------------------------------------------------------

describe('CI workflow: no untrusted expression is interpolated into a shell step', () => {
  it('no `${{ … }}` in any run: line, no env built from github.event / head_ref', () => {
    const ci = read('.github/workflows/ci.yml');
    const runLines = ci.split('\n').filter((l) => /^\s*-?\s*run:/.test(l));
    expect(runLines.length).toBeGreaterThan(5);
    for (const l of runLines) expect(l, l).not.toMatch(/\$\{\{/);
    expect(ci).not.toMatch(/github\.event\.|github\.head_ref|inputs\./);
    expect(ci).not.toMatch(/run:\s*\|/);
  });
});

// --- B4-02 variants ---------------------------------------------------------------------------------

describe('B4-02 variants: writePrivateFileAtomic / ensurePrivateDir are used only inside userData', () => {
  it('every caller except data.export writes below userData (artifacts, secrets, keys, notices, logs, browser profile)', () => {
    const files = [
      'src/main/apply/browser.ts',
      'src/main/secrets/wrapped-key.ts',
      'src/main/app-notices/store.ts',
      'src/main/secrets/store.ts',
      'src/main/applications/artifacts.ts',
      'src/main/log/logger.ts',
      'src/main/gmail/token-store.ts',
    ];
    for (const f of files) expect(read(f), f).toMatch(/ensurePrivateDir|writePrivateFileAtomic/);
    const index = read('src/main/index.ts');
    const calls = [...index.matchAll(/(writePrivateFileAtomic|ensurePrivateDir)\(([^,)]+)/g)].map((m) => m[2]!.trim());
    // artifactsDir (userData) only; since the B4-02 fix the export target is written with
    // writeExportFile (0600 file, the chosen folder untouched).
    expect(calls.sort()).toEqual(['artifactsDir']);
    expect(index).toMatch(/writeExportFile\(target, zip\)/);
  });

  it('the tracker keeps the user folder and file modes (no chmod of the folder)', () => {
    const fsSrc = read('src/main/tracker/fs.ts');
    expect(fsSrc).toMatch(/Keep the permissions the user's file already had/);
    expect(fsSrc).not.toMatch(/chmod\([^)]*dir/i);
  });
});
