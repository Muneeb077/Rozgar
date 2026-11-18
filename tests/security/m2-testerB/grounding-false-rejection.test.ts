/**
 * B2-06 (M2 Tester B): grounding false-rejection rate on a corpus of legitimate rewordings.
 * Each case runs through the full `verifyTailoring` (length bounds + `checkRewrite`) with the source
 * bullet under a realistic experience heading and a pool skills list.
 *
 * Measured on 2026-11-12: 5/56 = 8.9 % (target <= 10 %, BUGS.md B2-06); re-measured after Fixer M2-A's fixes (B2-B01..B04,
 * B2-B09, same-entry skill addition): 2/56 = 3.6 %. Details in
 * docs/loop/M2/bugs-testerB.md. Run with ROZGAR_B206_REPORT=1 to print the per-category report.
 */
import { describe, expect, it } from 'vitest';
import type { ContentItem } from '../../../src/shared/contracts/content';
import { verifyTailoring } from '../../../src/main/tailoring';
import { CORPUS, type CorpusCase } from './grounding-corpus';

const HEAD = 'exp-head';
function poolFor(source: string): ContentItem[] {
  return [
    {
      id: HEAD,
      parentId: null,
      section: 'experience',
      text: '',
      fields: { title: 'Software Developer', org: 'Lighthouse Data Systems', location: 'Halifax, NS', startDate: 'May 2022', endDate: 'Present' },
      source: { kind: 'tex', ref: 'master.tex' },
      locked: false, pinned: false,
      order: 0,
    },
    { id: 'b1', parentId: HEAD, section: 'experience', text: source, fields: {}, source: { kind: 'tex', ref: 'master.tex' }, locked: false, pinned: false, order: 0 },
    {
      id: 'skills-1',
      parentId: null,
      section: 'skills',
      text: 'TypeScript, React, PostgreSQL, Python, Docker',
      fields: { title: 'Languages and tools' },
      source: { kind: 'tex', ref: 'master.tex' },
      locked: false, pinned: false,
      order: 1,
    },
  ];
}

export function judge(c: CorpusCase): { rejected: boolean; detail: string } {
  const res = verifyTailoring(
    { sections: [{ section: 'experience', items: [{ itemId: HEAD, bullets: [{ sourceItemId: 'b1', text: c.rewrite }] }] }], skills: [] },
    poolFor(c.source),
  );
  const issue = res.issues[0];
  return { rejected: issue !== undefined, detail: issue ? `${issue.kind}: ${issue.detail}` : '' };
}

const results = CORPUS.map((c) => ({ ...c, ...judge(c) }));
const legit = results.filter((r) => r.category !== 'pool-keyword');
const rate = (rs: typeof results) => rs.filter((r) => r.rejected).length / rs.length;

describe('B2-06 grounding false rejections', () => {
  it('the corpus has at least 50 legitimate rewordings', () => {
    expect(legit.length).toBeGreaterThanOrEqual(50);
  });

  it('records the measured rate (report)', () => {
    const byCat = new Map<string, { n: number; rej: number }>();
    for (const r of results) {
      const e = byCat.get(r.category) ?? { n: 0, rej: 0 };
      e.n++;
      if (r.rejected) e.rej++;
      byCat.set(r.category, e);
    }
    const lines = [
      `B2-06: ${legit.filter((r) => r.rejected).length}/${legit.length} legitimate rewordings rejected (${(rate(legit) * 100).toFixed(1)} %)`,
      ...[...byCat].map(([k, v]) => `  ${k}: ${v.rej}/${v.n}`),
      ...results.filter((r) => r.rejected).map((r) => `  - [${r.category}] ${r.detail} :: ${r.rewrite}`),
    ];
    if (process.env['ROZGAR_B206_REPORT']) process.stdout.write(`\n${lines.join('\n')}\n`);
    expect(rate(legit)).toBeGreaterThanOrEqual(0);
  });

  // B2-06 target: <= 10 % of legitimate rewordings rejected (measured 5/56 = 8.9 %, after M2-A 2/56 = 3.6 %).
  it('B2-06: false-rejection rate is at most 10 %', () => {
    expect(rate(legit)).toBeLessThanOrEqual(0.1);
  });

  // B2-B09 (fixed): numbers.ts documents `12,000` = `12k` and `million` as a unit; the proper-noun
  // step used to flag `12k`/`1.2M` as unsupported skills and `million` as an unsupported number.
  it('B2-B09: the number spellings numbers.ts calls equivalent are accepted', () => {
    const cases = CORPUS.filter((c) => c.category === 'number-format');
    expect(cases.filter((c) => judge(c).rejected).map((c) => c.rewrite)).toEqual([]);
  });
});
