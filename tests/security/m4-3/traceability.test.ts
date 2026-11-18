/**
 * M4-3: docs/SECURITY-TESTS.md is complete and true — every SECURITY.md §5 row and every §4 control
 * section is traced, and every test file it names exists — plus the controls that had no automated
 * test before M4-3 (no telemetry, the ATS filler host allowlist, self-ID defaults) and the known gap
 * B4-05 (no FileVault / BitLocker recommendation).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectFillableAts, FILLABLE_ATS_HOSTS } from '../../../src/main/apply';
import { ProfileSchema } from '../../../src/shared/contracts';

const root = join(import.meta.dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const security = read('docs/SECURITY.md');
const trace = read('docs/SECURITY-TESTS.md');
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
const srcText = () =>
  walk(join(root, 'src'))
    .filter((f) => /\.(tsx?|html|json)$/.test(f))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');

describe('docs/SECURITY-TESTS.md traceability', () => {
  it('traces every row of SECURITY.md §5', () => {
    const s5 = security.slice(security.indexOf('## 5. Security testing plan'), security.indexOf('## 6.'));
    const rows = [...s5.matchAll(/^\| (?!Test \||---)(.+?) \|/gm)].map((m) => m[1]!.trim());
    expect(rows.length).toBeGreaterThanOrEqual(8);
    for (const row of rows) expect(trace, row).toContain(row);
  });

  it('traces every §4 control section', () => {
    const sections = [...security.matchAll(/^### (4\.\d+) (.+)$/gm)].map((m) => `${m[1]} ${m[2]!.trim()}`);
    expect(sections.length).toBe(12);
    for (const s of sections) expect(trace, s).toContain(s);
  });

  it('every test file or script it names exists', () => {
    const paths = [...trace.matchAll(/`((?:tests|scripts|security|\.github)\/[^`*\s]+)`/g)].map((m) => m[1]!.replace(/[:#].*$/, ''));
    expect(paths.length).toBeGreaterThan(40);
    const missing = paths.filter((p) => !existsSync(join(root, p)));
    expect(missing).toEqual([]);
  });

  it('every §5 row is marked automated, and every gap names its bug', () => {
    expect(trace).not.toMatch(/\|\s*manual\s*\|/i);
    for (const m of trace.matchAll(/\bgap\b[^|\n]*/gi)) expect(m[0], m[0]).toMatch(/B\d-\d+/);
  });

  it('SECURITY.md matches the M4 decisions: Tectonic not bundled, ad-hoc signing, SHA256SUMS, lsof detection', () => {
    expect(security).not.toMatch(/Tectonic's package bundle is pre-fetched/);
    expect(security).toMatch(/not bundled/i);
    expect(security).toMatch(/ad[- ]hoc/i);
    expect(security).toMatch(/SHA256SUMS/);
    expect(security).toMatch(/lsof/);
    expect(security).not.toMatch(/Status: \*\*proposed design\*\* \(no code yet\)/);
  });
});

describe('controls without a test before M4-3', () => {
  it('§4.9 no telemetry, analytics or crash reporting: no crashReporter, no analytics SDK, no beacon', () => {
    const src = srcText();
    expect(src).not.toMatch(/\bcrashReporter\b/);
    expect(src).not.toMatch(/navigator\.sendBeacon|google-analytics\.com|googletagmanager\.com|api\.segment\.io|api\.mixpanel\.com|api\.amplitude\.com|posthog\.com|sentry\.io|bugsnag\.com|datadoghq\.com/i);
    // No analytics / crash SDK is imported (skill names such as "Datadog" in the lexicon are data).
    const specifiers = [...src.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\brequire\(\s*['"]([^'"]+)['"]\s*\)|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1] ?? m[2] ?? m[3]!);
    expect(specifiers.length).toBeGreaterThan(100);
    expect(specifiers.filter((s) => /sentry|bugsnag|analytics|telemetry|mixpanel|amplitude|posthog|segment|datadog|crash/i.test(s))).toEqual([]);
    const pkg = JSON.parse(read('package.json')) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    const all = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(all.filter((n) => /sentry|bugsnag|analytics|telemetry|mixpanel|amplitude|posthog|segment|datadog|crash/i.test(n))).toEqual([]);
  });

  it('§4.6 fillers only run on the four allow-listed ATS hosts (https, no port, no credentials)', () => {
    expect(Object.keys(FILLABLE_ATS_HOSTS).sort()).toEqual(['boards.greenhouse.io', 'job-boards.greenhouse.io', 'jobs.ashbyhq.com', 'jobs.lever.co']);
    for (const u of [
      'http://boards.greenhouse.io/x/jobs/1',
      'https://boards.greenhouse.io.evil.example/x/jobs/1',
      'https://evil.example/boards.greenhouse.io/x/jobs/1',
      'https://user:pw@jobs.lever.co/x/1',
      'https://jobs.lever.co:8443/x/1',
      'https://acme.wd3.myworkdayjobs.com/en-US/careers/job/1',
      'https://www.linkedin.com/jobs/view/1',
      'https://ca.indeed.com/viewjob?jk=1',
    ]) {
      expect(detectFillableAts(u), u).toBeNull();
    }
    expect(detectFillableAts('https://jobs.ashbyhq.com/acme/00000000-0000-4000-8000-000000000000')).toBe('ashby');
  });

  it('§4.12 self-ID answers default to "Prefer not to answer"', () => {
    const selfId = ProfileSchema.parse({}).selfId;
    expect(selfId).toEqual({ gender: 'prefer_not', genderSelfDescribe: null, indigenous: 'prefer_not', visibleMinority: 'prefer_not', disability: 'prefer_not', veteran: 'prefer_not' });
  });

  it('§4.4 the preload exposes only window.rozgar: one frozen function per contract channel, never ipcRenderer', () => {
    const preload = read('src/preload/index.ts');
    expect([...preload.matchAll(/exposeInMainWorld\(/g)]).toHaveLength(1);
    expect(preload).toMatch(/contextBridge\.exposeInMainWorld\('rozgar', buildApi\(\)\);/);
    expect(preload).toMatch(/for \(const channel of IPC_CHANNEL_NAMES\)/);
    expect(preload).toMatch(/ipcRenderer\.invoke\(channel, input\)/);
    expect(preload).toMatch(/Object\.freeze\(api\)/);
    // No other ipcRenderer use (send/on/sendSync would open untyped channels).
    expect(preload.match(/ipcRenderer\.\w+/g)).toEqual(['ipcRenderer.invoke']);
  });

  // B4-05 (Low): SECURITY §4.1 says the first-run check recommends FileVault / BitLocker; no such
  // notice exists in the app.
  it('B4-05: the app recommends FileVault (macOS) / BitLocker (Windows) somewhere in first-run or readiness', () => {
    expect(srcText()).toMatch(/FileVault/);
  });
});
