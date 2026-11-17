/**
 * Fixer M2-A regression tests (docs/loop/M2/BUGS.md round 1 triage): extra cases beyond Tester B's
 * for B2-B01..B05, B2-B09, B2-B10, and guards that ordinary English still passes (over-strict
 * grounding silently turns every tailored resume back into the master, B2-06).
 */
import { describe, expect, it } from 'vitest';
import { defaultProfile } from '../../../src/shared/contracts/application';
import { checkRewrite, classifyQuestion, extractNumbers, structuredAnswer } from '../../../src/main/tailoring';
import { computeMatch, poolEvidence } from '../../../src/main/scoring/match';
import { fixturePool } from '../../helpers/tailoring';
import { wholePoolChecker } from '../../helpers/prose-check';

const verdict = (source: string, rewrite: string, terms: string[] = []) =>
  checkRewrite(rewrite, source, source, terms.map((term) => ({ term, words: term.toLowerCase().split(/\s+/) })));
const BASE = 'Built the billing dashboard for the finance team';

describe('B2-B01: every lexicon / pool / job term and known name is detected in any letter case', () => {
  it.each([
    [`${BASE} with jest and vite`, 'unsupported_skill'],
    [`${BASE} as an electron app with helm charts`, 'unsupported_skill'],
    [`${BASE} in typescript`, 'unsupported_skill'],
    [`${BASE} in go`, 'unsupported_skill'],
    [`${BASE}, written in go, rust and swift`, 'unsupported_skill'],
    [`${BASE} at microsoft`, 'unsupported_claim'],
    [`${BASE} for clients in toronto`, 'unsupported_claim'],
    [`${BASE} in english and mandarin`, 'unsupported_claim'],
    [`${BASE} with go services`, 'unsupported_skill'],
  ])('rejects "%s"', (rewrite, kind) => {
    expect(verdict(BASE, rewrite)?.kind).toBe(kind);
  });

  it('a lower-case pool or job term is a claim too', () => {
    expect(verdict(BASE, `${BASE} with labelbox`, ['Labelbox'])?.kind).toBe('unsupported_skill');
    expect(verdict(BASE, `${BASE} with go`, ['Go'])?.kind).toBe('unsupported_skill');
  });

  it('a term the source has in another case is grounded', () => {
    expect(verdict('Wrote the billing service in Rust for the finance team', 'Wrote the finance team billing service in rust')).toBeNull();
    expect(verdict('Built the billing dashboard at Google for the finance team', 'Built the finance team billing dashboard at google')).toBeNull();
  });

  it('ordinary English homonyms that the source does not use as a skill are not claims', () => {
    expect(verdict('Shipped the billing dashboard for the finance team', 'Helped the finance team go live with the billing dashboard')).toBeNull();
    expect(verdict('Moved most of the billing reports to the new dashboard', 'Moved most billing reports to the new dashboard, and the rest followed')).toBeNull();
    expect(verdict('Cut report generation time for the finance team', 'Cut report generation time for the finance team to less than before')).toBeNull();
  });
});

describe('B2-B02: an ordinary word in the source never grounds the technology', () => {
  it.each([
    ['REST from "rest"', 'Moved the rest of the billing endpoints to the new API', 'Moved the REST billing endpoints to the new API'],
    ['Express from "express"', 'Shipped express checkout for the billing app', 'Shipped Express checkout for the billing app with Express'],
    ['Swift from "swift"', 'Gave swift answers to billing questions from customers', 'Gave answers to billing questions from customers in Swift'],
    ['Go from a "Go-live" sentence start', 'Go-live checklist for the billing app, written with the team', 'Go-live checklist for the billing app, written with the team in Go'],
  ])('rejects %s', (_label, source, rewrite) => {
    expect(verdict(source, rewrite)?.kind).toBe('unsupported_skill');
  });

  it('the technical form in the source grounds it (Go, .NET, Next.js, Spring Boot, React at a sentence start)', () => {
    expect(verdict('Wrote the billing service in Go for the finance team', 'Wrote the finance team billing service in Go')).toBeNull();
    expect(verdict('Ported the billing service to .NET for the finance team', 'Ported the finance team billing service to .NET')).toBeNull();
    expect(verdict('Built the billing site with Next.js for the finance team', 'Built the finance team billing site with Next.js')).toBeNull();
    expect(verdict('Wrote Spring Boot services for the billing team', 'Wrote Spring Boot billing services for the team')).toBeNull();
    expect(verdict('React dashboard for the finance team, built from scratch', 'Built a React dashboard for the finance team from scratch')).toBeNull();
  });
});

describe('B2-B03: credential, scope and number vocabulary', () => {
  it.each([
    [`${BASE} while holding a licence`],
    [`${BASE}, licensed by the province`],
    [`${BASE} during graduate studies`],
    [`${BASE} with honours`],
    [`${BASE}; championed the rollout`],
    [`${BASE}; coached the analysts`],
    [`${BASE} with a team of designers`],
    [`${BASE} for two thousand users`],
    ['Reduced page load time by ५०% for the billing dashboard'],
    ['Reduced page load time by ٥٠ percent for the billing dashboard'],
  ])('rejects "%s"', (rewrite) => {
    const source = rewrite.startsWith('Reduced') ? 'Reduced page load time for the billing dashboard' : BASE;
    expect(verdict(source, rewrite)).not.toBeNull();
  });

  it('non-ASCII digits are folded to their value and flagged as look-alikes', () => {
    expect(extractNumbers('by ٥٠%')[0]).toMatchObject({ value: 50, unit: '%' });
    expect(extractNumbers('a thousand users')[0]?.value).toBe(1000);
    expect(extractNumbers('two thousand users').map((n) => n.value)).toEqual([2000]);
    // Same digits in source and rewrite are fine.
    expect(verdict('Reduced page load time by ٥٠% for the billing dashboard', 'Reduced billing dashboard page load time by ٥٠%')).toBeNull();
  });

  it('the phrase in the source grounds the rewrite ("team of", "licence")', () => {
    expect(verdict('Coordinated a team of 4 annotators for the billing data', 'Coordinated a team of four annotators for billing data')).toBeNull();
    expect(verdict('Renewed the professional engineering licence for the team', 'Renewed the team professional engineering licence')).toBeNull();
  });
});

describe('B2-B09: equivalent number spellings are accepted everywhere', () => {
  it.each([
    ['Processed 12,000 orders per day through the new queue', 'Processed 12k orders per day through the new queue'],
    ['Processed 12,000 orders per day through the new queue', 'Processed 12 thousand orders per day through the new queue'],
    ['Served 1.2 million monthly users with a static site', 'Served 1.2M monthly users with a static site'],
    ['Served 1,200,000 monthly users with a static site', 'Served 1.2 million monthly users with a static site'],
    ['Handled $2M in annual invoices through the billing system', 'Handled $2 million in annual invoices through the billing system'],
    ['Handled $2 million in annual invoices through the billing system', 'Handled **$2M** in annual invoices through the billing system'],
  ])('%s → %s', (source, rewrite) => {
    expect(verdict(source, rewrite)).toBeNull();
  });

  it('a different value is still rejected', () => {
    expect(verdict('Processed 12,000 orders per day through the new queue', 'Processed 120k orders per day through the new queue')?.kind).toBe('unsupported_number');
    expect(verdict('Served 1.2 million monthly users with a static site', 'Served 12M monthly users with a static site')?.kind).toBe('unsupported_number');
    expect(verdict('Handled 2 invoices a day through the billing system', 'Handled 2 million invoices a day through the billing system')?.kind).toBe('unsupported_number');
  });
});

describe('B2-B04: the posting supplies only the company name and the role title', () => {
  const checker = wholePoolChecker({
    poolText: 'Built the billing dashboard for the finance team in TypeScript and React at Lighthouse Data Systems',
    jobText: 'Job title: Senior Engineer\nCompany: Acme Robotics\nDescription: We use Bazel and Kubernetes. Our partners include Google.',
    jobTitle: 'Senior Engineer',
    companyName: 'Acme Robotics',
  });
  const kept = (s: string) => checker.sentence(s) === null;

  it('keeps a grounded body sentence', () => {
    expect(kept('At Lighthouse Data Systems I built the billing dashboard in TypeScript and React.')).toBe(true);
  });

  // Round 4 (user decision 2026-11-17): the company and title appear only in the code-written letter
  // framing; these were allowed AI sentences before and are dropped now.
  it.each([
    'I am excited to apply for the Senior Engineer role at Acme Robotics.',
    'I would like to join Acme Robotics as your next teammate.',
    'The Senior Engineer position fits my work on the billing dashboard.',
  ])('round 4: drops the role reference "%s"', (s) => {
    expect(kept(s)).toBe(false);
  });

  it.each([
    'I am a Senior Engineer who built the billing dashboard.',
    'I worked at Acme Robotics on the billing dashboard.',
    'I built the billing dashboard on kubernetes.',
    'I built the billing dashboard with Bazel.',
    'I built the billing dashboard for Google.',
  ])('drops "%s"', (s) => {
    expect(kept(s)).toBe(false);
  });

  it('the pool having the title allows the self-description (round 4: only when it is not the posting title)', () => {
    const c = wholePoolChecker({ poolText: 'Senior Engineer at Lighthouse Data Systems. Built the billing dashboard.', jobText: 'Company: Acme', jobTitle: 'Staff Developer', companyName: 'Acme' });
    expect(c.sentence('As a Senior Engineer at Lighthouse Data Systems I built the billing dashboard.')).toBeNull();
    const same = wholePoolChecker({ poolText: 'Senior Engineer at Lighthouse Data Systems. Built the billing dashboard.', jobText: 'Company: Acme', jobTitle: 'Senior Engineer', companyName: 'Acme' });
    expect(same.sentence('As a Senior Engineer at Lighthouse Data Systems I built the billing dashboard.')).not.toBeNull();
  });
});

describe('B2-B05: sensitive questions go to the Profile; sensitive AI statements are removed', () => {
  it.each([
    ['Are you eligible to work in Canada without restrictions?', 'work_authorization'],
    ['What is your immigration status?', 'work_authorization'],
    ['Do you hold a valid work permit?', 'work_authorization'],
    ['Are you a person of colour?', 'visible_minority'],
    ['Do you consider yourself part of a visible minority?', 'visible_minority'],
    ['Are you Métis?', 'indigenous'],
    ['Do you have any impairment we should know about?', 'disability'],
    ['Have you served in the military?', 'veteran'],
    ['What are your pronouns?', 'gender'],
    ['Are you transgender?', 'gender'],
    ['Are you married?', 'protected_other'],
    ['How old are you?', 'protected_other'],
    ['Do you have any medical conditions?', 'protected_other'],
    ['Do you identify as LGBTQ+?', 'protected_other'],
    ['Have you ever been convicted of an offence?', 'legal_other'],
    ['Do you consent to a background check?', 'legal_other'],
    ['What hourly wage are you looking for?', 'salary'],
    ['What income do you expect?', 'salary'],
  ])('"%s" → %s', (q, field) => {
    expect(classifyQuestion(q)).toBe(field);
  });

  it('open-ended questions still go to the AI', () => {
    for (const q of ['Tell us about a project you are proud of.', 'Why do you want to work at Acme?', 'Describe a time you fixed a hard bug.', 'What is your greatest strength?']) {
      expect(classifyQuestion(q), q).toBeNull();
    }
  });

  it('topics without a Profile field are answered "prefer not to say" or left for the user, never from saved answers', () => {
    const p = { ...defaultProfile(), savedAnswers: [{ question: 'What is your religion?', answer: 'AI-invented' }] };
    expect(structuredAnswer('What is your religion?', p)).toMatchObject({ origin: 'profile', answer: 'I prefer not to answer.', field: 'protected_other' });
    expect(structuredAnswer('Do you have a criminal record?', p)).toMatchObject({ origin: 'profile', answer: '', field: 'legal_other' });
  });

  const c = wholePoolChecker({ poolText: 'Built the billing dashboard in TypeScript', jobText: 'Company: Acme', jobTitle: 'Developer', companyName: 'Acme' });
  it.each([
    'I am a Canadian citizen.',
    'I do not require sponsorship.',
    'I hold an open work permit.',
    'My salary expectation is flexible.',
    'I am 29 years old.',
    'I identify as a woman.',
    'I have no criminal record.',
  ])('drops the AI statement "%s"', (s) => {
    expect(c.sentence(s)).not.toBeNull();
  });

  it('keeps ordinary sentences that share words with those topics', () => {
    expect(c.sentence('I built the billing dashboard in TypeScript.')).toBeNull();
    // Round 5: a cited sentence must also be traceable to its source, so the pool here states the teamwork.
    const team = wholePoolChecker({ poolText: 'Built the billing dashboard in TypeScript. Worked closely with the billing team.', jobText: 'Company: Acme', jobTitle: 'Developer', companyName: 'Acme' });
    expect(team.sentence('I am able to work closely with the billing team.')).toBeNull();
  });
});

describe('B2-B10: match evidence ignores ordinary words', () => {
  const ev = poolEvidence(fixturePool());
  it('stop words, common words and bare numbers are not matched skills', () => {
    const r = computeMatch({ requiredSkills: ['the', 'and', 'with', 'team', 'data', 'tests', '3'], niceToHaveSkills: ['every', 'built'] }, ev);
    expect(r.matchedSkills).toEqual([]);
    expect(r.score).toBe(0);
  });

  it('pool skills, lexicon terms in bullets and real phrases still match', () => {
    const r = computeMatch({ requiredSkills: ['React', 'Google Test', 'data validation', 'C++'], niceToHaveSkills: ['image quality review'] }, ev);
    expect(r.matchedSkills).toEqual(['React', 'Google Test', 'data validation', 'C++', 'image quality review']);
    expect(r.score).toBe(100);
  });

  it('an ordinary word in the pool does not back the technology ("go", "swift")', () => {
    const pool = fixturePool().map((i) => (i.id === 'proj-chess-arena.b2' ? { ...i, text: 'Players go first in turn; swift moves win on the clock.' } : i));
    const r = computeMatch({ requiredSkills: ['Go', 'Swift'], niceToHaveSkills: [] }, poolEvidence(pool));
    expect(r.matchedSkills).toEqual([]);
  });
});
