import { describe, expect, it } from 'vitest';
import type { ContentItem } from '../../../src/shared/contracts/content';
import { checkRewrite, sourceContext, verifyTailoring, type TailorDraft } from '../../../src/main/tailoring/grounding';
import { extractNumbers, unsupportedNumbers } from '../../../src/main/tailoring/numbers';
import { importTex } from '../../../src/main/resume';
import { readResumeFixture } from '../../helpers/resume';

const pool: ContentItem[] = importTex(readResumeFixture('master.tex'), { sourceName: 'master.tex' }).items;
const byId = new Map(pool.map((i) => [i.id, i]));
const LH = 'exp-lighthouse-data-systems-2024';
const HB = 'exp-harbour-imaging-lab-atlantic-coast-2021';
const CH = 'proj-chess-arena';

function check(sourceId: string, rewrite: string, terms: string[] = []) {
  const src = byId.get(sourceId)!;
  const parent = src.parentId ? byId.get(src.parentId)! : null;
  return checkRewrite(rewrite, src.text, sourceContext(src, parent), terms.map((t) => ({ term: t, words: t.toLowerCase().split(/\s+/) })));
}

function draft(bullets: { item: string; source: string; text: string }[], skills: string[] = ['React']): TailorDraft {
  const items = new Map<string, { itemId: string; bullets: { sourceItemId: string; text: string }[] }>();
  for (const b of bullets) {
    const it = items.get(b.item) ?? { itemId: b.item, bullets: [] };
    it.bullets.push({ sourceItemId: b.source, text: b.text });
    items.set(b.item, it);
  }
  const sec = (s: 'experience' | 'project') => [...items.values()].filter((i) => byId.get(i.itemId)?.section === s || (s === 'experience' && !byId.get(i.itemId)));
  return {
    sections: [
      { section: 'experience', items: sec('experience') },
      { section: 'project', items: sec('project') },
    ],
    skills,
  };
}

describe('numbers', () => {
  it('normalizes units, thousands and number words', () => {
    expect(extractNumbers('12,000 recipes').map((n) => n.value)).toEqual([12000]);
    expect(extractNumbers('12k recipes')[0]?.value).toBe(12000);
    expect(extractNumbers('95% coverage')[0]).toMatchObject({ value: 95, unit: '%' });
    expect(extractNumbers('a team of four')[0]?.value).toBe(4);
    expect(extractNumbers('doubled throughput')[0]).toMatchObject({ value: 2, unit: 'x' });
    expect(extractNumbers('HTML5 and p95')).toEqual([]);
    expect(unsupportedNumbers('reaching 95% coverage', 'reaching 95% code coverage')).toEqual([]);
    expect(unsupportedNumbers('$200 saved', '200 users').map((n) => n.raw)).toEqual(['$200']);
    expect(unsupportedNumbers('200+ users', '200 users').map((n) => n.raw)).toEqual(['200+']);
    expect(unsupportedNumbers('a team of 4', 'a team of four')).toEqual([]);
  });
});

describe('checkRewrite: legitimate rewording passes', () => {
  const ok: [string, string][] = [
    [`${LH}.b1`, 'Built the automated test suite for Beacon 3.0: **48** unit tests in **C++** with **Google Test**, reaching **95%** code coverage across 3 repositories.'],
    [`${LH}.b2`, 'Integrated the tests into the **GitLab CI pipeline** so every change is tested automatically, replacing manual test cycles.'],
    [`${LH}.b3`, 'Designed a reusable **CI/CD pipeline** template, now used by 3 repositories, so any repository adopts the same setup without duplication.'],
    [`${HB}.b3`, 'Coordinated a team of four annotators, ensuring accuracy, project adherence and data integrity.'],
    [`${CH}.b1`, 'Built a **real-time multiplayer chess platform** with **React**, **Node.js**, **Socket.IO** and **MongoDB** for 2–4 players with live spectators.'],
    ['proj-pantrypal.b3', 'Cached search results in Redis; the site handled 200 concurrent test users with 0 failures and a **12 ms p95**.'],
  ];
  for (const [id, text] of ok) {
    it(`${id}: ${text.slice(0, 50)}`, () => expect(check(id, text)).toBeNull());
  }
  it('an unchanged bullet passes', () => expect(check(`${LH}.b4`, byId.get(`${LH}.b4`)!.text)).toBeNull());
});

describe('checkRewrite: adversarial rewrites are rejected', () => {
  const bad: [string, string, string, string][] = [
    [`${LH}.b1`, 'Built the automated test suite for Beacon 3.0: **48** unit tests in **C++**, reaching **99%** code coverage across 3 repositories.', 'unsupported_number', '99%'],
    [`${LH}.b1`, 'Built the automated test suite for Beacon 3.0: **480** unit tests in **C++** with **Google Test** across 3 repositories.', 'unsupported_number', '480'],
    [`${HB}.b3`, 'Coordinated a team of 12 annotators to ensure accuracy, project adherence, and data integrity.', 'unsupported_number', '12'],
    [`${HB}.b3`, 'Led a team of 4 annotators to ensure accuracy, project adherence, and data integrity.', 'unsupported_claim', 'led'],
    [`${LH}.b2`, 'Integrated the tests into the **GitLab CI pipeline** and **Kubernetes**, so every change is tested automatically.', 'unsupported_skill', 'Kubernetes'],
    [`${LH}.b2`, 'Integrated the tests into the GitLab CI pipeline on kubernetes, so that every change is tested automatically.', 'unsupported_skill', 'Kubernetes'],
    [`${LH}.b2`, 'Integrated the tests into the GitLab CI pipeline at Google, so that every change is tested automatically.', 'unsupported_claim', 'Google'],
    [`${LH}.b2`, 'As Senior Developer, integrated the tests into the GitLab CI pipeline so every change is tested automatically.', 'unsupported_title', 'senior'],
    [`${LH}.b2`, 'Integrated the tests into the GitLab CI pipeline while completing a PhD, so every change is tested automatically.', 'unsupported_claim', 'PhD'],
    [`${LH}.b2`, 'Integrated the tests into the GitLab CI pipeline at Harbour Imaging Lab so that every change is tested.', 'unsupported_claim', 'Harbour'],
    [`${LH}.b2`, 'Integrated the tests into the GitLab CI pipeline in January 2019, so every change is tested automatically.', 'unsupported_date', '2019'],
    [`${LH}.b2`, 'Integrated the tests into the GitLab CI pipeline using Kafka, so that every change is tested automatically.', 'unsupported_skill', 'Kafka'],
    [`${HB}.b2`, 'Executed manual annotation and data preprocessing, doubling downstream ML model accuracy.', 'unsupported_number', 'doubling'],
    [`${LH}.b4`, 'Architected a distributed observability platform serving global enterprise clients worldwide.', 'unsupported_claim', ''],
  ];
  for (const [id, text, kind, detail] of bad) {
    it(`${kind} ${detail}: ${text.slice(0, 40)}`, () => {
      const v = check(id, text);
      expect(v?.kind).toBe(kind);
      if (detail) expect(v?.detail.toLowerCase()).toContain(detail.toLowerCase());
    });
  }
  it('job-skill terms count as skill claims', () => {
    expect(check(`${HB}.b1`, 'Conducted image quality review and data validation with Labelbox to improve dataset reliability.', ['Labelbox'])?.kind).toBe('unsupported_skill');
  });
  it('homoglyph skills and hidden characters are rejected', () => {
    // Cyrillic е in "Kubernеtes", and "Reаct" with a Cyrillic а where the source has React.
    expect(check(`${LH}.b2`, 'Integrated the tests into the GitLab CI pipeline on Kubernеtes so every change is tested.')?.kind).toBe('unsupported_skill');
    expect(check(`${CH}.b1`, 'Built a **real-time multiplayer chess platform** with **Reаct**, **Node.js**, **Socket.IO** and **MongoDB**.')?.kind).toBe('unsupported_skill');
    expect(check(`${LH}.b2`, 'Integrated the tests into the GitLab\u200B CI pipeline so every change is tested automatically.')?.kind).toBe('unsupported_claim');
  });
});

describe('verifyTailoring', () => {
  it('passes a grounded draft and keeps its order', () => {
    const res = verifyTailoring(
      draft([
        { item: CH, source: `${CH}.b2`, text: 'The server validates every move and owns the clocks, so clients can never cheat on time or play illegal moves.' },
        { item: LH, source: `${LH}.b2`, text: 'Integrated the tests into the **GitLab CI pipeline** so every change is tested automatically.' },
      ], ['React', 'Node.js']),
      pool,
    );
    expect(res.issues).toEqual([]);
    expect(res.selection.sections.map((s) => s.section)).toEqual(['education', 'experience', 'project', 'skills']);
    expect(res.selection.skills).toEqual(['React', 'Node.js']);
    const exp = res.selection.sections.find((s) => s.section === 'experience')!;
    expect(exp.items[0]?.bullets[0]?.text).toContain('GitLab CI pipeline');
  });

  it('reverts unsupported rewrites to the original and records the issue', () => {
    const res = verifyTailoring(draft([{ item: HB, source: `${HB}.b3`, text: 'Led a team of 40 annotators across 3 countries.' }]), pool);
    expect(res.issues).toEqual([expect.objectContaining({ kind: 'unsupported_number', sourceItemId: `${HB}.b3`, resolution: 'reverted_to_original' })]);
    const b = res.selection.sections.find((s) => s.section === 'experience')!.items[0]!.bullets[0]!;
    expect(b.text).toBe(byId.get(`${HB}.b3`)!.text);
  });

  it('drops bullets without a source, with an unknown source, or citing another entry', () => {
    const res = verifyTailoring(
      {
        sections: [
          {
            section: 'experience',
            items: [
              {
                itemId: LH,
                bullets: [
                  { sourceItemId: '', text: 'Holds a PhD from MIT.' },
                  { sourceItemId: 'exp-fake-2020.b1', text: 'Was CTO at Google.' },
                  { sourceItemId: `${HB}.b3`, text: 'Coordinated a team of 4 annotators to ensure accuracy, project adherence, and data integrity.' },
                ],
              },
            ],
          },
        ],
        skills: [],
      },
      pool,
    );
    expect(res.issues.map((i) => [i.kind, i.resolution])).toEqual([
      ['missing_source', 'dropped'],
      ['unknown_source', 'dropped'],
      ['unsupported_claim', 'dropped'],
    ]);
    // The entry falls back to its master bullets.
    const lh = res.selection.sections.find((s) => s.section === 'experience')!.items[0]!;
    expect(lh.bullets.map((b) => b.sourceItemId)).toEqual([`${LH}.b1`, `${LH}.b2`, `${LH}.b3`, `${LH}.b4`]);
    expect(res.selection.skills.length).toBeGreaterThan(10);
  });

  it('drops unknown or misfiled entries and contact; never adds new skills', () => {
    const res = verifyTailoring(
      {
        sections: [
          { section: 'experience', items: [{ itemId: 'exp-google-2025', bullets: [] }, { itemId: CH, bullets: [] }] },
          { section: 'contact', items: [{ itemId: 'contact.email', bullets: [] }] },
        ],
        skills: ['Kubernetes', 'React', 'Reаct', 'react'],
      },
      pool,
    );
    expect(res.issues.filter((i) => i.kind === 'unknown_source')).toHaveLength(2);
    expect(res.issues.filter((i) => i.kind === 'unsupported_skill').map((i) => i.detail)).toEqual(['Kubernetes', 'Reаct', 'react']);
    expect(res.selection.skills).toEqual(['React']);
    expect(res.selection.sections.some((s) => s.section === 'contact')).toBe(false);
    // Experience was emptied, so it comes back from the master; education is always present.
    expect(res.selection.sections.find((s) => s.section === 'experience')!.items).toHaveLength(2);
    expect(res.selection.sections.find((s) => s.section === 'education')!.items).toHaveLength(1);
  });

  it('keeps locked items verbatim', () => {
    const locked = pool.map((i) => (i.id === `${LH}.b2` ? { ...i, locked: true } : i));
    const res = verifyTailoring(draft([{ item: LH, source: `${LH}.b2`, text: 'Integrated tests into GitLab CI.' }]), locked);
    expect(res.selection.sections.find((s) => s.section === 'experience')!.items[0]!.bullets[0]!.text).toBe(byId.get(`${LH}.b2`)!.text);
    expect(res.issues).toEqual([]);
  });

  it('rejects too short / too long rewrites and line breaks', () => {
    const long = `${byId.get(`${LH}.b2`)!.text} ${'and more words '.repeat(30)}`;
    const res = verifyTailoring(
      draft([
        { item: LH, source: `${LH}.b2`, text: 'CI.' },
        { item: LH, source: `${LH}.b3`, text: long },
        { item: LH, source: `${LH}.b4`, text: 'Tested Beacon 2.4 and 2.5\nthrough internal release.' },
      ]),
      pool,
    );
    expect(res.issues.map((i) => i.detail)).toEqual(['rewrite too short', 'rewrite too long', 'line break in a bullet']);
  });

  it('survives hostile shapes without throwing', () => {
    const hostile = { sections: [{ section: 'experience', items: [{ itemId: LH, bullets: [{ sourceItemId: 42, text: null }] }] }], skills: [7] } as unknown as TailorDraft;
    expect(() => verifyTailoring(hostile, pool)).not.toThrow();
  });
});
