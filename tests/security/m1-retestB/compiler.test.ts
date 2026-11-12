/**
 * M1 retest B: TesterB note 5 (TeX disk cap + orphan sweep) and B1-B08 (log unwrapping).
 * The disk-cap tests use a fake "engine" (a POSIX shell script), so they run without TeX.
 */
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compileTex, sanitizeLog, startStartupTexSweep, sweepOrphanedTexDirs, type TexEngine } from '../../../src/main/resume/compiler';

const posix = process.platform !== 'win32';
let root: string;
let scripts: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rozgar-rb-tex-'));
  scripts = mkdtempSync(join(tmpdir(), 'rozgar-rb-engine-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(scripts, { recursive: true, force: true });
});

function fakeEngine(body: string): TexEngine {
  const file = join(scripts, 'pdflatex');
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o700);
  return { kind: 'pdflatex', path: file, distribution: 'texlive' };
}

describe.skipIf(!posix)('disk-usage cap', () => {
  it('a slow writer is killed at the cap and the temp dir removed', async () => {
    const engine = fakeEngine('while :; do head -c 262144 /dev/zero >> big.bin; sleep 0.01; done');
    const r = await compileTex('x', { engine, tmpRoot: root, maxDiskBytes: 2 * 1024 * 1024, diskCheckIntervalMs: 20, timeoutMs: 10_000 });
    expect(r).toMatchObject({ ok: false, error: { code: 'output_too_large' } });
    expect(readdirSync(root)).toEqual([]);
  });

  it('bytes spread over many files and subdirectories are counted', async () => {
    const engine = fakeEngine('i=0; while :; do i=$((i+1)); mkdir -p d$((i%7)); head -c 65536 /dev/zero > d$((i%7))/f$i; done');
    const r = await compileTex('x', { engine, tmpRoot: root, maxDiskBytes: 2 * 1024 * 1024, diskCheckIntervalMs: 20, timeoutMs: 10_000 });
    expect(r).toMatchObject({ ok: false, error: { code: 'output_too_large' } });
  });

  it('B1-RB05 a burst written between two polls (engine exits before the next check) is still refused', async () => {
    // 8 MB against a 2 MB cap, then a valid-looking PDF and exit 0, all before the first poll.
    const engine = fakeEngine('head -c 8388608 /dev/zero > big.bin; printf "%%PDF-1.4\\n%%%%EOF\\n" > resume.pdf; exit 0');
    const r = await compileTex('x', { engine, tmpRoot: root, maxDiskBytes: 2 * 1024 * 1024, diskCheckIntervalMs: 5_000, timeoutMs: 10_000 });
    expect(r).toMatchObject({ ok: false, error: { code: 'output_too_large' } });
  });

  it('symlinks the engine creates are not followed when sizing (no false kill from a link to a big file)', async () => {
    const big = join(scripts, 'big-outside.bin');
    writeFileSync(big, Buffer.alloc(4 * 1024 * 1024));
    const engine = fakeEngine(`ln -s "${big}" link.bin; printf "%%PDF-1.4\\n" > resume.pdf; sleep 0.3; exit 0`);
    const r = await compileTex('x', { engine, tmpRoot: root, maxDiskBytes: 2 * 1024 * 1024, diskCheckIntervalMs: 20, timeoutMs: 10_000 });
    expect(r.ok).toBe(true);
    expect(existsSync(big)).toBe(true);
  });
});

describe.skipIf(!posix)('orphan sweep safety', () => {
  const past = (Date.now() - 3600_000) / 1000;
  const old = (p: string) => utimesSync(p, past, past);

  it('never follows links inside an orphan dir and only matches the exact lower-case prefix', async () => {
    const target = join(scripts, 'user-docs');
    mkdirSync(target);
    writeFileSync(join(target, 'cv.pdf'), 'keep');
    const outsideFile = join(scripts, 'notes.txt');
    writeFileSync(outsideFile, 'keep');
    const orphan = join(root, 'rozgar-tex-AbC123');
    mkdirSync(orphan);
    writeFileSync(join(orphan, 'resume.tex'), 'jane@example.com');
    symlinkSync(target, join(orphan, 'link-dir'));
    linkSync(outsideFile, join(orphan, 'hardlink.txt'));
    old(orphan);
    for (const name of ['ROZGAR-TEX-x', 'rozgar-tex', 'xrozgar-tex-1', 'rozgar_tex_1']) {
      mkdirSync(join(root, name));
      old(join(root, name));
    }
    expect(await sweepOrphanedTexDirs({ tmpRoot: root })).toBe(1);
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(join(target, 'cv.pdf'))).toBe(true);
    expect(existsSync(outsideFile)).toBe(true);
    expect(readdirSync(root).sort()).toEqual(['ROZGAR-TEX-x', 'rozgar-tex', 'rozgar_tex_1', 'xrozgar-tex-1']);
  });

  it('a dir swapped for a symlink after the scan (TOCTOU) removes only the link', async () => {
    const target = join(scripts, 'victim');
    mkdirSync(target);
    writeFileSync(join(target, 'keep'), 'x');
    const p = join(root, 'rozgar-tex-swap');
    mkdirSync(p);
    old(p);
    // Simulate the swap: the sweep sees a symlink at lstat time (worst case for rm).
    rmSync(p, { recursive: true });
    symlinkSync(target, p);
    await sweepOrphanedTexDirs({ tmpRoot: root });
    expect(existsSync(join(target, 'keep'))).toBe(true);
  });

  it('a dir owned by another uid is skipped (checked via a fake getuid)', async () => {
    const p = join(root, 'rozgar-tex-other');
    mkdirSync(p);
    old(p);
    const real = process.getuid;
    process.getuid = () => (real ? real.call(process) + 1 : 1);
    try {
      expect(await sweepOrphanedTexDirs({ tmpRoot: root })).toBe(0);
    } finally {
      process.getuid = real;
    }
    expect(existsSync(p)).toBe(true);
  });

  it('RetestB note 2: the startup sweep removes young orphans too (no age gate), but never a live compile dir', async () => {
    const young = join(root, 'rozgar-tex-young');
    mkdirSync(young);
    writeFileSync(join(young, 'resume.tex'), 'jane@example.com');
    expect(await startStartupTexSweep({ tmpRoot: root })).toBe(1);
    expect(existsSync(young)).toBe(false);
    // A compile in flight: its dir survives a sweep with no age gate.
    const engine = fakeEngine('sleep 0.4; printf "%%PDF-1.4\\n" > resume.pdf; exit 0');
    const compiling = compileTex('x', { engine, tmpRoot: root, timeoutMs: 10_000 });
    await new Promise((r) => setTimeout(r, 150));
    expect(readdirSync(root)).toHaveLength(1);
    expect(await sweepOrphanedTexDirs({ tmpRoot: root, minAgeMs: 0 })).toBe(0);
    expect((await compiling).ok).toBe(true);
    expect(readdirSync(root)).toEqual([]);
  });
});

describe('B1-B08 retest: log sanitizer', () => {
  const user = 'jane-q-applicant';
  it('home paths wrapped at 79 columns several times, at a CRLF, or right after the user name are replaced', () => {
    const full = `(/Users/${user}/Library/texmf/tex/latex/some-package/with/a/very/deep/path/that/goes/on/and/on/and/on/x.sty)`;
    const wrapEvery = (s: string, sep: string) => s.match(/.{1,79}/g)!.join(sep);
    for (const sep of ['\n', '\r\n']) {
      const out = sanitizeLog(wrapEvery(full, sep), '/tmp/w');
      expect(out, JSON.stringify(sep)).not.toContain('applicant');
    }
    const atName = `${'x'.repeat(79 - `/Users/jane-q`.length)}/Users/jane-q\n-applicant/file.tex`;
    expect(sanitizeLog(atName, '/tmp/w')).not.toContain('applicant');
    expect(sanitizeLog(`/home/${user}/x.tex`, '/tmp/w')).not.toContain('applicant');
  });
});
