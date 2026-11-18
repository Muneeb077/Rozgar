/**
 * M3-0c: citations for the review screen. The tailoring service returns each kept AI sentence of the
 * letter body and of an `ai_draft` answer with its cited pool id and a code-written label
 * (`citeLabel`: org/title + bullet ordinal from the pool entry, never AI text), and reports the
 * prepare steps in order. B3-03: there is one cited-paragraph checker; `checkCitedParagraphs` with
 * `{ sentences: true }` returns the same paragraphs and issues as without it, plus the kept sentences.
 */
import { describe, expect, it } from 'vitest';
import { DraftSentenceSchema } from '../../../src/shared/contracts/tailoring';
import { defaultProfile, type PrepareStep } from '../../../src/shared/contracts/application';
import type { ContentItem } from '../../../src/shared/contracts/content';
import { checkCitedParagraphs, createTailoringService, type DraftCheckInput } from '../../../src/main/tailoring';
import { citeLabel } from '../../../src/main/tailoring/service';
import { createMemorySkillCache, createScoringService } from '../../../src/main/scoring';
import { FIXTURE_SCORE, fixtureImport, fixtureJob, mockGateway } from '../../helpers/tailoring';
import { CH, citedAnswers, citedLetter, EDU, GOOD_COVER_LETTER, GOOD_TAILOR, HB, LH, PP } from '../../helpers/tailoring-fixtures';

const imp = fixtureImport();
const pool = imp.items;
const job = fixtureJob();
const input = (kind: 'letter' | 'answer'): DraftCheckInput => ({ pool, jobTitle: job.title, companyName: job.companyName, jobLocations: [job.location, job.city, job.province], kind });

function service(respond: Parameters<typeof mockGateway>[0]) {
  const g = mockGateway(respond);
  const svc = createTailoringService({
    gateway: g.gateway,
    content: { list: () => pool, getTemplate: () => ({ template: imp.template, sourceName: 'master.tex', importedAt: '' }) },
    resume: {
      build: () => Promise.resolve({ ok: true, tex: '', pdf: new Uint8Array([1]), warnings: [], report: { passed: true, pageCount: 1, checks: [] } }),
    },
    scoring: createScoringService({ gateway: g.gateway, content: { list: () => pool }, cache: createMemorySkillCache() }),
    getProfile: () => defaultProfile(),
  });
  return { svc, mock: g.mock };
}

describe('citeLabel (code-written from the pool entry)', () => {
  it('names the entry by its org, else its title, and a bullet by its ordinal', () => {
    expect(citeLabel(pool, LH)).toBe('Lighthouse Data Systems');
    expect(citeLabel(pool, `${LH}.b1`)).toBe('Lighthouse Data Systems · bullet 1');
    expect(citeLabel(pool, `${LH}.b4`)).toBe('Lighthouse Data Systems · bullet 4');
    expect(citeLabel(pool, `${CH}.b2`)).toBe('Chess Arena · bullet 2');
    expect(citeLabel(pool, PP)).toBe('PantryPal');
    expect(citeLabel(pool, EDU)).toBe('Atlantic Coast University');
    expect(citeLabel(pool, HB)).toBe('Harbour Imaging Lab – Atlantic Coast University');
    expect(citeLabel(pool, 'skills-frontend')).toBe('Frontend');
  });

  it('is null for contact items, unknown ids and orphan bullets', () => {
    expect(citeLabel(pool, 'contact')).toBeNull();
    expect(citeLabel(pool, 'contact.email')).toBeNull();
    expect(citeLabel(pool, 'exp-nope')).toBeNull();
    const orphan: ContentItem = { ...pool.find((i) => i.id === `${LH}.b1`)!, id: 'x.b1', parentId: 'x' };
    expect(citeLabel([...pool, orphan], 'x.b1')).toBeNull();
  });

  it('follows the master-resume order of bullets, not their ids; falls back to the section name; caps long names', () => {
    const top: ContentItem = { id: 'exp-z', parentId: null, section: 'experience', text: '', fields: {}, source: { kind: 'manual', ref: 'user' }, locked: false, pinned: false, order: 9 };
    const b = (id: string, order: number): ContentItem => ({ ...top, id, parentId: 'exp-z', order });
    const p = [top, b('exp-z.b9', 0), b('exp-z.b1', 1)];
    expect(citeLabel(p, 'exp-z.b9')).toBe('Experience · bullet 1');
    expect(citeLabel(p, 'exp-z.b1')).toBe('Experience · bullet 2');
    const long = { ...top, fields: { org: `**${'A'.repeat(300)}**` } };
    const label = citeLabel([long], 'exp-z')!;
    expect(label.length).toBeLessThanOrEqual(120);
    expect(label).not.toContain('*');
  });
});

describe('checkCitedParagraphs({ sentences: true }) (B3-03: single checker)', () => {
  const replies = [
    GOOD_COVER_LETTER,
    citedLetter(
      [[`${LH}.b1`, 'At Lighthouse Data Systems I built an automated test suite for Beacon 3.0. It had 48 unit tests in C++.']],
      [[` ${CH}.b1 `, 'I built Chess Arena, a real-time multiplayer chess platform with React, Node.js and MongoDB.']],
      [['contact.email', 'You can reach me at jane.example@example.com any time.']],
      [['nope', 'I built Chess Arena, a real-time multiplayer chess platform.']],
    ),
  ];
  for (const [n, reply] of replies.entries()) {
    for (const kind of ['letter', 'answer'] as const) {
      it(`reply ${n} (${kind}): same paragraphs and issues as without the option; every kept sentence listed in order`, () => {
        const ref = checkCitedParagraphs(reply.paragraphs, input(kind));
        const got = checkCitedParagraphs(reply.paragraphs, input(kind), { sentences: true });
        expect(Object.keys(ref).sort()).toEqual(['issues', 'paragraphs']);
        expect(got.paragraphs).toEqual(ref.paragraphs);
        expect(got.issues).toEqual(ref.issues);
        expect(got.sentences.map((s) => s.text).join(' ')).toBe(ref.paragraphs.join(' '));
        const ids = new Set(pool.filter((i) => i.section !== 'contact').map((i) => i.id));
        for (const s of got.sentences) {
          expect(s.cites).toBe(s.cites.trim());
          expect(ids.has(s.cites)).toBe(true);
          expect(citeLabel(pool, s.cites)).not.toBeNull();
        }
      });
    }
  }

  it('a split sentence lists each part with the same (trimmed) cite; dropped sentences are not listed', () => {
    const reply = citedLetter(
      [[` ${LH}.b1 `, 'At Lighthouse Data Systems I built an automated test suite for Beacon 3.0. It had 48 unit tests in C++.']],
      [['nope', 'I built Chess Arena, a real-time multiplayer chess platform.']],
    );
    const got = checkCitedParagraphs(reply.paragraphs, input('letter'), { sentences: true });
    expect(got.sentences.length).toBeGreaterThanOrEqual(1);
    expect(new Set(got.sentences.map((s) => s.cites))).toEqual(new Set([`${LH}.b1`]));
    expect(got.issues.some((i) => i.kind === 'unknown_source')).toBe(true);
  });

  it('returns the exact kept sentence and cite', () => {
    const got = checkCitedParagraphs(citedLetter([[`${CH}.b1`, 'I built Chess Arena, a real-time multiplayer chess platform with React, Node.js and MongoDB.']]).paragraphs, input('letter'), { sentences: true });
    expect(got.sentences).toEqual([{ cites: `${CH}.b1`, text: 'I built Chess Arena, a real-time multiplayer chess platform with React, Node.js and MongoDB.' }]);
    expect(got.paragraphs).toEqual(['I built Chess Arena, a real-time multiplayer chess platform with React, Node.js and MongoDB.']);
  });
});

describe('tailoring service returns citations and reports steps', () => {
  const ANSWER = [
    [`${CH}.b1`, 'I built Chess Arena, a real-time multiplayer chess platform with React, Node.js, Socket.IO and MongoDB.'],
    [EDU, 'I hold a PhD and have 10 years of Kubernetes experience.'],
  ] as const;

  it('coverLetter: kept body sentences in letter order with labels; dropped ones are issues only', async () => {
    const { svc } = service({ cover_letter: GOOD_COVER_LETTER });
    const r = await svc.coverLetter(job);
    expect(r.sentences!.length).toBe(2);
    expect(r.sentences!.map((s) => s.citeLabel)).toEqual(['Lighthouse Data Systems', 'Chess Arena · bullet 1']);
    for (const s of r.sentences!) {
      expect(DraftSentenceSchema.safeParse(s).success).toBe(true);
      expect(s.citeLabel).toBe(citeLabel(pool, s.cites));
    }
    let at = 0;
    for (const s of r.sentences!) {
      const i = r.text.indexOf(s.text, at);
      expect(i).toBeGreaterThan(at === 0 ? -1 : at - 1);
      at = i + s.text.length;
    }
    expect(r.sentences!.map((s) => s.text).join(' ')).not.toMatch(/PhD|enjoy/);
    expect(r.issues.length).toBeGreaterThanOrEqual(2);
  });

  it('an empty body gives no letter and no sentences', async () => {
    const { svc } = service({ cover_letter: citedLetter([[EDU, 'I hold a PhD and have 10 years of Kubernetes experience.']]) });
    const r = await svc.coverLetter(job);
    expect(r.text).toBe('');
    expect(r.sentences).toEqual([]);
  });

  it('answers: an ai_draft answer lists its kept sentences; a Profile answer has none', async () => {
    const { svc } = service({ answer: citedAnswers([1, ANSWER]) });
    const r = await svc.answers(job, ['Describe a project you are proud of.', 'What are your salary expectations?']);
    const ai = r.answers.find((a) => a.origin === 'ai_draft')!;
    expect(ai.sentences).toEqual([{ text: ai.answer, cites: `${CH}.b1`, citeLabel: 'Chess Arena · bullet 1' }]);
    const prof = r.answers.find((a) => a.origin === 'profile')!;
    expect(prof.sentences).toBeUndefined();
    expect(r.issues).toHaveLength(1);
  });

  it('prepare reports score → tailor → ground → render → letter → answers, in order, as each starts', async () => {
    const steps: PrepareStep[] = [];
    const tasksAt: Array<[string, PrepareStep | undefined]> = [];
    const { svc } = service((call) => {
      tasksAt.push([call.req.task, steps.at(-1)]);
      return { score: FIXTURE_SCORE, tailor: GOOD_TAILOR, cover_letter: GOOD_COVER_LETTER, answer: citedAnswers([1, ANSWER]) }[call.req.task];
    });
    await svc.prepare(job, { questions: ['Describe a project you are proud of.'], onStep: (s) => steps.push(s) });
    expect(steps).toEqual(['score', 'tailor', 'ground', 'render', 'letter', 'answers']);
    expect(tasksAt).toEqual([
      ['score', 'score'],
      ['tailor', 'tailor'],
      ['cover_letter', 'letter'],
      ['answer', 'answers'],
    ]);
  });

  it('a throwing step listener does not break prepare', async () => {
    const { svc } = service({ score: FIXTURE_SCORE, tailor: GOOD_TAILOR, cover_letter: GOOD_COVER_LETTER, answer: { answers: [] } });
    const r = await svc.prepare(job, {
      onStep: () => {
        throw new Error('listener');
      },
    });
    expect(r.coverLetter.text).not.toBe('');
  });
});
