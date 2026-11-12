/**
 * M1 retest B2: B1-RB05 (final disk-usage check) and RetestB note 2 (startup sweep without an age
 * gate) against concurrent compiles. Fake POSIX "engines" (shell scripts), so no TeX is needed.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TexEngine } from '../../../src/main/resume/compiler';

const posix = process.platform !== 'win32';
let root: string;
let scripts: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rozgar-rb2-tex-'));
  scripts = mkdtempSync(join(tmpdir(), 'rozgar-rb2-engine-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(scripts, { recursive: true, force: true });
});

let n = 0;
function fakeEngine(body: string): TexEngine {
  const file = join(scripts, `pdflatex${(n += 1)}`);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o700);
  return { kind: 'pdflatex', path: file, distribution: 'texlive' };
}
const PDF_AND_EXIT = 'printf "%%PDF-1.4\\n%%%%EOF\\n" > resume.pdf; exit 0';

/** A fresh copy of the module (its own `activeDirs` / `startupSweep`): one Rozgar process. */
async function freshCompiler() {
  vi.resetModules();
  return import('../../../src/main/resume/compiler');
}

describe.skipIf(!posix)('B1-RB05 retest: final disk check', () => {
  it('a sparse file with a huge apparent size counts (no "it is only holes" bypass)', async () => {
    const { compileTex } = await freshCompiler();
    const engine = fakeEngine(`dd if=/dev/zero of=sparse.bin bs=1 count=1 seek=104857600 2>/dev/null; ${PDF_AND_EXIT}`);
    const r = await compileTex('x', { engine, tmpRoot: root, maxDiskBytes: 2 * 1024 * 1024, diskCheckIntervalMs: 5_000, timeoutMs: 10_000 });
    expect(r).toMatchObject({ ok: false, error: { code: 'output_too_large' } });
  });

  it('a burst split over many directories right before exit is counted', async () => {
    const { compileTex } = await freshCompiler();
    const engine = fakeEngine(`for i in 1 2 3 4 5 6 7 8; do mkdir -p a$i/b/c; head -c 524288 /dev/zero > a$i/b/c/f; done; ${PDF_AND_EXIT}`);
    const r = await compileTex('x', { engine, tmpRoot: root, maxDiskBytes: 2 * 1024 * 1024, diskCheckIntervalMs: 5_000, timeoutMs: 10_000 });
    expect(r).toMatchObject({ ok: false, error: { code: 'output_too_large' } });
    expect(readdirSync(root)).toEqual([]);
  });

  it('exactly at the cap is still accepted (no off-by-one refusal)', async () => {
    const { compileTex } = await freshCompiler();
    const engine = fakeEngine(`head -c 1000000 /dev/zero > a.bin; ${PDF_AND_EXIT}`);
    const r = await compileTex('x', { engine, tmpRoot: root, maxDiskBytes: 1_100_000, diskCheckIntervalMs: 5_000, timeoutMs: 10_000 });
    expect(r.ok).toBe(true);
  });
});

describe.skipIf(!posix)('note 2 retest: startup sweep vs concurrent compiles (one process)', () => {
  it('a compile started while the startup sweep is still running waits for it and is not swept', async () => {
    const { compileTex, startStartupTexSweep } = await freshCompiler();
    for (let i = 0; i < 200; i += 1) {
      const d = join(root, `rozgar-tex-orphan${i}`);
      mkdirSync(d);
      writeFileSync(join(d, 'resume.tex'), 'jane@example.com');
    }
    const sweep = startStartupTexSweep({ tmpRoot: root });
    const engine = fakeEngine(`sleep 0.2; ${PDF_AND_EXIT}`);
    const [removed, r] = await Promise.all([sweep, compileTex('x', { engine, tmpRoot: root, timeoutMs: 10_000 })]);
    expect(removed).toBe(200);
    expect(r.ok).toBe(true);
    expect(readdirSync(root)).toEqual([]);
  });

  it('a sweep started while a compile is already running skips the live dir', async () => {
    const { compileTex, startStartupTexSweep } = await freshCompiler();
    const engine = fakeEngine(`sleep 0.6; ${PDF_AND_EXIT}`);
    const compiling = compileTex('x', { engine, tmpRoot: root, timeoutMs: 10_000 });
    await new Promise((r) => setTimeout(r, 200));
    expect(readdirSync(root)).toHaveLength(1);
    expect(await startStartupTexSweep({ tmpRoot: root })).toBe(0);
    expect((await compiling).ok).toBe(true);
  });

  it('many concurrent compiles racing one sweep all succeed', async () => {
    const { compileTex, startStartupTexSweep } = await freshCompiler();
    const engine = fakeEngine(`sleep 0.1; ${PDF_AND_EXIT}`);
    const compiles = Array.from({ length: 8 }, () => compileTex('x', { engine, tmpRoot: root, timeoutMs: 10_000 }));
    const sweeps = Array.from({ length: 4 }, () => startStartupTexSweep({ tmpRoot: root }));
    const results = await Promise.all(compiles);
    await Promise.all(sweeps);
    expect(results.every((r) => r.ok)).toBe(true);
  });
});

describe.skipIf(!posix)('B1-RB2-07: the startup sweep of a second Rozgar process', () => {
  it('B1-RB2-07 (fixed) leaves the live compile dir of another running instance alone (lock file)', async () => {
    const a = await freshCompiler();
    const b = await freshCompiler();
    expect(a).not.toBe(b);
    const engine = fakeEngine(`sleep 0.6; ${PDF_AND_EXIT}`);
    const compiling = a.compileTex('x', { engine, tmpRoot: root, timeoutMs: 10_000 });
    await new Promise((r) => setTimeout(r, 200));
    const swept = await b.startStartupTexSweep({ tmpRoot: root });
    const r = await compiling;
    expect(swept).toBe(0);
    expect(r.ok).toBe(true);
  });
  it('B1-RB2-07 (fixed) namespaced instances: B sweeps only its own namespace, A compiles fine', async () => {
    const a = await freshCompiler();
    a.setTexInstanceKey('/u/A');
    const b = await freshCompiler();
    const engine = fakeEngine(`sleep 0.6; ${PDF_AND_EXIT}`);
    const compiling = a.compileTex('x', { engine, tmpRoot: root, timeoutMs: 10_000 });
    await new Promise((r) => setTimeout(r, 200));
    const [live] = readdirSync(root);
    expect(live!.startsWith(`rozgar-texjob-${a.texNamespaceFor('/u/A')}-`)).toBe(true);
    // B's own orphan (dead owner) and a lockless crash leftover are removed; A's dir is not.
    const bPrefix = `rozgar-tex-${b.texNamespaceFor('/u/B')}-`;
    mkdirSync(join(root, `${bPrefix}dead01`));
    writeFileSync(join(root, `${bPrefix}dead01`, b.TEX_LOCK_FILE), '999999999:abcdef');
    mkdirSync(join(root, `${bPrefix}crash1`));
    expect(await b.startStartupTexSweep({ tmpRoot: root, instanceKey: '/u/B' })).toBe(2);
    expect((await compiling).ok).toBe(true);
  });
  it('B1-RB2-07 (fixed) a namespaced instance age-gates legacy (un-namespaced) dirs', async () => {
    const c = await freshCompiler();
    mkdirSync(join(root, 'rozgar-tex-young1'));
    expect(await c.startStartupTexSweep({ tmpRoot: root, instanceKey: '/u/C' })).toBe(0);
    expect(await c.sweepOrphanedTexDirs({ tmpRoot: root, minAgeMs: 0, now: () => Date.now() + 120_000 })).toBe(1);
  });
  it('control: existsSync import is used', () => expect(existsSync(root)).toBe(true));
});
