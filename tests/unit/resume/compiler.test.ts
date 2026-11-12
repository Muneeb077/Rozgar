import { describe, expect, it } from 'vitest';
import { expectElapsedWithin } from '../../helpers/perf';
import {
  compileTex,
  detectTexEngine,
  engineArgs,
  logExcerpt,
  sandboxEnv,
  sanitizeLog,
  type TexEngine,
} from '../../../src/main/resume/compiler';
import { COMPILE_TIMEOUT, texEngine } from '../../helpers/resume';

const only = (files: string[]) => (f: string) => Promise.resolve(files.includes(f));

describe('detectTexEngine', () => {
  it('finds pdflatex in a known macOS dir even when PATH lacks it (GUI apps)', async () => {
    const engine = await detectTexEngine({
      platform: 'darwin',
      env: { PATH: '/usr/bin:/bin' },
      isExecutable: only(['/Library/TeX/texbin/pdflatex']),
      versionOf: () => Promise.resolve('pdfTeX 3.14 (TeX Live 2023)'),
    });
    expect(engine).toEqual({ kind: 'pdflatex', path: '/Library/TeX/texbin/pdflatex', distribution: 'texlive' });
  });

  it('prefers pdflatex on PATH and recognises MiKTeX on Windows', async () => {
    const engine = await detectTexEngine({
      platform: 'win32',
      env: { PATH: 'C:\\tools;C:\\MiKTeX\\bin', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' },
      isExecutable: only(['C:\\MiKTeX\\bin\\pdflatex.exe']),
      versionOf: () => Promise.resolve('MiKTeX-pdfTeX 4.10 (MiKTeX 22.1)'),
    });
    expect(engine).toEqual({ kind: 'pdflatex', path: 'C:\\MiKTeX\\bin\\pdflatex.exe', distribution: 'miktex' });
  });

  it('falls back to Tectonic (PATH, then bundled), else null', async () => {
    const versionOf = () => Promise.resolve('');
    expect(
      await detectTexEngine({ platform: 'linux', env: { PATH: '/opt/t' }, isExecutable: only(['/opt/t/tectonic']), versionOf }),
    ).toEqual({ kind: 'tectonic', path: '/opt/t/tectonic', distribution: 'unknown' });
    expect(
      await detectTexEngine({ platform: 'linux', env: { PATH: '' }, bundledTectonic: '/app/tectonic', isExecutable: only(['/app/tectonic']), versionOf }),
    ).toMatchObject({ kind: 'tectonic', path: '/app/tectonic' });
    expect(await detectTexEngine({ platform: 'linux', env: { PATH: '/x' }, isExecutable: only([]), versionOf })).toBeNull();
  });

  it('ignores relative PATH entries', async () => {
    const engine = await detectTexEngine({ platform: 'linux', env: { PATH: '.:bin' }, isExecutable: () => Promise.resolve(true), versionOf: () => Promise.resolve('') });
    expect(engine?.path).toBe('/usr/bin/pdflatex');
  });
});

describe('sandbox settings', () => {
  it('pdflatex (TeX Live) runs without shell escape, non-interactive, no first-line parsing', () => {
    const args = engineArgs({ kind: 'pdflatex', path: 'pdflatex', distribution: 'texlive' }, '/w');
    expect(args).toEqual(expect.arrayContaining(['-no-shell-escape', '-no-parse-first-line', '-interaction=nonstopmode', '-halt-on-error']));
    expect(args).not.toContain('-shell-escape');
    expect(args.at(-1)).toBe('resume.tex');
  });

  it('MiKTeX disables write18 and the package installer; Tectonic is untrusted and offline', () => {
    expect(engineArgs({ kind: 'pdflatex', path: 'p', distribution: 'miktex' }, '/w')).toEqual(
      expect.arrayContaining(['--disable-write18', '--disable-installer']),
    );
    expect(engineArgs({ kind: 'tectonic', path: 't', distribution: 'unknown' }, '/w')).toEqual(
      expect.arrayContaining(['--untrusted', '--only-cached']),
    );
  });

  it('passes an allowlisted environment with paranoid file access', () => {
    const env = sandboxEnv({ PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'sk-x', SECRET: 'y', TEXINPUTS: '/etc//' }, '/w');
    expect(env).toEqual({
      PATH: '/bin',
      HOME: '/h',
      TMPDIR: '/w',
      TEMP: '/w',
      TMP: '/w',
      TEXMFOUTPUT: '/w',
      max_print_line: '10000',
      openin_any: 'p',
      openout_any: 'p',
      shell_escape: 'f',
    });
  });

  it('log excerpts hide the temp dir and user directories', () => {
    const log = 'This is pdfTeX\n(/private/tmp/rozgar-tex-abc/resume.tex\n./resume.tex:12: Undefined control sequence.\nl.12 \\foo\n/Users/someone/Library/texmf/x.sty\nC:\\Users\\someone\\x';
    const ex = logExcerpt(log, '/private/tmp/rozgar-tex-abc');
    expect(ex).toContain('./resume.tex:12: Undefined control sequence.');
    expect(ex).not.toContain('rozgar-tex-abc');
    expect(ex).not.toContain('someone');
    expect(sanitizeLog('/home/bob/x', '/w')).toBe('~/x');
  });
});

describe.skipIf(!texEngine)('compileTex', () => {
  const engine = texEngine as TexEngine;
  const doc = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

  it(
    'compiles a document to a PDF',
    async () => {
      const r = await compileTex(doc('Hello'), { engine });
      expect(r.ok).toBe(true);
      if (r.ok) expect(new TextDecoder().decode(r.pdf.slice(0, 5))).toBe('%PDF-');
    },
    COMPILE_TIMEOUT,
  );

  it(
    'returns a clear error with a log excerpt on TeX errors',
    async () => {
      const r = await compileTex(doc('\\undefinedmacro'), { engine });
      expect(r).toMatchObject({ ok: false, error: { code: 'failed' } });
      if (!r.ok) {
        expect(r.error.logExcerpt).toContain('Undefined control sequence');
        expect(r.error.logExcerpt).not.toMatch(/rozgar-tex/);
      }
    },
    COMPILE_TIMEOUT,
  );

  it(
    'kills a run that exceeds the timeout',
    async () => {
      const started = performance.now();
      const r = await compileTex(doc('\\def\\x{\\x}\\x'), { engine, timeoutMs: 1500 });
      expect(r).toMatchObject({ ok: false, error: { code: 'timeout' } });
      expectElapsedWithin(started, 10_000);
    },
    COMPILE_TIMEOUT,
  );

  it(
    'enforces the PDF size cap and the input cap',
    async () => {
      expect(await compileTex(doc('Hello'), { engine, maxPdfBytes: 100 })).toMatchObject({ ok: false, error: { code: 'output_too_large' } });
      expect(await compileTex('x'.repeat(200), { engine, maxTexBytes: 100 })).toMatchObject({ ok: false, error: { code: 'input_too_large' } });
    },
    COMPILE_TIMEOUT,
  );

  it(
    'reports a missing engine binary as spawn_failed',
    async () => {
      const r = await compileTex(doc('x'), { engine: { kind: 'pdflatex', path: '/nonexistent/pdflatex', distribution: 'texlive' } });
      expect(r).toMatchObject({ ok: false, error: { code: 'spawn_failed' } });
    },
    COMPILE_TIMEOUT,
  );
});
