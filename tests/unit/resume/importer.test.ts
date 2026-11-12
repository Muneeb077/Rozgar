import { describe, expect, it } from 'vitest';
import { ContentItemSchema, type ContentItem } from '../../../src/shared/contracts/content';
import { importTex, TexImportError } from '../../../src/main/resume/importer';
import { ResumeTemplateSchema } from '../../../src/main/resume/template';
import { poolSkills } from '../../../src/main/resume/skills';
import { decodeTex } from '../../../src/main/resume/tex-decode';
import { readResumeFixture } from '../../helpers/resume';

const master = readResumeFixture('master.tex');
const byId = (items: ContentItem[], id: string): ContentItem => {
  const item = items.find((i) => i.id === id);
  if (!item) throw new Error(`missing ${id}; have ${items.map((i) => i.id).join(', ')}`);
  return item;
};

/** Removes a `\section*{NAME}` block (up to the next section or \end{document}). */
function withoutSection(src: string, name: string): string {
  const start = src.indexOf(`\\section*{${name}}`);
  const next = src.indexOf('\\section*{', start + 10);
  const end = next < 0 ? src.indexOf('\\end{document}') : next;
  return src.slice(0, start) + src.slice(end);
}

describe('importTex on the master fixture', () => {
  const result = importTex(master, { sourceName: 'master.tex' });
  const { items, template, warnings } = result;

  it('imports without warnings and every item satisfies the contract', () => {
    expect(warnings).toEqual([]);
    for (const item of items) expect(() => ContentItemSchema.parse(item)).not.toThrow();
    expect(() => ResumeTemplateSchema.parse(template)).not.toThrow();
  });

  it('reads the contact block', () => {
    expect(byId(items, 'contact').text).toBe('Jane Q. Example');
    const children = items.filter((i) => i.parentId === 'contact').map((i) => [i.id, i.text, i.fields.url ?? i.fields.location ?? '']);
    expect(children).toEqual([
      ['contact.email', 'jane.example@example.com', 'mailto:jane.example@example.com'],
      ['contact.phone', '(555) 010-0147', ''],
      ['contact.location', 'Halifax, NS', 'Halifax, NS'],
      ['contact.github', 'GitHub', 'https://github.com/example-jane'],
      ['contact.linkedin', 'LinkedIn', 'https://www.linkedin.com/in/example-jane/'],
      ['contact.portfolio', 'Portfolio', 'https://example.org/portfolio'],
    ]);
    expect(template.contactSeparator).toBe(' \\ $|$ \\ ');
  });

  it('reads education with GPA detail and awards', () => {
    const edu = byId(items, 'edu-atlantic-coast-university-2019');
    expect(edu.fields).toEqual({
      title: 'Bachelor of Science in Computer Science',
      org: 'Atlantic Coast University',
      startDate: 'Sep 2019',
      endDate: 'Apr 2023',
    });
    expect(edu.text).toBe('**GPA:** 3.70/4.0');
    const award = byId(items, 'edu-atlantic-coast-university-2019.a1');
    expect(award).toMatchObject({ section: 'award', parentId: edu.id, text: 'Faculty of Science Dean’s List 2020–22' });
  });

  it('reads experience with org, location, dates and bold bullets', () => {
    const exp = byId(items, 'exp-lighthouse-data-systems-2024');
    expect(exp.fields).toEqual({
      title: 'Software Developer',
      org: 'Lighthouse Data Systems',
      location: 'Toronto, ON',
      startDate: 'March 2024',
      endDate: 'Present',
    });
    const bullets = items.filter((i) => i.parentId === exp.id);
    expect(bullets.map((b) => b.id)).toEqual([1, 2, 3, 4].map((n) => `${exp.id}.b${n}`));
    expect(bullets[0]!.text).toContain('**48** unit tests in **C++** with **Google Test**');
    expect(bullets[0]!.text).toContain('**95%** code coverage');
    const second = byId(items, 'exp-harbour-imaging-lab-atlantic-coast-2021');
    expect(second.fields.org).toBe('Harbour Imaging Lab – Atlantic Coast University');
    expect(second.fields.location).toBe('Halifax, NS');
  });

  it('reads project rows inside tabularx/multicolumn', () => {
    expect(byId(items, 'proj-chess-arena').fields).toEqual({ title: 'Chess Arena' });
    expect(items.filter((i) => i.parentId === 'proj-pantrypal')).toHaveLength(3);
    expect(byId(items, 'proj-chess-arena.b3').text).toBe(
      'Added **JWT**/**OAuth** auth, rate limiting, ratings and leaderboards, tested with **Playwright** two-player end-to-end tests.',
    );
  });

  it('reads skills groups and exposes the verbatim skill list', () => {
    const groups = items.filter((i) => i.section === 'skills');
    expect(groups.map((g) => g.fields.title)).toEqual(['Programming Languages', 'Frontend', 'Backend', 'Databases', 'Testing / DevOps']);
    expect(poolSkills(items)).toContain('C++');
    expect(poolSkills(items)).toContain('Google Test');
    expect(poolSkills(items)).toHaveLength(30);
  });

  it('records source refs with line numbers and orders', () => {
    expect(byId(items, 'contact.email').source).toEqual({ kind: 'tex', ref: `master.tex:${master.split('\n').findIndex((l) => l.includes('mailto:')) + 1}` });
    for (const i of items) expect(i.source.ref).toMatch(/^master\.tex:\d+$/);
    expect(items.filter((i) => i.section === 'experience' && i.parentId === null).map((i) => i.order)).toEqual([0, 1]);
  });

  it('gives stable ids across imports', () => {
    expect(importTex(master).items.map((i) => i.id)).toEqual(items.map((i) => i.id));
  });

  it('builds a template with named slots and the preamble verbatim', () => {
    expect(template.preamble.endsWith('\\begin{document}\n')).toBe(true);
    expect(template.preamble).toContain('\\usepackage[none]{hyphenat}');
    expect(template.header).toContain('\\Huge{\u0001name\u0002}');
    expect(template.header).toContain('\u0001contact\u0002 \\\\');
    expect(template.sections.map((s) => (s.kind === 'content' ? s.section : s.kind))).toEqual(['education', 'experience', 'project', 'skills']);
    // No personal values left in the template.
    const json = JSON.stringify(template);
    for (const value of ['Jane', 'Lighthouse', 'Chess Arena', 'JavaScript', '010-0147', 'Halifax']) expect(json).not.toContain(value);
  });
});

describe('importTex edge cases', () => {
  it('handles missing sections', () => {
    const src = withoutSection(withoutSection(master, 'PROJECTS'), 'EDUCATION');
    const r = importTex(src);
    expect(r.warnings).toEqual([]);
    expect(r.items.some((i) => i.section === 'project' || i.section === 'education')).toBe(false);
    expect(r.template.sections.map((s) => (s.kind === 'content' ? s.section : 'static'))).toEqual(['experience', 'skills']);
  });

  it('keeps unknown sections verbatim with a warning', () => {
    const src = master.replace(
      '\\section*{SKILLS}',
      '\\section*{VOLUNTEERING}\nOrganised a weekly coding club for 20 students.\\\\\n\n\\section*{SKILLS}',
    );
    const r = importTex(src);
    expect(r.warnings.some((w) => w.includes('VOLUNTEERING') && w.includes('kept as written'))).toBe(true);
    const stat = r.template.sections.find((s) => s.kind === 'static');
    expect(stat).toMatchObject({ kind: 'static', heading: 'VOLUNTEERING' });
    expect(stat && stat.kind === 'static' && stat.raw).toContain('weekly coding club');
  });

  it('imports a summary and a top-level awards section', () => {
    const src = master
      .replace('\\section*{EDUCATION}', '\\section*{SUMMARY}\nDeveloper with \\textbf{4 years} of testing\nand CI experience.\n\n\\section*{EDUCATION}')
      .replace('\\end{document}', '\\section*{AWARDS}\n\\begin{itemize}\n  \\item Hackathon winner 2022\n  \\item Best poster 2021\n\\end{itemize}\n\\end{document}');
    const r = importTex(src);
    expect(r.warnings).toEqual([]);
    expect(r.items.find((i) => i.section === 'summary')?.text).toBe('Developer with **4 years** of testing and CI experience.');
    expect(r.items.filter((i) => i.section === 'award' && i.parentId === null).map((i) => i.text)).toEqual(['Hackathon winner 2022', 'Best poster 2021']);
  });

  it('joins multiline items', () => {
    const src = master.replace(
      '    \\item Tested Beacon 2.4 and 2.5 through internal release, finding and reporting several crash-causing bugs.',
      '    \\item Tested Beacon 2.4 and 2.5\n      through internal release, % a comment\n      finding several \\textbf{bugs}.',
    );
    const r = importTex(src);
    expect(r.items.find((i) => i.id === 'exp-lighthouse-data-systems-2024.b4')?.text).toBe(
      'Tested Beacon 2.4 and 2.5 through internal release, finding several **bugs**.',
    );
  });

  it('reads joblong environments', () => {
    const src = master.replace(
      /\\section\*\{WORK EXPERIENCE\}[\s\S]*?(?=%-+\n% PROJECTS)/,
      '\\section*{WORK EXPERIENCE}\n\\begin{joblong}{Platform Engineer, Example Corp}{Jan 2020 -- Dec 2021}\n\\item Ran \\textbf{Kubernetes} clusters.\n\\item Cut build times by 30\\%.\n\\end{joblong}\n\n',
    );
    const r = importTex(src);
    expect(r.warnings).toEqual([]);
    const job = r.items.find((i) => i.section === 'experience' && i.parentId === null)!;
    expect(job.fields).toMatchObject({ title: 'Platform Engineer, Example Corp', startDate: 'Jan 2020', endDate: 'Dec 2021' });
    expect(r.items.filter((i) => i.parentId === job.id).map((i) => i.text)).toEqual(['Ran **Kubernetes** clusters.', 'Cut build times by 30%.']);
  });

  it('warns about unknown commands and lost formatting but keeps the text', () => {
    const src = master.replace(
      'Executed manual annotation',
      '\\textit{Executed} \\faStar{} \\mycmd{manual} annotation',
    );
    const r = importTex(src);
    expect(r.items.find((i) => i.text.startsWith('Executed manual annotation'))).toBeDefined();
    expect(r.warnings.some((w) => /\\textit is not kept/.test(w))).toBe(true);
    expect(r.warnings.some((w) => /unknown command \\mycmd/.test(w))).toBe(true);
    expect(r.warnings.some((w) => /unknown command \\faStar/.test(w))).toBe(true);
  });

  it('imports an unrecognised line in an entry as a bullet with a warning', () => {
    const src = master.replace('Lighthouse Data Systems, Toronto, ON\n', 'Lighthouse Data Systems, Toronto, ON\n\\\\\nA short description line.\\\\\n');
    const r = importTex(src);
    expect(r.warnings.some((w) => w.includes('imported as a bullet'))).toBe(true);
    expect(r.items.some((i) => i.text === 'A short description line.')).toBe(true);
  });

  it('warns when the header has no contact row or name', () => {
    const src = master.replace(/\\Huge\{Jane Q\. Example\} \\\\\[9pt\]\n.*\n/, 'Hello\n');
    const r = importTex(src);
    expect(r.warnings.some((w) => w.includes('no name'))).toBe(true);
    expect(r.warnings.some((w) => w.includes('no contact row'))).toBe(true);
  });

  it('rejects non-LaTeX and oversized input', () => {
    expect(() => importTex('just some text')).toThrow(TexImportError);
    expect(() => importTex(master, { maxBytes: 100 })).toThrow(TexImportError);
  });

  it('strips control characters (so slot markers cannot be forged)', () => {
    const r = importTex(master.replace('Software Developer', 'Software\u0001title\u0002 Developer'));
    expect(r.warnings).toContain('control characters in the file were removed');
    expect(r.items.find((i) => i.id === 'exp-lighthouse-data-systems-2024')?.fields.title).toBe('Softwaretitle Developer');
  });

  it('a second section of the same kind is kept verbatim', () => {
    const src = master.replace('\\section*{SKILLS}', '\\section*{VOLUNTEER EXPERIENCE}\n\\noindent\\textbf{Mentor} \\hfill \\textbf{2022}\\\\\nCode Club\n\n\\section*{SKILLS}');
    const r = importTex(src);
    expect(r.warnings.some((w) => w.includes('second experience section'))).toBe(true);
    expect(r.template.sections.some((s) => s.kind === 'static' && s.heading === 'VOLUNTEER EXPERIENCE')).toBe(true);
  });
});

describe('decodeTex', () => {
  it.each([
    ['\\textbf{C++} and \\&, 100\\%, \\$5, a\\_b, \\#1', '**C++** and &, 100%, $5, a_b, #1'],
    ['2--8 and 1990---2000 ``quoted\'\'', '2–8 and 1990—2000 “quoted”'],
    ["Montr\\'eal, Z\\\"{u}rich, \\c{c}a", 'Montréal, Zürich, ça'],
    ['{\\bf bold} text~here', '**bold** text here'],
    ['$\\sim$5 users, a $|$ b', '~5 users, a | b'],
    ['\\href{https://x.org}{Site} and \\url{https://y.org}', 'Site and https://y.org'],
    ['\\LaTeX\\ and \\TeX{} tools', 'LaTeX and TeX tools'],
  ])('%s', (input, out) => {
    expect(decodeTex(input).text).toBe(out);
  });
});
