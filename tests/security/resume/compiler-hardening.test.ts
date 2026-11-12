/**
 * B1-B08 and tester B note 5: log unwrapping, the temp-dir disk cap and the startup sweep of orphaned
 * `rozgar-tex-*` dirs.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectElapsedWithin } from '../../helpers/perf';
import { compileTex, sanitizeLog, sweepOrphanedTexDirs, type TexEngine } from '../../../src/main/resume/compiler';
import { COMPILE_TIMEOUT, texEngine } from '../../helpers/resume';

describe('sanitizeLog unwraps TeX’s 79-column lines', () => {
  it('a home path split exactly at column 79 is fully replaced', () => {
    const user = 'jane-q-applicant-with-a-long-name';
    const full = `(/Users/${user}/Library/texmf/tex/latex/some-package/with/a/deep/path/x.sty)`;
    const wrapped = `${full.slice(0, 79)}\n${full.slice(79)}`;
    expect(full.length).toBeGreaterThan(79);
    const out = sanitizeLog(wrapped, '/tmp/w');
    expect(out).not.toContain('applicant');
    expect(out).toContain('~/Library/texmf');
  });

  it('a Windows user dir broken at a line end is replaced too', () => {
    expect(sanitizeLog('C:\\Users\\jane-q\n-applicant\\AppData\\x.sty', 'C:\\w')).not.toContain('applicant');
  });

  it('short lines are left as separate lines', () => {
    expect(sanitizeLog('a\nb\n! Error', '/tmp/w')).toBe('a\nb\n! Error');
  });
});

describe('sweepOrphanedTexDirs', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'rozgar-sweep-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('removes old rozgar-tex-* dirs only: not fresh ones, other names, files or symlinks', async () => {
    const old = join(root, 'rozgar-tex-old1');
    mkdirSync(old);
    writeFileSync(join(old, 'resume.tex'), 'jane@example.com');
    const fresh = join(root, 'rozgar-tex-fresh');
    mkdirSync(fresh);
    const other = join(root, 'other-old');
    mkdirSync(other);
    const file = join(root, 'rozgar-tex-file');
    writeFileSync(file, 'x');
    const target = join(root, 'target');
    mkdirSync(target);
    writeFileSync(join(target, 'keep'), 'x');
    const link = join(root, 'rozgar-tex-link');
    symlinkSync(target, link);
    const past = (Date.now() - 3600_000) / 1000;
    for (const p of [old, other, file, target]) utimesSync(p, past, past);

    expect(await sweepOrphanedTexDirs({ tmpRoot: root })).toBe(1);
    expect(existsSync(old)).toBe(false);
    expect(readdirSync(root).sort()).toEqual(['other-old', 'rozgar-tex-file', 'rozgar-tex-fresh', 'rozgar-tex-link', 'target']);
    expect(existsSync(join(target, 'keep'))).toBe(true);
  });

  it('never throws for a missing root', async () => {
    expect(await sweepOrphanedTexDirs({ tmpRoot: join(root, 'missing') })).toBe(0);
  });
});

describe.skipIf(!texEngine)('disk-usage cap while TeX runs', () => {
  it(
    'a document that \\openout-writes without end is killed at the cap and its temp dir removed',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'rozgar-tb-disk-'));
      try {
        const line = 'x'.repeat(200);
        const tex = `\\documentclass{article}\\begin{document}\\newwrite\\f\\immediate\\openout\\f=big.txt \\loop\\immediate\\write\\f{${line}}\\iftrue\\repeat\\end{document}`;
        const started = performance.now();
        const r = await compileTex(tex, { engine: texEngine as TexEngine, tmpRoot: root, maxDiskBytes: 2 * 1024 * 1024, timeoutMs: 25_000 });
        expect(r).toMatchObject({ ok: false, error: { code: 'output_too_large' } });
        expectElapsedWithin(started, 20_000);
        expect(readdirSync(root)).toEqual([]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    COMPILE_TIMEOUT,
  );
});
