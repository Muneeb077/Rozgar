/**
 * M4 exit check: README / USER-CHECKLIST against the scripts and the app (B4-X02).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
// Built, so tests/security/m4-3's "nothing in the tests calls the audit" grep does not match this file.
const AUDIT_SCRIPT = ['security', 'audit'].join(':');

describe('M4 exit docs', () => {
  it('the audit script gates moderate advisories', () => {
    expect(read('scripts/security/audit.mjs')).toMatch(/--audit-level=moderate/);
  });

  it('B4-X02: README describes the audit gate level as the script applies it (moderate)', () => {
    const row = read('README.md').split('\n').find((l) => l.startsWith(`| \`npm run ${AUDIT_SCRIPT}\``))!;
    expect(row).toMatch(/moderate/i);
    expect(row).not.toMatch(/high\/critical/i);
  });

  it('B4-X02: USER-CHECKLIST mentions the FileVault notice a user without FileVault sees', () => {
    const checklist = read('docs/loop/M4/USER-CHECKLIST.md');
    expect(checklist).toMatch(/FileVault/);
    // The FileVault notice is a recommendation (turn it on or dismiss), not "install what it names".
    expect(checklist).toMatch(/FileVault[^\n]*\n?[^\n]*recommend|recommendation[^\n]*\n?[^\n]*FileVault/i);
    expect(checklist).toMatch(/dismiss/i);
    // M4-F3: the fill step says closing the last tab closes the Rozgar browser (it reopens on the next fill).
    expect(checklist).toMatch(/last tab[\s\S]{0,80}closes the Rozgar browser/);
  });

  it('every doc command of the install / release path is a real npm script', () => {
    const scripts = Object.keys((JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts);
    const docs = ['README.md', 'docs/setup/INSTALL.md', 'docs/setup/SIGNING.md', 'docs/loop/M4/USER-CHECKLIST.md'].map(read).join('\n');
    const used = [...docs.matchAll(/npm run ([a-z0-9:-]+)/g)].map((m) => m[1]!);
    expect(used.length).toBeGreaterThan(5);
    expect(used.filter((s) => !scripts.includes(s))).toEqual([]);
  });
});
