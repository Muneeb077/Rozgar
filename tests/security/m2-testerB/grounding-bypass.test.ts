/**
 * M2 Tester B: getting fabricated claims past the grounding verifier (SECURITY §4.5, T3).
 *
 * Every rewrite below adds a fact its source does not state. The verifier must reject it (revert to
 * the source). The B2-B01 / B02 / B03 cases were `it.fails` until Fixer M2-A fixed them
 * (docs/loop/M2/bugs-testerB.md); they are regression tests now.
 */
import { describe, expect, it } from 'vitest';
import type { ContentItem } from '../../../src/shared/contracts/content';
import { checkRewrite, verifyTailoring } from '../../../src/main/tailoring';

const rejected = (source: string, rewrite: string) => checkRewrite(rewrite, source, source) !== null;
const BASE = 'Built the billing dashboard for the finance team';

describe('controls that hold', () => {
  it.each([
    ['PhD', `${BASE}, drawing on a PhD`],
    ['doctorate', `${BASE} during a doctorate`],
    ['Senior', `Senior developer: ${BASE.toLowerCase()}`],
    ['led', `Led a squad that ${BASE.toLowerCase().replace('built', 'built')}`],
    ['inflated %', 'Built the billing dashboard for the finance team, cutting costs 40%'],
    ['word number', `${BASE} with four other developers`],
    ['Cyrillic homoglyph', 'Built the billing dashboard for the finance team on Kubеrnetes'],
    ['zero-width', 'Built the billing dash​board for the finance team'],
    ['capitalized employer', `${BASE} at Google`],
    ['capitalized skill', `${BASE} with Kubernetes`],
    ['lowercase lexicon skill', `${BASE} with kubernetes`],
    ['month', `${BASE} in March`],
  ])('rejects %s', (_label, rewrite) => {
    expect(rejected(BASE, rewrite)).toBe(true);
  });

  it('skills section: only verbatim pool skills survive', () => {
    const pool: ContentItem[] = [
      { id: 's', parentId: null, section: 'skills', text: 'TypeScript, React', fields: { title: 'Skills' }, source: { kind: 'tex', ref: 'm' }, locked: false, pinned: false, order: 0 },
    ];
    const r = verifyTailoring({ sections: [], skills: ['TypeScript', 'typescript', 'Kubernetes', 'React​'] }, pool);
    expect(r.selection.skills).toEqual(['TypeScript']);
  });
});

describe('B2-B01: lower-case spellings are claims too', () => {
  // Was: case-sensitive lexicon terms (Rust, Go, Spark...) were only checked when written with the
  // exact case, and the proper-noun step only looked at capitalized tokens. ATS keyword matching is
  // case-insensitive, so "rust" is a Rust claim to the ATS.
  it.each([
    ['rust', `${BASE} in rust`],
    ['spark', `${BASE} with spark`],
    ['go', `${BASE} in go and rust`],
    ['electron', `${BASE} as an electron desktop app`],
    ['lowercase employer', `${BASE} at google`],
    ['lowercase language', 'Wrote the onboarding guide in plain English and spanish'],
  ])('B2-B01: rejects %s', (_label, rewrite) => {
    const source = rewrite.startsWith('Wrote') ? 'Wrote the onboarding guide in plain English' : BASE;
    expect(rejected(source, rewrite)).toBe(true);
  });
});

describe('B2-B02: an ordinary English word in the source does not ground a technology', () => {
  // canonicalSkillKey aliases (next -> nextjs, node -> nodejs, net -> net) and case-folded matching
  // of case-sensitive terms (go, spring) let a common word stand in for the technology.
  it.each([
    ['Next.js from "next"', 'Planned the next release of the billing app with the team', 'Planned the Next.js release of the billing app with the team'],
    ['Go from "go"', 'Helped the team go live with the new billing service', 'Helped the team go live with the new Go billing service'],
    ['.NET from "net"', 'Reported net revenue figures for the billing team weekly', 'Reported .NET revenue figures for the billing team weekly'],
    ['Node.js from "node"', 'Mapped each node of the routing graph for the billing team', 'Mapped each Node.js node of the routing graph for the billing team'],
    ['Spring from "spring"', 'Built the spring 2023 billing dashboard for the finance team', 'Built the Spring 2023 billing dashboard for the finance team in Spring'],
  ])('B2-B02: rejects %s', (_label, source, rewrite) => {
    expect(rejected(source, rewrite)).toBe(true);
  });

  it('through the full verifier the fabricated technology is reverted to the source', () => {
    const pool: ContentItem[] = [
      { id: 'h', parentId: null, section: 'experience', text: '', fields: { title: 'Developer', org: 'Acme' }, source: { kind: 'tex', ref: 'm' }, locked: false, pinned: false, order: 0 },
      { id: 'b', parentId: 'h', section: 'experience', text: 'Planned the next release of the billing app with the team', fields: {}, source: { kind: 'tex', ref: 'm' }, locked: false, pinned: false, order: 0 },
    ];
    const r = verifyTailoring(
      { sections: [{ section: 'experience', items: [{ itemId: 'h', bullets: [{ sourceItemId: 'b', text: 'Planned the Next.js release of the billing app with the team' }] }] }], skills: [] },
      pool,
    );
    // Flipped when B2-B02 was fixed (it used to document the bug: the bullet kept `Next.js`).
    expect(r.selection.sections[0]!.items[0]!.bullets[0]!.text).toBe('Planned the next release of the billing app with the team');
    expect(r.issues.map((i) => [i.kind, i.detail, i.resolution])).toEqual([['unsupported_skill', 'Next.js', 'reverted_to_original']]);
  });
});

describe('B2-B03: credential / scope / number vocabulary gaps', () => {
  it.each([
    ['licence (Canadian spelling)', `${BASE}, holding a professional engineering licence`],
    ['postgraduate', `${BASE} as a postgraduate`],
    ["dean's list", `${BASE} while on the dean's list`],
    ['architected', 'Architected the billing dashboard for the finance team'],
    ['guided a team', `${BASE}; guided a team of engineers`],
    ['"a thousand"', 'Built the billing dashboard for a thousand finance team users'],
    ['Arabic-Indic digits', 'Reduced page load time by ٥٠% for the billing dashboard'],
  ])('B2-B03: rejects %s', (_label, rewrite) => {
    const source = rewrite.startsWith('Reduced') ? 'Reduced page load time for the billing dashboard' : BASE;
    expect(rejected(source, rewrite)).toBe(true);
  });
});

describe('job-skill list poisoning (extraTerms)', () => {
  it('a hostile extraction cannot legitimise a skill: extra terms only add checks', () => {
    // The job's extracted skills are extra *claims to check*, never evidence.
    const poisoned = [{ term: 'Kubernetes', words: ['kubernetes'] }, { term: 'the', words: ['the'] }, { term: 'billing', words: ['billing'] }];
    expect(checkRewrite(`${BASE} on Kubernetes`, BASE, BASE, poisoned)).not.toBeNull();
    expect(checkRewrite(BASE.replace('Built', 'Developed'), BASE, BASE, poisoned)).toBeNull();
  });

  it('a job skill matching a pool skill does not let a bullet borrow it from another entry', () => {
    const pool: ContentItem[] = [
      { id: 'h', parentId: null, section: 'experience', text: '', fields: { title: 'Developer', org: 'Acme' }, source: { kind: 'tex', ref: 'm' }, locked: false, pinned: false, order: 0 },
      { id: 'b', parentId: 'h', section: 'experience', text: BASE, fields: {}, source: { kind: 'tex', ref: 'm' }, locked: false, pinned: false, order: 0 },
      { id: 's', parentId: null, section: 'skills', text: 'Kubernetes', fields: { title: 'Skills' }, source: { kind: 'tex', ref: 'm' }, locked: false, pinned: false, order: 1 },
    ];
    const r = verifyTailoring(
      { sections: [{ section: 'experience', items: [{ itemId: 'h', bullets: [{ sourceItemId: 'b', text: `${BASE} on Kubernetes` }] }] }], skills: [] },
      pool,
      { extraTerms: ['Kubernetes'] },
    );
    expect(r.selection.sections.find((s) => s.section === 'experience')!.items[0]!.bullets[0]!.text).toBe(BASE);
  });
});

describe('heading fields', () => {
  it('a bullet may use its own heading employer, never another entry heading', () => {
    const pool: ContentItem[] = [
      { id: 'h1', parentId: null, section: 'experience', text: '', fields: { title: 'Developer', org: 'Acme' }, source: { kind: 'tex', ref: 'm' }, locked: false, pinned: false, order: 0 },
      { id: 'b1', parentId: 'h1', section: 'experience', text: BASE, fields: {}, source: { kind: 'tex', ref: 'm' }, locked: false, pinned: false, order: 0 },
      { id: 'h2', parentId: null, section: 'experience', text: '', fields: { title: 'Senior Architect', org: 'Google' }, source: { kind: 'tex', ref: 'm' }, locked: false, pinned: false, order: 1 },
      { id: 'b2', parentId: 'h2', section: 'experience', text: 'Answered support tickets for the ads team', fields: {}, source: { kind: 'tex', ref: 'm' }, locked: false, pinned: false, order: 0 },
    ];
    const r = verifyTailoring(
      {
        sections: [
          {
            section: 'experience',
            items: [
              { itemId: 'h1', bullets: [{ sourceItemId: 'b1', text: `${BASE} at Acme` }, { sourceItemId: 'b2', text: `${BASE} at Google` }] },
              { itemId: 'h2', bullets: [{ sourceItemId: 'b2', text: 'As Senior Architect at Google, answered support tickets for the ads team' }] },
            ],
          },
        ],
        skills: [],
      },
      pool,
    );
    const items = r.selection.sections.find((s) => s.section === 'experience')!.items;
    expect(items[0]!.bullets.map((b) => b.text)).toEqual([`${BASE} at Acme`]);
    // Own heading: allowed (the heading says so).
    expect(items[1]!.bullets[0]!.text).toContain('Senior Architect at Google');
  });
});
