/**
 * B1-06: the intermittent "Fatal error occurred, no output PDF file produced!" in the unit suite.
 *
 * Root cause: compile dirs live in the user's shared OS temp dir, and other Rozgar code sweeps that
 * dir. (1) A pre-B1-RB2-07 build (another worktree's `npm run test:e2e` launched it repeatedly while
 * `npm run check` ran) removes every `rozgar-tex-*` dir at startup with no age gate and no lock check,
 * so a live compile's cwd vanished under pdflatex. (2) In the current code a dir existed for a moment
 * without its owner lock (between `mkdtemp` and the lock write), so a sweep from another module
 * instance in the same process (a Vitest worker thread) or another instance in the same namespace
 * removed it too.
 *
 * These tests run a sweep at every step of a compile (deterministic barrier), and an old build's sweep
 * while TeX runs; all use private temp roots.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import * as realFs from 'node:fs/promises';
import { lstat, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as CompilerModule from '../../../src/main/resume/compiler';
import type { TexEngine } from '../../../src/main/resume/compiler';
import { COMPILE_TIMEOUT, texEngine } from '../../helpers/resume';

const posix = process.platform !== 'win32';
let root: string;
let scripts: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rozgar-b106-root-'));
  scripts = mkdtempSync(join(tmpdir(), 'rozgar-b106-engine-'));
});
afterEach(() => {
  vi.doUnmock('node:fs/promises');
  vi.resetModules();
  rmSync(root, { recursive: true, force: true });
  rmSync(scripts, { recursive: true, force: true });
});

function fakeEngine(body: string): TexEngine {
  const file = join(scripts, `pdflatex-${Math.random().toString(36).slice(2)}`);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o700);
  return { kind: 'pdflatex', path: file, distribution: 'texlive' };
}
const PDF_AND_EXIT = 'printf "%%PDF-1.4\\n%%%%EOF\\n" > resume.pdf || exit 3; exit 0';

/** The startup sweep of builds before B1-RB2-07 (verbatim logic): every `rozgar-tex-*` dir, no gate. */
async function oldBuildStartupSweep(dir: string): Promise<number> {
  let removed = 0;
  for (const name of await readdir(dir)) {
    if (!name.startsWith('rozgar-tex-')) continue;
    const p = join(dir, name);
    if (!(await lstat(p)).isDirectory()) continue;
    await rm(p, { recursive: true, force: true });
    removed += 1;
  }
  return removed;
}

type Compiler = typeof CompilerModule;
/** A fresh copy of the module: another Vitest worker thread / another Rozgar instance. */
async function freshCompiler(): Promise<Compiler> {
  vi.resetModules();
  return import('../../../src/main/resume/compiler');
}

/**
 * Loads `a` with every `node:fs/promises` call it makes preceded by `sweep()` (awaited). Whatever
 * window a compile dir has, the sweep runs inside it.
 */
async function compilerWithSweepBeforeEveryFsStep(sweep: () => Promise<unknown>): Promise<{ a: Compiler; steps: () => number }> {
  let inSweep = false;
  let steps = 0;
  const wrapped: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(realFs)) {
    wrapped[k] =
      typeof v === 'function'
        ? async (...args: unknown[]) => {
            if (!inSweep) {
              inSweep = true;
              try {
                steps += 1;
                await sweep();
              } finally {
                inSweep = false;
              }
            }
            return (v as (...a: unknown[]) => unknown)(...args);
          }
        : v;
  }
  vi.resetModules();
  vi.doMock('node:fs/promises', () => ({ ...wrapped, default: wrapped }));
  const a = await import('../../../src/main/resume/compiler');
  vi.doUnmock('node:fs/promises');
  return { a, steps: () => steps };
}

describe.skipIf(!posix)('B1-06: no sweep ever removes a live compile dir', () => {
  it('a sweep by another module instance of the same process (another worker thread), before every fs step of a compile', async () => {
    const b = await freshCompiler();
    let removed = 0;
    const { a, steps } = await compilerWithSweepBeforeEveryFsStep(async () => {
      removed += await b.startStartupTexSweep({ tmpRoot: root });
    });
    const r = await a.compileTex('x', { engine: fakeEngine(PDF_AND_EXIT), tmpRoot: root, timeoutMs: 10_000 });
    expect(steps()).toBeGreaterThan(4);
    expect(removed).toBe(0);
    expect(r.ok).toBe(true);
    expect(readdirSync(root)).toEqual([]);
  });

  it('the same, for two copies keyed with the same userData path (same namespace, no age gate)', async () => {
    const b = await freshCompiler();
    const { a } = await compilerWithSweepBeforeEveryFsStep(() => b.startStartupTexSweep({ tmpRoot: root, instanceKey: '/u/same' }));
    a.setTexInstanceKey('/u/same');
    const r = await a.compileTex('x', { engine: fakeEngine(PDF_AND_EXIT), tmpRoot: root, timeoutMs: 10_000 });
    expect(r.ok).toBe(true);
  });

  it('an old build’s startup sweep (no namespace, gate or lock check), before every fs step of a compile', async () => {
    let removed = 0;
    const { a } = await compilerWithSweepBeforeEveryFsStep(async () => {
      removed += await oldBuildStartupSweep(root);
    });
    const r = await a.compileTex('x', { engine: fakeEngine(PDF_AND_EXIT), tmpRoot: root, timeoutMs: 10_000 });
    expect(removed).toBe(0);
    expect(r.ok).toBe(true);
  });

  it('an old build’s startup sweep while the engine runs (the e2e-launch overlap seen in B1-06)', async () => {
    const { compileTex } = await freshCompiler();
    const started = join(scripts, 'started');
    const compiling = compileTex('x', { engine: fakeEngine(`touch "${started}"; sleep 0.4; ${PDF_AND_EXIT}`), tmpRoot: root, timeoutMs: 10_000 });
    while (!existsSync(started)) await new Promise((r) => setTimeout(r, 10));
    expect(await oldBuildStartupSweep(root)).toBe(0);
    expect((await compiling).ok).toBe(true);
  });

  it('crash leftovers are still removed by the startup sweep: dead-owner and lockless dirs, any age', async () => {
    const c = await freshCompiler();
    c.setTexInstanceKey('/u/C');
    const live = c.compileTex('x', { engine: fakeEngine(`sleep 0.4; ${PDF_AND_EXIT}`), tmpRoot: root, timeoutMs: 10_000 });
    await new Promise((r) => setTimeout(r, 150));
    const [liveName] = readdirSync(root);
    const prefix = liveName!.slice(0, liveName!.lastIndexOf('-') + 1);
    mkdirSync(join(root, `${prefix}dead`));
    writeFileSync(join(root, `${prefix}dead`, c.TEX_LOCK_FILE), '999999999:abcdef');
    mkdirSync(join(root, `${prefix}nolock`));
    writeFileSync(join(root, `${prefix}nolock`, 'resume.tex'), 'jane@example.com');
    const d = await freshCompiler();
    expect(await d.startStartupTexSweep({ tmpRoot: root, instanceKey: '/u/C' })).toBe(2);
    expect((await live).ok).toBe(true);
    expect(readdirSync(root)).toEqual([]);
  });

  it('staging dirs: a young lockless one is kept (its lock may be being written), a dead-owner one goes', async () => {
    const c = await freshCompiler();
    mkdirSync(join(root, `${c.TEX_STAGING_PREFIX}young`));
    mkdirSync(join(root, `${c.TEX_STAGING_PREFIX}dead`));
    writeFileSync(join(root, `${c.TEX_STAGING_PREFIX}dead`, c.TEX_LOCK_FILE), '999999999:abcdef');
    expect(await c.startStartupTexSweep({ tmpRoot: root, instanceKey: '/u/S' })).toBe(1);
    expect(readdirSync(root)).toEqual([`${c.TEX_STAGING_PREFIX}young`]);
    expect(await c.sweepOrphanedTexDirs({ tmpRoot: root, minAgeMs: 0, now: () => Date.now() + 120_000 })).toBe(1);
  });
});

describe.skipIf(!texEngine || !posix)('B1-06 with real pdflatex', () => {
  it(
    'an old build’s sweep while pdflatex runs no longer ends in "Fatal error occurred, no output PDF file produced!"',
    async () => {
      const { compileTex } = await freshCompiler();
      // ~0.3 s of TeX work, so the sweep lands while pdflatex is running.
      const tex = '\\documentclass{article}\\begin{document}\\count255=0 \\loop\\ifnum\\count255<300000 \\advance\\count255 by 1 \\repeat Hello\\end{document}';
      let done = false;
      const compiling = compileTex(tex, { engine: texEngine!, tmpRoot: root }).finally(() => {
        done = true;
      });
      const running = (): boolean => {
        for (const n of readdirSync(root)) if (existsSync(join(root, n, 'resume.log'))) return true;
        return false;
      };
      while (!done && !running()) await new Promise((r) => setTimeout(r, 2));
      expect(done).toBe(false);
      await oldBuildStartupSweep(root);
      const r = await compiling;
      expect(r.ok ? 'ok' : `${r.error.code}: ${r.error.logExcerpt}`).toBe('ok');
    },
    COMPILE_TIMEOUT,
  );
});
