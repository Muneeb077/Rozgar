/**
 * ATS checker: the round trip passes, and each failure class is caught by a purpose-built bad PDF.
 * Bad fixtures are either `.tex` files in tests/fixtures/resume/ats/ or small, named edits of the
 * rendered master fixture (below). All compile tests are skipped when no TeX engine is installed.
 */
import { describe, expect, it } from 'vitest';
import type { AtsReport } from '../../../src/shared/contracts/tailoring';
import { AtsReportSchema } from '../../../src/shared/contracts/tailoring';
import { checkAts, evaluate, normalizeText, type AtsExpectations } from '../../../src/main/resume/ats';
import { compileTex } from '../../../src/main/resume/compiler';
import { importTex } from '../../../src/main/resume/importer';
import { render, selectAll } from '../../../src/main/resume/renderer';
import { createResumeService } from '../../../src/main/resume';
import { COMPILE_TIMEOUT, readResumeFixture, texEngine } from '../../helpers/resume';

const master = readResumeFixture('master.tex');
const { items, template } = importTex(master);
const good = render(template, items, selectAll(template, items));

async function pdfOf(tex: string): Promise<Uint8Array> {
  const r = await compileTex(tex, { engine: texEngine! });
  if (!r.ok) throw new Error(`compile failed: ${r.error.code}\n${r.error.logExcerpt}`);
  return r.pdf;
}

const failed = (report: AtsReport): string[] => report.checks.filter((c) => !c.passed).map((c) => c.name);

const SAM: AtsExpectations = {
  headings: ['SKILLS', 'WORK EXPERIENCE'],
  skills: ['Kubernetes', 'Terraform'],
  contact: { email: 'sam.placeholder@example.com', phone: '(555) 010-0199', location: 'Regina, SK' },
};

describe.skipIf(!texEngine)('ATS checker on compiled PDFs', () => {
  it(
    'round trip: fixture .tex → import → render (all items) → compile → ATS passes',
    async () => {
      const report = await checkAts(await pdfOf(good.tex), good.expectations);
      expect(AtsReportSchema.parse(report)).toEqual(report);
      expect(failed(report)).toEqual([]);
      expect(report.passed).toBe(true);
      expect(report.pageCount).toBe(1);
      expect(report.checks.map((c) => c.name)).toEqual([
        'single_page',
        'text_extractable',
        'no_images',
        'contact_line',
        'headings_in_order',
        'no_icon_glyphs',
        'no_split_words',
        'skills_verbatim',
        'reading_order',
      ]);
    },
    COMPILE_TIMEOUT,
  );

  it(
    'the service runs render → compile → check',
    async () => {
      const out = await createResumeService().build(template, items, selectAll(template, items));
      expect(out.ok && out.report.passed).toBe(true);
    },
    COMPILE_TIMEOUT,
  );

  it(
    'detects icon glyphs (Font Awesome + dingbats)',
    async () => {
      const tex = good.tex
        .replace('\\begin{document}', '\\usepackage{fontawesome5}\n\\usepackage{pifont}\n\\begin{document}')
        .replace('{GitHub}', '{\\faGithub\\ GitHub}')
        .replace('\\href{mailto:', '\\ding{41}~\\href{mailto:');
      const report = await checkAts(await pdfOf(tex), good.expectations);
      expect(failed(report)).toEqual(['no_icon_glyphs']);
      const detail = report.checks.find((c) => c.name === 'no_icon_glyphs')!.detail;
      expect(detail).toMatch(/U\+2709/);
      expect(detail).toMatch(/FontAwesome/);
    },
    COMPILE_TIMEOUT,
  );

  it(
    'detects two pages',
    async () => {
      const tex = good.tex.replace('\\end{document}', '\\newpage\nReferences available on request.\n\\end{document}');
      const report = await checkAts(await pdfOf(tex), good.expectations);
      expect(failed(report)).toEqual(['single_page']);
      expect(report.pageCount).toBe(2);
    },
    COMPILE_TIMEOUT,
  );

  it(
    'detects a keyword split across lines',
    async () => {
      const report = await checkAts(await pdfOf(readResumeFixture('ats/split-keyword.tex')), SAM);
      expect(failed(report)).toEqual(expect.arrayContaining(['no_split_words', 'skills_verbatim']));
      expect(failed(report)).not.toContain('contact_line');
      expect(report.checks.find((c) => c.name === 'skills_verbatim')!.detail).toContain('Kubernetes');
    },
    COMPILE_TIMEOUT,
  );

  it(
    'detects a missing email',
    async () => {
      const noEmail = items.filter((i) => i.id !== 'contact.email');
      const r = render(template, noEmail, selectAll(template, noEmail));
      const report = await checkAts(await pdfOf(r.tex), { ...r.expectations, contact: { ...r.expectations.contact } });
      expect(failed(report)).toEqual(['contact_line']);
      expect(report.checks.find((c) => c.name === 'contact_line')!.detail).toContain('email');
    },
    COMPILE_TIMEOUT,
  );

  it(
    'detects images (text in images is invisible)',
    async () => {
      const image = '\\noindent\\pdfliteral{q 400 0 0 200 0 0 cm BI /W 2 /H 2 /CS /G /BPC 8 /F /AHx ID 00FF00FF> EI Q}\n';
      const tex = good.tex.replace('\\section*{SKILLS}', `${image}\\section*{SKILLS}`);
      const report = await checkAts(await pdfOf(tex), good.expectations);
      expect(failed(report)).toContain('no_images');
    },
    COMPILE_TIMEOUT,
  );

  it(
    'detects headings out of order and a missing skill',
    async () => {
      const report = await checkAts(await pdfOf(good.tex), {
        ...good.expectations,
        headings: ['SKILLS', 'EDUCATION'],
        skills: [...good.expectations.skills, 'Kubernetes'],
      });
      expect(failed(report)).toEqual(['headings_in_order', 'skills_verbatim']);
    },
    COMPILE_TIMEOUT,
  );

  it(
    'detects a two-column reading order',
    async () => {
      const report = await checkAts(await pdfOf(readResumeFixture('ats/two-columns.tex')), SAM);
      expect(failed(report)).toContain('reading_order');
    },
    COMPILE_TIMEOUT,
  );
});

describe('ATS checker without TeX', () => {
  it('fails an unreadable or oversized PDF', async () => {
    const bad = await checkAts(new TextEncoder().encode('not a pdf'), good.expectations);
    expect(bad).toMatchObject({ passed: false, pageCount: 0 });
    expect(bad.checks[0]!.name).toBe('pdf_readable');
    const big = await checkAts(new Uint8Array(100), good.expectations, { maxBytes: 10 });
    expect(big.checks[0]!.detail).toContain('larger than');
  });

  it('evaluate() flags private-use glyphs and hyphen splits from extracted text', () => {
    const line = (y: number, text: string) => ({ page: 1, y, x: 50, text, height: 10 });
    const lines = [
      line(800, 'Sam Placeholder'),
      line(785, 'sam@example.com | (555) 010-0199 | Regina, SK \uF09B'),
      line(760, 'SKILLS'),
      line(745, 'Orchestration with Kuber-'),
      line(730, 'netes'),
      line(715, 'x'.repeat(250)),
    ];
    const report = evaluate(
      { pageCount: 1, pages: [{ streamLines: lines, visualLines: lines, fonts: ['ABCDEF+CMR10'], imageCount: 0 }] },
      { headings: ['SKILLS'], skills: ['Kubernetes'], contact: {} },
    );
    expect(failed(report)).toEqual(['no_icon_glyphs', 'no_split_words', 'skills_verbatim']);
  });

  it('normalizeText splits ligatures and straightens quotes', () => {
    expect(normalizeText('ﬁle Dean’s  “x” 2–4')).toBe('file Dean\'s "x" 2-4');
  });
});
