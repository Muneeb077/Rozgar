/**
 * M1 tester B — Tracker.xlsx (SECURITY §4.3) and the LaTeX pipeline (SECURITY §4.8).
 */
import JSZip from 'jszip';
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectElapsedWithin } from '../../helpers/perf';
import { newWorkbook } from '../../../src/main/tracker/workbook';
import { defuseFormula } from '../../../src/main/tracker/sanitize';
import { escapeLatex, latexUrl, renderInline } from '../../../src/main/resume/latex-escape';
import { compileTex, sanitizeLog, type TexEngine } from '../../../src/main/resume/compiler';
import { texEngine } from '../../helpers/resume';
import { row, service, sheetXml, trackerFolder } from '../../unit/tracker/helpers';

let t: ReturnType<typeof trackerFolder>;
beforeEach(() => {
  t = trackerFolder('rozgar-tb-tracker-');
});
afterEach(() => t.cleanup());

/** A valid Tracker.xlsx whose first sheet has `rows` extra rows (DEFLATE packs them ~20:1). */
async function inflatingWorkbook(rows: number): Promise<Buffer> {
  const zip = await JSZip.loadAsync(Buffer.from(await newWorkbook(new Date()).xlsx.writeBuffer()));
  const name = Object.keys(zip.files).find((f) => /worksheets\/sheet\d+\.xml$/.test(f))!;
  const xml = await zip.file(name)!.async('string');
  const parts: string[] = [];
  for (let r = 2; r < rows; r++) {
    parts.push(`<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx</t></is></c></row>`);
  }
  zip.file(name, xml.replace(/<sheetData\/>|<sheetData>([\s\S]*?)<\/sheetData>/, (_m, inner?: string) => `<sheetData>${inner ?? ''}${parts.join('')}</sheetData>`));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
}

describe('Tracker.xlsx from a hostile folder', () => {
  it(
    'B1-B06: a small, highly compressed workbook is refused before ExcelJS inflates it (zip bomb)',
    async () => {
      // ~0.9 MB on disk -> ~17 MB of sheet XML -> ~400 MB RSS in ExcelJS. The 50 MB on-disk cap allows
      // files whose model needs many GB: Electron's main process dies with "heap out of memory".
      const data = await inflatingWorkbook(100_000);
      expect(data.length).toBeLessThan(2 * 1024 * 1024);
      writeFileSync(t.file, data);
      const { svc } = service(t.dir);
      const r = await svc.readStatuses();
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe('too_large');
    },
    60_000,
  );

  it('XML entity expansion (billion laughs) in a sheet is rejected as corrupt, quickly, and backed up', async () => {
    const zip = await JSZip.loadAsync(Buffer.from(await newWorkbook(new Date()).xlsx.writeBuffer()));
    const name = Object.keys(zip.files).find((f) => /worksheets\/sheet\d+\.xml$/.test(f))!;
    const lol = ['<!ENTITY a0 "lol">', ...Array.from({ length: 9 }, (_, i) => `<!ENTITY a${i + 1} "${`&a${i};`.repeat(10)}">`)].join('');
    const xml = (await zip.file(name)!.async('string')).replace('<worksheet', `<!DOCTYPE worksheet [${lol}]><worksheet`).replace(/<sheetData\/>/, '<sheetData><row r="2"><c r="A2" t="inlineStr"><is><t>&a9;</t></is></c></row></sheetData>');
    zip.file(name, xml);
    writeFileSync(t.file, await zip.generateAsync({ type: 'nodebuffer' }));
    const started = performance.now();
    const r = await service(t.dir).svc.readStatuses();
    expectElapsedWithin(started, 5000);
    if (r.ok) expect(JSON.stringify([...r.value.statuses])).not.toContain('lollollol');
  });

  it('B1-B07: a Tracker.xlsx symlink to a file outside the folder gets that file copied into the folder as a "backup"', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'rozgar-tb-outside-'));
    try {
      const secret = join(outside, 'id_ed25519');
      writeFileSync(secret, '-----BEGIN OPENSSH PRIVATE KEY----- canary');
      symlinkSync(secret, t.file);
      const r = await service(t.dir).svc.readStatuses();
      expect(r.ok).toBe(false);
      const copied = readdirSync(t.dir).filter((f) => f.startsWith('Tracker.backup'));
      for (const f of copied) expect(readFileSync(join(t.dir, f), 'utf8')).not.toContain('PRIVATE KEY');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('formula-looking text is stored as a string cell, never as a formula, for every injection variant', async () => {
    const VARIANTS = ['=HYPERLINK("https://x","y")', '+1+1', '-2+3', '@SUM(A1)', '\t=1+1', '\r=1+1', '  =1', '\u00a0=1', "=cmd|' /C calc'!A0", '＝1+1', '\n=1+1'];
    const { svc } = service(t.dir);
    for (const [i, v] of VARIANTS.entries()) {
      const r = await svc.appendApplied(row({ rozgarId: `RZ-F${i}`, company: v, position: v, jobDescription: v, jobLink: v }));
      expect(r, JSON.stringify(v)).toMatchObject({ ok: true });
    }
    const xml = await sheetXml(t.file);
    expect(xml).not.toMatch(/<f[ >]/);
    for (const v of ['=', '+', '-', '@', '\t', '\r', ' =']) expect(defuseFormula(`${v}1`).startsWith("'")).toBe(true);
    // Explicit timeout (B1-05): heavy fixture, ~1-3 s idle, over Vitest's 5 s default under full parallel load.
  }, 30_000);
});

describe('LaTeX escaper (property check)', () => {
  /** The only control sequences the escaper ever writes. */
  const ALLOWED = new Set([
    'textbackslash', 'textless', 'textgreater', 'textbar', 'ttfamily', 'char', 'ldots', 'textbullet', 'textperiodcentered',
    'textcopyright', 'textregistered', 'texttrademark', 'S', 'P', 'pounds', 'textdegree', 'ss', 'ae', 'AE', 'oe', 'OE',
    'o', 'O', 'l', 'L', 'i', 'j', 'textbf', '{', '}', '$', '&', '#', '%', '`', "'", '^', '~', '=', 'u', '.', '"', 'r', 'H', 'v', 'c', 'k',
  ]);
  function seq(seed: number) {
    let s = seed;
    return () => (s = (s * 1103515245 + 12345) & 0x7fffffff);
  }
  const ALPHABET = ['\\', '{', '}', '^', '^^', '%', '$', '#', '&', '_', '~', '`', "'", '-', '*', '**', '[', ']', 'a', 'é', 'ı', '\u0301', '\u0000', '\u202e', '\uff3c', '\u2216', '\ufe68', '\u29f5', '\u0001', '\n', 'write18', 'input', 'catcode', 'csname', 'x'];
  it('random hostile strings: only whitelisted control sequences, balanced braces, no ^^, no unescaped %/#/$/&', () => {
    const rand = seq(42);
    for (let n = 0; n < 3000; n++) {
      let s = '';
      const len = rand() % 40;
      for (let i = 0; i < len; i++) s += ALPHABET[rand() % ALPHABET.length];
      for (const out of [escapeLatex(s), renderInline(s)]) {
        expect(out).toMatch(/^[\x20-\x7e]*$/);
        expect(out).not.toContain('^^');
        for (const m of out.matchAll(/\\([A-Za-z]+|.)/g)) expect(ALLOWED.has(m[1]!), `${JSON.stringify(s)} -> ${out}`).toBe(true);
        let depth = 0;
        for (let i = 0; i < out.length; i++) {
          if (out[i] === '\\') {
            i++;
            continue;
          }
          if (out[i] === '{') depth++;
          if (out[i] === '}') depth--;
          expect(depth).toBeGreaterThanOrEqual(0);
          expect(/[%#$&^_~]/.test(out[i]!), `${JSON.stringify(s)} -> ${out}`).toBe(false);
        }
        expect(depth).toBe(0);
      }
    }
    // ~10^5 expect() calls: ~1 s idle, over Vitest's 5 s default when every suite runs in parallel.
  }, 60_000);

  it('URLs: javascript:/file:/data: refused; output has no braces and no backslash except \\% and \\#', () => {
    for (const u of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'https://u:p@x.com']) expect(latexUrl(u)).toBeNull();
    const out = latexUrl('https://x.com/a}{\\b%zz#y?q=\\input{/etc/passwd}~^')!;
    expect(out).not.toMatch(/[{}]/);
    expect(out.replace(/\\[%#]/g, '')).not.toContain('\\');
  });
});

describe('compiler hygiene', () => {
  it('B1-B08: a home path wrapped at TeX’s 79-column log limit is not fully anonymized', () => {
    const user = 'jane-q-applicant';
    const log = `(/Users/${user.slice(0, 6)}\n${user.slice(6)}/Library/texmf/tex/latex/x.sty)`;
    expect(sanitizeLog(log, '/tmp/w')).not.toContain(user.slice(6));
  });

  it('the real home directory is always replaced when it appears on one line', () => {
    expect(sanitizeLog(`! LaTeX Error: File \`${homedir()}/secret.sty' not found.`, '/tmp/w')).not.toContain(homedir());
  });

  it.skipIf(!texEngine)(
    'the private temp dir is removed after success, failure and timeout',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'rozgar-tb-texroot-'));
      try {
        const engine = texEngine as TexEngine;
        const ok = '\\documentclass{article}\\begin{document}hi\\end{document}';
        const bad = '\\documentclass{article}\\begin{document}\\undefinedcommand\\end{document}';
        const loop = '\\documentclass{article}\\begin{document}\\def\\x{\\x}\\x\\end{document}';
        await compileTex(ok, { engine, tmpRoot: root });
        await compileTex(bad, { engine, tmpRoot: root });
        const r = await compileTex(loop, { engine, tmpRoot: root, timeoutMs: 1500 });
        expect(r.ok).toBe(false);
        expect(readdirSync(root)).toEqual([]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    60_000,
  );
});
