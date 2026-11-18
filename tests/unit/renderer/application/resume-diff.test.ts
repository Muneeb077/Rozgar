import { describe, expect, it } from 'vitest';
import type { GroundingIssue, TailoredResume } from '../../../../src/shared/contracts';
import { diffResume, longestIncreasing, resumeText } from '../../../../src/renderer/src/screens/application/model';
import { pool } from './fixtures';

const tailored = (): TailoredResume => ({
  jobId: 42,
  sections: [
    { section: 'summary', items: [{ itemId: 'sum', bullets: [{ sourceItemId: 'sum', text: 'Developer who builds **reliable** web services.' }] }] },
    { section: 'education', items: [{ itemId: 'edu', bullets: [] }] },
    {
      section: 'experience',
      items: [
        {
          itemId: 'exp-acme',
          bullets: [
            // b2 first (moved), reworded; b1 kept verbatim; b3 removed.
            { sourceItemId: 'exp-acme.b2', text: 'Reduced page load time by 40% using React code splitting.' },
            { sourceItemId: 'exp-acme.b1', text: 'Built a payments API in Node.js serving 2,000 merchants.' },
          ],
        },
      ],
    },
    { section: 'project', items: [{ itemId: 'gh-beacon', bullets: [{ sourceItemId: 'gh-beacon.b1', text: 'Uptime monitor written in Go with Prometheus metrics.' }] }] },
    { section: 'skills', items: [] },
  ],
  skills: ['React', 'TypeScript', 'SQL'],
});

describe('diffResume', () => {
  it('labels reworded, unchanged, moved, removed and added bullets with their source', () => {
    const d = diffResume(pool(), tailored());
    const exp = d.sections.find((s) => s.section === 'experience')!;
    const acme = exp.items[0]!;
    expect(acme.status).toBe('kept');
    expect(acme.heading.label).toBe('Software Developer, Acme Corp');
    expect(acme.bullets.map((b) => [b.change, b.moved, b.source?.id])).toEqual([
      ['reworded', true, 'exp-acme.b2'],
      ['unchanged', false, 'exp-acme.b1'],
    ]);
    expect(acme.bullets[0]!.source!.text).toBe('Cut page load time by 40% with React code splitting.');
    expect(acme.removed.map((r) => r.id)).toEqual(['exp-acme.b3']);
    // A whole master entry left out.
    expect(exp.removedItems.map((r) => r.heading.label)).toEqual(['Intern, Beta Labs']);
    // The GitHub project is not on the master resume: added, with its origin.
    const proj = d.sections.find((s) => s.section === 'project')!;
    expect(proj.items[0]).toMatchObject({ status: 'added' });
    expect(proj.items[0]!.bullets[0]).toMatchObject({ change: 'added', source: { origin: 'GitHub' } });
    expect(proj.removedItems.map((r) => r.itemId)).toEqual(['proj-old']);
    // Summary compared with markup stripped.
    expect(d.sections[0]!.items[0]!.bullets[0]!.change).toBe('unchanged');
  });

  it('marks a reverted rewrite with the reason and keeps the original text', () => {
    const r = tailored();
    r.sections[2]!.items[0]!.bullets[1] = { sourceItemId: 'exp-acme.b1', text: 'Built a payments API in Node.js serving 2,000 merchants.' };
    const issues: GroundingIssue[] = [
      { kind: 'unsupported_number', sourceItemId: 'exp-acme.b1', text: 'Built a payments API serving 20,000 merchants.', detail: '20,000', resolution: 'reverted_to_original' },
    ];
    const d = diffResume(pool(), r, issues);
    const b = d.sections[2]!.items[0]!.bullets[1]!;
    expect(b.change).toBe('reverted');
    expect(b.reverted[0]!.reason).toBe('A number or amount (20,000) is not in the source it cited.');
    expect(b.reverted[0]!.outcome).toMatch(/original bullet/);
    expect(d.counts.reverted).toBe(1);
  });

  it('diffs skills: kept, added from the pool, removed, moved, and rejected by the verifier', () => {
    const issues: GroundingIssue[] = [{ kind: 'unsupported_skill', sourceItemId: null, text: 'Kubernetes', detail: 'Kubernetes', resolution: 'dropped' }];
    const d = diffResume(pool(), tailored(), issues);
    expect(d.skills.skills).toEqual([
      { skill: 'React', change: 'kept', moved: true },
      { skill: 'TypeScript', change: 'kept', moved: false },
      { skill: 'SQL', change: 'kept', moved: false },
    ]);
    expect(d.skills.removed).toEqual(['Python', 'Node.js (Express, Koa)', 'PostgreSQL']);
    expect(d.skills.rejected.map((i) => i.issue.text)).toEqual(['Kubernetes']);
  });

  it('lists a section the tailored resume drops completely', () => {
    const r = tailored();
    r.sections = r.sections.filter((s) => s.section !== 'project');
    const d = diffResume(pool(), r);
    const proj = d.sections.find((s) => s.section === 'project')!;
    expect(proj.items).toEqual([]);
    expect(proj.removedItems.map((i) => i.itemId)).toEqual(['proj-old']);
  });

  it('flags an entry id that is not in the pool as unknown', () => {
    const r = tailored();
    r.sections[2]!.items.push({ itemId: 'exp-ghost', bullets: [] });
    expect(diffResume(pool(), r).sections[2]!.items[1]).toMatchObject({ status: 'unknown', heading: { label: 'exp-ghost' } });
  });

  it('counts entry moves', () => {
    const r = tailored();
    r.sections[2]!.items = [
      { itemId: 'exp-beta', bullets: [{ sourceItemId: 'exp-beta.b1', text: 'Wrote Python scripts to clean survey data.' }] },
      r.sections[2]!.items[0]!,
    ];
    const exp = diffResume(pool(), r).sections[2]!;
    expect(exp.items.map((i) => i.moved)).toEqual([true, false]);
  });

  it('renders a plain-text view of the tailored resume', () => {
    const t = resumeText(pool(), tailored());
    expect(t).toContain('EXPERIENCE\nSoftware Developer, Acme Corp | Toronto, ON | Jan 2024 – Present\n• Reduced page load time');
    expect(t).toContain('SKILLS\nReact, TypeScript, SQL');
    expect(t).not.toContain('**');
  });
});

describe('longestIncreasing', () => {
  it('keeps one longest increasing run', () => {
    expect([...longestIncreasing([1, 0, 2, 3])].sort()).toEqual([1, 2, 3]);
    expect([...longestIncreasing([])]).toEqual([]);
    expect([...longestIncreasing([0, 1, 2])].sort()).toEqual([0, 1, 2]);
  });
});
