import { describe, expect, it } from 'vitest';
import { importTex } from '../../../src/main/resume/importer';
import { render, selectAll, type ResumeSelection } from '../../../src/main/resume/renderer';
import { readResumeFixture } from '../../helpers/resume';

const master = readResumeFixture('master.tex');
const { items, template } = importTex(master);

/** The body of the master as the importer sees it (comment-only lines dropped, trailing spaces trimmed). */
function normalizedBody(src: string): string {
  const body = src.slice(src.indexOf('\\begin{document}') + '\\begin{document}\n'.length);
  return body
    .split('\n')
    .filter((l) => !l.trim().startsWith('%'))
    .map((l) => l.trimEnd())
    .join('\n');
}

describe('render', () => {
  it('reproduces the master layout when every item is selected', () => {
    const out = render(template, items, selectAll(template, items));
    expect(out.warnings).toEqual([]);
    expect(out.tex.startsWith(template.preamble)).toBe(true);
    const rendered = out.tex.slice(template.preamble.length);
    // Only differences: ’ is written as ' and the empty project date column gains a space.
    const expected = normalizedBody(master).replace('Dean’s', "Dean's").replaceAll('} & \\\\[-8pt]', '} &  \\\\[-8pt]');
    expect(rendered).toBe(expected);
  });

  it('reports what the ATS checker must find', () => {
    const out = render(template, items, selectAll(template, items));
    expect(out.expectations.headings).toEqual(['EDUCATION', 'WORK EXPERIENCE', 'PROJECTS', 'SKILLS']);
    expect(out.expectations.contact).toEqual({
      name: 'Jane Q. Example',
      email: 'jane.example@example.com',
      phone: '(555) 010-0147',
      location: 'Halifax, NS',
    });
    expect(out.expectations.skills).toHaveLength(30);
  });

  it('follows the selection: section order, chosen items, reworded bullets, skills subset', () => {
    const selection: ResumeSelection = {
      sections: [
        { section: 'skills', items: [{ itemId: 'skills-databases', bullets: [] }] },
        {
          section: 'project',
          items: [{ itemId: 'proj-pantrypal', bullets: [{ text: 'Used **PostgreSQL** & Redis at 100% <load>', sourceItemId: 'proj-pantrypal.b2' }] }],
        },
        { section: 'experience', items: [{ itemId: 'exp-harbour-imaging-lab-atlantic-coast-2021', bullets: [] }] },
      ],
      skills: ['Redis', 'React', 'PostgreSQL', 'Kubernetes'],
    };
    const out = render(template, items, selection);
    expect(out.expectations.headings).toEqual(['SKILLS', 'PROJECTS', 'WORK EXPERIENCE']);
    expect(out.tex).not.toContain('EDUCATION');
    expect(out.tex).not.toContain('Chess Arena');
    expect(out.tex).not.toContain('Lighthouse');
    expect(out.tex).toContain('\\item Used \\textbf{PostgreSQL} \\& Redis at 100\\% \\textless{}load\\textgreater{}');
    // Databases group first (as selected), then Frontend; chosen order kept inside a group.
    expect(out.tex).toMatch(/\\textbf\{Databases:\} Redis, PostgreSQL \\\\\n\\textbf\{Frontend:\} React \\\\/);
    expect(out.expectations.skills).toEqual(['Redis', 'PostgreSQL', 'React']);
    expect(out.warnings).toContain('skill "Kubernetes" is not in the content pool; skipped');
    // An entry with no bullets has no empty itemize (LaTeX would fail on it).
    const harbour = out.tex.slice(out.tex.indexOf('Research Assistant'));
    expect(harbour.slice(0, harbour.indexOf('\\endgroup'))).not.toContain('itemize');
    // The first rendered project uses the "first entry" template (no negative \vspace).
    expect(out.tex).not.toContain('\\vspace{-22pt}');
  });

  it('routes education awards to the awards sub-list and omits it when empty', () => {
    const edu = 'edu-atlantic-coast-university-2019';
    const withAward = render(template, items, {
      sections: [{ section: 'education', items: [{ itemId: edu, bullets: [{ text: 'Dean’s List', sourceItemId: `${edu}.a1` }] }] }],
      skills: [],
    });
    expect(withAward.tex).toContain("\\textbf{Honors \\& Awards:}\\\\\nDean's List\\\\\n\\endgroup");
    const without = render(template, items, { sections: [{ section: 'education', items: [{ itemId: edu, bullets: [] }] }], skills: [] });
    expect(without.tex).not.toContain('Honors');
  });

  it('skips unknown ids and sections with warnings', () => {
    const out = render(template, items, {
      sections: [
        { section: 'experience', items: [{ itemId: 'exp-nope', bullets: [] }, { itemId: 'exp-lighthouse-data-systems-2024', bullets: [{ text: 'x', sourceItemId: 'nope' }] }] },
        { section: 'summary', items: [] },
        { section: 'experience', items: [] },
      ],
      skills: [],
    });
    expect(out.warnings).toEqual([
      'item exp-nope is not a heading item in the content pool; skipped',
      'bullet source nope is not in the content pool; skipped',
      'the layout has no summary section; it was skipped',
      'section experience is listed twice in the selection; the second one was skipped',
    ]);
  });

  it('appends skills at the end when the selection lists none', () => {
    const out = render(template, items, { sections: [], skills: ['SQL'] });
    expect(out.expectations.headings).toEqual(['SKILLS']);
    expect(out.tex).toContain('\\textbf{Programming Languages:} SQL \\\\');
  });

  it('escapes edited pool values and refuses unsafe URLs', () => {
    const edited = items.map((i) => {
      if (i.id === 'exp-lighthouse-data-systems-2024') return { ...i, fields: { ...i.fields, title: 'Dev \\input{/etc/passwd}', org: 'A & B_C' } };
      if (i.id === 'contact.github') return { ...i, fields: { url: 'javascript:alert(1)' } };
      if (i.id === 'contact.portfolio') return { ...i, fields: { url: 'https://example.org/a b#c%d' } };
      return i;
    });
    const out = render(template, edited, selectAll(template, edited));
    expect(out.tex).toContain('\\textbf{Dev \\textbackslash{}input\\{/etc/passwd\\}}');
    expect(out.tex).toContain('A \\& B{\\ttfamily\\char95}C, Toronto, ON');
    expect(out.tex).toContain(' GitHub \\ $|$');
    expect(out.tex).not.toContain('javascript');
    expect(out.tex).toContain('\\href{https://example.org/a\\%20b\\#c\\%25d}{Portfolio}');
  });

  it('keeps static sections after the section they followed', () => {
    const src = master.replace('\\section*{SKILLS}', '\\section*{VOLUNTEERING}\nCoding club.\\\\\n\n\\section*{SKILLS}');
    const r = importTex(src);
    const out = render(r.template, r.items, selectAll(r.template, r.items));
    expect(out.tex.indexOf('VOLUNTEERING')).toBeGreaterThan(out.tex.indexOf('PROJECTS'));
    expect(out.tex.indexOf('VOLUNTEERING')).toBeLessThan(out.tex.indexOf('\\section*{SKILLS}'));
    // Still present when the anchor section is not rendered.
    expect(render(r.template, r.items, { sections: [], skills: [] }).tex).toContain('Coding club.');
  });
});
