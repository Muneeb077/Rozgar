/**
 * M4 Tester A: release scripts and the install docs, checked against what ships.
 *
 * - checksums.mjs --verify: tampering is caught (byte flip, unlisted artifact, missing line, empty
 *   file), and B4-A04: an entry that names a directory is reported, not thrown.
 * - B4-A02: the documented minimum macOS matches the bundle's LSMinimumSystemVersion (Electron's).
 * - B4-A03: the user checklist's checksum step does not tell the user to stop on the line that a
 *   file they did not download (the .blockmap) produces, which also says FAILED.
 * - B4-A05: README's script table lists every npm script and describes test:security's scope.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error -- plain .mjs release script without type declarations
import { verifyChecksums, writeChecksums } from '../../../scripts/release/checksums.mjs';
import { tempDir } from '../../helpers/security-core';

const root = join(import.meta.dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

type Verify = (dir: string) => { ok: boolean; problems: string[]; checked: string[] };
const verify = verifyChecksums as Verify;

let tmp: { dir: string; cleanup(): void };
let rel: string;

beforeEach(() => {
  tmp = tempDir('rozgar-m4-testerA-sums-');
  rel = join(tmp.dir, 'release');
  mkdirSync(rel);
  writeFileSync(join(rel, 'Rozgar-0.1.0-arm64.dmg'), Buffer.alloc(64 * 1024, 7));
  writeFileSync(join(rel, 'Rozgar-0.1.0-arm64.dmg.blockmap'), 'blockmap');
  (writeChecksums as (d: string) => string[])(rel);
});
afterEach(() => tmp.cleanup());

describe.skipIf(process.platform !== 'darwin')('checksums --verify catches tampering', () => {
  it('a clean release verifies, and shasum -c agrees', () => {
    expect(verify(rel)).toMatchObject({ ok: true, problems: [] });
    expect(execFileSync('/usr/bin/shasum', ['-a', '256', '-c', 'SHA256SUMS'], { cwd: rel, encoding: 'utf8' })).toMatch(/dmg: OK/);
  });

  it('one flipped byte in the .dmg fails', () => {
    const f = join(rel, 'Rozgar-0.1.0-arm64.dmg');
    const b = readFileSync(f);
    b[1234] = b[1234]! ^ 0xff;
    writeFileSync(f, b);
    const r = verify(rel);
    expect(r.ok).toBe(false);
    expect(r.problems.join()).toMatch(/dmg: checksum mismatch/);
  });

  it('an extra, unlisted installer fails; a removed line fails; an empty file fails', () => {
    copyFileSync(join(rel, 'Rozgar-0.1.0-arm64.dmg'), join(rel, 'Other-0.1.0-arm64.dmg'));
    expect(verify(rel).problems.join()).toMatch(/Other-0\.1\.0-arm64\.dmg: not listed/);
    const sums = join(rel, 'SHA256SUMS');
    writeFileSync(sums, readFileSync(sums, 'utf8').split('\n').filter((l) => !l.includes('blockmap')).join('\n'));
    expect(verify(rel).problems.join()).toMatch(/blockmap: not listed/);
    writeFileSync(sums, '');
    expect(verify(rel).ok).toBe(false);
  });

  // B4-A04: `sha256File` reads a directory → EISDIR thrown out of verifyChecksums (the CLI prints a
  // stack trace and exits 1). It fails closed, but the result should be a reported problem.
  it('B4-A04: an entry naming a directory is a reported problem, not a thrown error', () => {
    writeFileSync(join(rel, 'SHA256SUMS'), `${readFileSync(join(rel, 'SHA256SUMS'), 'utf8')}${'a'.repeat(64)}  ..\n`);
    let r: ReturnType<Verify> | undefined;
    expect(() => (r = verify(rel))).not.toThrow();
    expect(r?.ok).toBe(false);
  });
});

describe.skipIf(process.platform !== 'darwin')('install docs match what ships', () => {
  // B4-A02: Electron 45's bundle (and so Rozgar.app) has LSMinimumSystemVersion 13.0; INSTALL.md and
  // README say macOS 12.
  it('B4-A02: the documented minimum macOS is the bundle’s LSMinimumSystemVersion', () => {
    const plist = execFileSync('/usr/bin/plutil', ['-extract', 'LSMinimumSystemVersion', 'raw', join(root, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();
    const major = plist.split('.')[0]!;
    expect(read('docs/setup/INSTALL.md')).toContain(`macOS ${major} or newer`);
    expect(read('README.md')).toContain(`macOS ${major}+`);
  });

  // B4-A03: with only the .dmg and SHA256SUMS downloaded, `shasum -a 256 -c SHA256SUMS` prints
  // "Rozgar-…dmg.blockmap: FAILED open or read" (and exits 1); the checklist says "If it says FAILED:
  // stop, delete the file". `--ignore-missing` (or naming the .dmg line) avoids the false alarm.
  it('B4-A03: the checklist checksum command does not produce a FAILED line for the file the user did not download', () => {
    const step = read('docs/loop/M4/USER-CHECKLIST.md').split('## 1.')[1]!.split('## 2.')[0]!;
    expect(step).toMatch(/--ignore-missing|\.dmg (line )?says \*\*FAILED\*\*/);
  });

  // B4-A05: README's script table misses the two security scripts (scan, dependency audit) and release:flow-test, and
  // says test:security is "Only the security suite (tests/security)" while it also runs
  // tests/integration/m4-3.
  it('B4-A05: README lists every npm script, and test:security’s scope', () => {
    const readme = read('README.md');
    const scripts = Object.keys((JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts);
    const missing = scripts.filter((s) => !readme.includes(`npm run ${s}`) && !(s === 'test' && readme.includes('`npm test`')));
    expect(missing).toEqual([]);
    expect(readme).toMatch(/test:security`[^\n]*integration\/m4-3/);
  });
});
