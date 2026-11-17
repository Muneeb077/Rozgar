/**
 * Fixer M2-C — user product decision (2026-11-16, docs/loop/M2/BUGS.md): the posting's own
 * location may be named in a cover letter / open answer when it refers to the role, never as a
 * claim about the candidate unless the pool has it. Only the job's structured location fields count.
 *
 * Round 4 (user decision 2026-11-17): the posting's place appears only in the code-written letter
 * framing (letter.ts). The role references below were allowed AI text in rounds 2–3; now any AI
 * sentence naming the posting place is dropped, and the framing names it instead.
 */
import { describe, expect, it } from 'vitest';
import { createTailoringService } from '../../../src/main/tailoring';
import { createMemorySkillCache, createScoringService } from '../../../src/main/scoring';
import { defaultProfile } from '../../../src/shared/contracts/application';
import { fixtureImport, fixtureJob, mockGateway } from '../../helpers/tailoring';
import { wholePoolChecker } from '../../helpers/prose-check';

const POOL = 'Software Developer at Lighthouse Data Systems, Halifax, NS. Built the billing dashboard for the finance team in TypeScript and React.';
const JOB_TEXT = 'Job title: Software Developer\nCompany: Northwind Robotics\nLocation: Toronto, ON\nDescription: Our partners are in Montreal and Ottawa.';
const base = { poolText: POOL, jobText: JOB_TEXT, jobTitle: 'Software Developer', companyName: 'Northwind Robotics' };

const toronto = wholePoolChecker({ ...base, jobLocations: ['Toronto, ON', 'Toronto', 'ON'] });
const vancouver = wholePoolChecker({ ...base, jobLocations: ['Vancouver, BC', 'Vancouver', 'BC'] });
const remote = wholePoolChecker({ ...base, jobLocations: ['Remote - Canada', null, null] });
const kept = (c: ReturnType<typeof wholePoolChecker>, s: string) => c.sentence(s) === null;

describe('job location: round 4, role references in AI text are dropped (the framing names the place)', () => {
  it.each([
    'I am excited to apply for the Toronto-based role at Northwind Robotics.',
    'I would be glad to join your Toronto office.',
    'This position in Toronto fits my work on the billing dashboard.',
    'I am excited to apply for this position in toronto.',
    'I would be glad to join your toronto office as a Software Developer.',
    'The Software Developer role in Toronto, Ontario matches my work on the billing dashboard.',
    'I am applying to Northwind Robotics in Toronto.',
    "Northwind Robotics's Toronto office is where I hope to build dashboards.",
  ])('Toronto posting drops "%s"', (s) => {
    expect(kept(toronto, s)).toBe(false);
  });

  it.each([
    'The position is based in Vancouver, BC.',
    'I am excited about the Software Developer role, based in Vancouver, BC.',
    'The role in Vancouver, British Columbia fits my billing dashboard work.',
    'I would like the Vancouver-based Software Developer role at your Vancouver office.',
  ])('Vancouver posting drops "%s"', (s) => {
    expect(kept(vancouver, s)).toBe(false);
  });
});

describe('job location: rejected when claimed about the candidate', () => {
  it.each([
    'I live in Toronto.',
    'I live in toronto and built the billing dashboard.',
    'My Toronto experience includes the billing dashboard.',
    'I worked in Toronto on the billing dashboard.',
    'I worked in your Toronto office on the billing dashboard.',
    'I am based in Toronto.',
    'I built the billing dashboard for clients in Toronto.',
    'I have Toronto experience with billing dashboards.',
  ])('Toronto posting drops "%s"', (s) => {
    expect(kept(toronto, s)).toBe(false);
  });

  it.each(['I am based in Vancouver, BC.', 'I moved to Vancouver, British Columbia to build the billing dashboard.', 'My vancouver clients used the billing dashboard.'])(
    'Vancouver posting drops "%s"',
    (s) => {
      expect(kept(vancouver, s)).toBe(false);
    },
  );

  it('places named only in the description are not the posting location', () => {
    expect(kept(toronto, 'I would be glad to join your Montreal office.')).toBe(false);
    expect(kept(toronto, 'This position in Ottawa fits my work.')).toBe(false);
  });

  it('a different posting location does not allow Toronto', () => {
    expect(kept(vancouver, 'I would be glad to join your Toronto office.')).toBe(false);
  });

  it('no location fields: the old behaviour (city dropped) holds', () => {
    expect(kept(wholePoolChecker(base), 'I would be glad to join your Toronto office.')).toBe(false);
  });

  it('a remote posting never makes "Remote" a place, nor a claim about the candidate', () => {
    expect(kept(remote, 'I would be glad to join your Remote office.')).toBe(false);
    expect(kept(remote, 'I have Remote experience with the billing dashboard.')).toBe(false);
    // Round 5 (B2-E03): where the candidate lives is never AI text. "Canada" from "Remote - Canada" is
    // still not the posting's place: a pool-backed sentence naming Canada is kept.
    expect(kept(remote, 'I live in Canada and built the billing dashboard.')).toBe(false);
    const canada = wholePoolChecker({ ...base, poolText: `${POOL} Served clients across Canada.`, jobLocations: ['Remote - Canada', null, null] });
    expect(kept(canada, 'I served clients across Canada with the billing dashboard.')).toBe(true);
  });

  it('round 4: the pool having the posting place no longer grounds it in AI text (no exceptions)', () => {
    expect(kept(wholePoolChecker({ ...base, jobLocations: ['Halifax, NS'] }), 'I worked in Halifax on the billing dashboard.')).toBe(false);
    // Another posting place: the pool's Halifax grounds the sentence as before.
    expect(kept(toronto, 'I worked in Halifax on the billing dashboard.')).toBe(true);
  });
});

describe('job location: the service passes the posting location to the checker', () => {
  const imp = fixtureImport();
  const pool = imp.items;
  const letter = (paragraphs: string[]) => {
    // Round 5: each paragraph is one sentence citing the Chess Arena project.
    const g = mockGateway({ cover_letter: { paragraphs: paragraphs.map((text) => ({ sentences: [{ cites: 'proj-chess-arena', text }] })) } });
    const scoring = createScoringService({ gateway: g.gateway, content: { list: () => pool }, cache: createMemorySkillCache() });
    return createTailoringService({
      gateway: g.gateway,
      content: { list: () => pool, getTemplate: () => ({ template: imp.template, sourceName: 'master.tex', importedAt: '' }) },
      resume: { build: () => Promise.reject(new Error('unused')) },
      scoring,
      getProfile: () => defaultProfile(),
    }).coverLetter(fixtureJob({ location: 'Calgary, AB', city: 'Calgary', province: 'AB' }));
  };

  // The fixture pool itself has Toronto (an earlier employer), so the posting here is in Calgary.
  it('the framing names the place; AI sentences naming it (role reference or residence claim) are dropped', async () => {
    const c = await letter(['I am excited to apply for the Calgary-based role at Northwind Robotics.', 'I live in Calgary.', 'I built Chess Arena with React.']);
    expect(c.text).toContain('the Software Developer position at Northwind Robotics in Calgary, AB.');
    expect(c.text).toContain('I built Chess Arena with React.');
    expect(c.text).not.toContain('Calgary-based');
    expect(c.text).not.toContain('I live in Calgary');
    expect(c.issues).toHaveLength(2);
  });
});
