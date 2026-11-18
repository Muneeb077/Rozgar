/**
 * Cover-letter PDF (M3-0b): fixed layout under the master's preamble + title block, every character
 * escaped (same escaper as the resume), sandboxed compile, letter ATS check. Compile tests are
 * skipped when no TeX engine is installed.
 */
import { describe, expect, it } from 'vitest';
import { assembleLetter, letterFraming } from '../../../src/main/tailoring/letter';
import { checkLetterAts, evaluateLetter } from '../../../src/main/resume/ats';
import { compileTex } from '../../../src/main/resume/compiler';
import { importTex } from '../../../src/main/resume/importer';
import { createResumeService, letterParagraphs, renderLetter } from '../../../src/main/resume';
import { render, renderHeader, selectAll } from '../../../src/main/resume/renderer';
import { defaultProfile } from '../../../src/shared/contracts';
import { COMPILE_TIMEOUT, readResumeFixture, texEngine } from '../../helpers/resume';

const master = readResumeFixture('master.tex');
const { items, template } = importTex(master);

const LETTER = [
  'Dear Acme Hiring Team,',
  'I am writing to apply for the Software Developer position at Acme in Toronto, ON.',
  'At Northwind I built a React dashboard used by 40 analysts and cut page load time by 35%. I wrote Playwright tests for the checkout flow.',
  'Thank you for your time and consideration.',
  'Sincerely,\nJordan Testperson',
].join('\n\n');

const failed = (r: { checks: { name: string; passed: boolean }[] }) => r.checks.filter((c) => !c.passed).map((c) => c.name);

describe('renderLetter', () => {
  it('uses the master preamble and the same title block as the resume, then the letter paragraphs', () => {
    const resume = render(template, items, selectAll(template, items));
    const letter = renderLetter(template, items, LETTER, { date: 'November 17, 2026' });
    expect(letter.tex.startsWith(template.preamble)).toBe(true);
    // Same title block as the resume (it follows the preamble in both).
    const header = renderHeader(template, items, () => undefined).tex;
    expect(header.length).toBeGreaterThan(20);
    expect(resume.tex.slice(template.preamble.length).startsWith(header)).toBe(true);
    expect(letter.tex.slice(template.preamble.length).startsWith(header)).toBe(true);
    expect(letter.tex.endsWith(template.closing)).toBe(true);
    expect(letter.expectations.contact).toEqual(resume.expectations.contact);
    expect(letter.expectations.paragraphs).toEqual([
      'November 17, 2026',
      'Dear Acme Hiring Team,',
      'I am writing to apply for the Software Developer position at Acme in Toronto, ON.',
      'At Northwind I built a React dashboard used by 40 analysts and cut page load time by 35%. I wrote Playwright tests for the checkout flow.',
      'Thank you for your time and consideration.',
      'Sincerely, Jordan Testperson',
    ]);
    // `35%` is escaped; the sign-off keeps its line break.
    expect(letter.tex).toContain('35\\%');
    expect(letter.tex).toContain('Sincerely,\\\\{}\nJordan Testperson'); // B3-B04: `\\{}` line break
  });

  it('escapes TeX in the letter: no control sequence from the text survives', () => {
    const evil = 'Dear Team,\n\n\\input{/etc/passwd} \\write18{rm -rf ~} $x^2$ #1 & {}_~ %comment\n\n\\begin{document}\\end{document}\\csname foo\\endcsname ^^5c';
    const r = renderLetter(template, items, evil, { date: '' });
    const body = r.tex.slice(r.tex.indexOf('\\exhyphenpenalty=10000'), r.tex.lastIndexOf(template.closing));
    for (const bad of ['\\input{', '\\write18', '\\begin{document}\\end', '\\csname', '^^5c', ' %comment']) expect(body).not.toContain(bad);
    expect(body).toContain('\\textbackslash{}input');
    expect(body).toContain('\\%comment');
  });

  it('splits paragraphs on blank lines, caps their number, ignores empty input', () => {
    expect(letterParagraphs('a\n\n\nb\nc\r\n\r\nd')).toEqual([['a'], ['b', 'c'], ['d']]);
    expect(letterParagraphs('   \n\n  ')).toEqual([]);
    expect(letterParagraphs(Array.from({ length: 100 }, (_, i) => `p${i}`).join('\n\n'))).toHaveLength(40);
  });
});

describe('evaluateLetter (no compile)', () => {
  const page = (lines: string[]) => ({
    pageCount: 1,
    pages: [
      {
        streamLines: lines.map((text, i) => ({ page: 1, y: 700 - i * 14, x: 72, text, height: 10 })),
        visualLines: lines.map((text, i) => ({ page: 1, y: 700 - i * 14, x: 72, text, height: 10 })),
        fonts: ['ABCDEF+CMR10'],
        imageCount: 0,
      },
    ],
  });
  const contact = { name: 'Jordan Testperson', email: 'jordan@example.com', phone: '(416) 555-0100', location: 'Toronto, ON' };
  const header = ['Jordan Testperson', 'jordan@example.com | (416) 555-0100 | Toronto, ON'];
  const body = 'I built a React dashboard used by 40 analysts and cut page load time by 35 percent in one quarter of work.';

  it('passes when every paragraph is found in order (line breaks, quotes and accents do not matter)', () => {
    const r = evaluateLetter(page([...header, 'Dear Acme Hiring Team,', 'I built a React dashboard used by 40 analysts and cut page', 'load time by 35 percent in one quarter of work.', 'Sincerely,', 'Jordan Testperson']), {
      contact,
      paragraphs: ['Dear Acme Hiring Team,', body, 'Sincerely, Jordan Testperson'],
    });
    expect(failed(r)).toEqual([]);
    expect(r.checks.map((c) => c.name)).not.toContain('headings_in_order');
  });

  it('fails letter_text when a paragraph is missing, altered or out of order', () => {
    const missing = evaluateLetter(page([...header, 'Dear Acme Hiring Team,', 'Sincerely, Jordan Testperson', body]), {
      contact,
      paragraphs: ['Dear Acme Hiring Team,', body, 'Sincerely, Jordan Testperson'],
    });
    expect(failed(missing)).toEqual(['letter_text']);
    const altered = evaluateLetter(page([...header, 'Dear Acme Hiring Team,', body.replace('40', '400')]), { contact, paragraphs: ['Dear Acme Hiring Team,', body] });
    expect(failed(altered)).toEqual(['letter_text']);
  });

  it('fails contact_line without the header', () => {
    const r = evaluateLetter(page(['Dear Acme Hiring Team,', body, body]), { contact, paragraphs: ['Dear Acme Hiring Team,'] });
    expect(failed(r)).toContain('contact_line');
  });
});

describe.skipIf(!texEngine)('cover-letter PDF compiled from the master fixture', () => {
  it(
    'a framed letter compiles to one page and passes the letter ATS check',
    async () => {
      const profile = { ...defaultProfile(), contact: { ...defaultProfile().contact, firstName: 'Jane', lastName: 'Example' } };
      const job = { id: 3, companyName: 'Acme', title: 'Software Developer', location: 'Toronto, ON', city: 'Toronto', province: 'ON' as const, remote: 'onsite' as const };
      const framing = letterFraming(job, profile, 'Jane Q. Example');
      const text = assembleLetter(framing, [LETTER.split('\n\n')[2]!], '');
      expect(text).toContain('Dear Acme Hiring Team,');
      const r = renderLetter(template, items, text);
      const compiled = await compileTex(r.tex, { engine: texEngine! });
      if (!compiled.ok) throw new Error(compiled.error.logExcerpt);
      const report = await checkLetterAts(compiled.pdf, r.expectations);
      expect(failed(report)).toEqual([]);
      expect(report.pageCount).toBe(1);
    },
    COMPILE_TIMEOUT,
  );

  it(
    'createResumeService().buildLetter: ok + passed; a letter too long for one page fails the check (never used)',
    async () => {
      const svc = createResumeService();
      const ok = await svc.buildLetter(template, items, LETTER);
      expect(ok.ok).toBe(true);
      if (ok.ok) expect(failed(ok.report)).toEqual([]);
      const long = Array.from({ length: 30 }, () => LETTER.split('\n\n')[2]!).join('\n\n');
      const tooLong = await svc.buildLetter(template, items, long);
      expect(tooLong.ok).toBe(true);
      if (tooLong.ok) expect(failed(tooLong.report)).toContain('single_page');
    },
    COMPILE_TIMEOUT * 2,
  );
});
