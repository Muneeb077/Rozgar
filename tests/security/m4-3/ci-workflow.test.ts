/**
 * M4-3: properties of `.github/workflows/ci.yml` (SECURITY §5, §4.10). The workflow runs only when
 * the user pushes; this test keeps it honest offline: actions pinned to full commit SHAs (no
 * placeholders), read-only token, no secrets, macOS runner, Node from package.json, and the same
 * checks as the local npm scripts, e2e in its own job.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..', '..');
const wfDir = join(root, '.github', 'workflows');
const ci = readFileSync(join(wfDir, 'ci.yml'), 'utf8');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string>; engines: { node: string } };
/** The YAML without comment-only lines and trailing comments (values here never contain " #"). */
const body = ci
  .split('\n')
  .filter((l) => !/^\s*#/.test(l))
  .map((l) => l.replace(/\s+#.*$/, ''))
  .join('\n');

/** Top-level job blocks: name → text (two-space-indented keys under `jobs:`). */
function jobs(): Record<string, string> {
  const text = body.slice(body.indexOf('\njobs:'));
  const out: Record<string, string> = {};
  const re = /^ {2}([\w-]+):\s*$/gm;
  const marks = [...text.matchAll(re)];
  marks.forEach((m, i) => (out[m[1]!] = text.slice(m.index, marks[i + 1]?.index ?? text.length)));
  return out;
}
const runs = (job: string) => [...job.matchAll(/^\s*- run: (.+)$/gm)].map((m) => m[1]!.trim());

describe('CI workflow (.github/workflows/ci.yml)', () => {
  it('is the only workflow', () => {
    expect(readdirSync(wfDir)).toEqual(['ci.yml']);
  });

  it('pins every action to a full 40-hex commit SHA with its tag in a comment; no placeholders', () => {
    const uses = [...ci.matchAll(/^\s*(?:-\s*)?uses:\s*(\S+)(.*)$/gm)];
    expect(uses.length).toBeGreaterThanOrEqual(5);
    for (const [, ref, rest] of uses) {
      expect(ref, ref).toMatch(/^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/);
      expect(ref, `${ref}: all-zero / repeated placeholder SHA`).not.toMatch(/@(0{40}|(.)\2{39})$/);
      expect(rest, `${ref}: tag comment`).toMatch(/#\s*v\d+(\.\d+){0,2}\b/);
    }
    expect(ci).not.toMatch(/PIN[-_ ]?ME|PLACEHOLDER|TODO|FIXME|XXX/i);
    // Docker / local actions would bypass the pinning rule.
    expect(ci).not.toMatch(/uses:\s*(docker:\/\/|\.\/)/);
  });

  it('gives the token read-only repository access, at the top level and in no job wider', () => {
    expect(body).toMatch(/^permissions:\n {2}contents: read\n/m);
    const perms = [...body.matchAll(/^(\s*)permissions:\s*(.*)$/gm)];
    expect(perms).toHaveLength(1);
    expect(body).not.toMatch(/:\s*write\b/);
    expect(body).not.toMatch(/write-all|read-all/);
  });

  it('uses no secrets, no pull_request_target, and checkout keeps no credentials', () => {
    expect(ci).not.toMatch(/\bsecrets\./);
    expect(ci).not.toMatch(/GITHUB_TOKEN|github\.token/);
    expect(body).not.toMatch(/pull_request_target|workflow_run/);
    const checkouts = [...body.matchAll(/uses: actions\/checkout@[0-9a-f]{40}\n\s+with:\n\s+persist-credentials: false/g)];
    expect(checkouts.length).toBe((body.match(/uses: actions\/checkout@/g) ?? []).length);
  });

  it('runs on a pinned macOS image with Node from package.json engines', () => {
    const j = jobs();
    expect(Object.keys(j).sort()).toEqual(['checks', 'e2e']);
    for (const [name, text] of Object.entries(j)) {
      expect(text, name).toMatch(/runs-on: macos-\d+\n/);
      expect(text, name).toMatch(/timeout-minutes: \d+/);
      expect(text, name).toMatch(/uses: actions\/setup-node@[0-9a-f]{40}\n\s+with:\n\s+node-version-file: package\.json\n/);
      expect(runs(text)[0], name).toBe('npm ci');
    }
    expect(pkg.engines.node).toMatch(/^>=\d+\.\d+\.\d+$/);
    expect(body).not.toMatch(/node-version:\s/);
  });

  it('the checks job runs check, security tests, scan, audit and build, the same scripts as locally', () => {
    const steps = runs(jobs()['checks']!);
    expect(steps).toEqual(['npm ci', 'npm run setup:electron', 'npm run check', 'npm run test:security', 'npm run security:scan', 'npm run security:audit', 'npm run build']);
  });

  it('e2e is a separate job running the full suite (net guard enforced by the specs themselves)', () => {
    const e2e = jobs()['e2e']!;
    expect(runs(e2e)).toEqual(['npm ci', 'npm run setup:electron', 'npm run test:e2e']);
    expect(e2e).not.toMatch(/needs:/);
    expect(e2e).not.toMatch(/ROZGAR_PACKAGED_EXE|ROZGAR_INSTALLED_APP|ROZGAR_E2E_NET|NODE_OPTIONS/);
  });

  it('every npm script it runs exists, and none of them is a release or smoke script', () => {
    for (const r of runs(body)) {
      const m = /^npm run ([\w:-]+)$/.exec(r);
      if (!m) {
        expect(r).toBe('npm ci');
        continue;
      }
      expect(pkg.scripts[m[1]!], m[1]).toBeDefined();
      expect(m[1]).not.toMatch(/^(dist|release|dev|db:)/);
    }
    expect(body).not.toMatch(/scripts\/smoke|git push|npm publish/);
  });

  it('triggers on push, pull request, manual runs and a weekly schedule (new advisories, SECURITY §4.10)', () => {
    expect(body).toMatch(/^on:\n {2}push:\n {2}pull_request:\n {2}workflow_dispatch:\n {2}schedule:\n\s+- cron: '[\d *,/-]+'\n/m);
  });
});

describe('local scripts behind the CI steps', () => {
  it('test:security is offline (no audit) and includes the M4-3 integration tests', () => {
    expect(pkg.scripts['test:security']).toBe('vitest run tests/security tests/integration/m4-3');
    expect(pkg.scripts['test:security']).not.toMatch(/audit|security:/);
  });

  it('security:audit is the only script that runs npm audit; security:scan builds then scans', () => {
    const withAudit = Object.entries(pkg.scripts).filter(([, v]) => /npm audit|audit\.mjs/.test(v)).map(([k]) => k);
    expect(withAudit).toEqual(['security:audit']);
    expect(pkg.scripts['security:audit']).toBe('node scripts/security/audit.mjs');
    expect(pkg.scripts['security:scan']).toBe('npm run build && node scripts/security/electronegativity.mjs');
  });
});
