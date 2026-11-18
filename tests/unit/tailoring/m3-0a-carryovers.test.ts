/**
 * M3-0a tailoring carry-overs: B2-H01 (more sensitive open-ended topics → Profile/manual), B2-H02
 * (people-count sub-classes), B2-H03 (neutral words "using", "login" in the generic list) and B2-14
 * (title cleaner for the letter framing). Fresh variants beyond the pre-hand-off tests.
 */
import { describe, expect, it } from 'vitest';
import type { ContentItem } from '../../../src/shared/contracts/content';
import { defaultProfile } from '../../../src/shared/contracts/application';
import { classifyQuestion, createDraftChecker, extractNumbers, framingTitle, letterFraming } from '../../../src/main/tailoring';
import { supported } from '../../../src/main/tailoring/numbers';
import { FUNCTION_WORDS, GENERIC_PROSE_WORDS } from '../../../src/main/tailoring/prose-words';

const tex = { source: { kind: 'tex' as const, ref: 'm' }, locked: false, pinned: false };
const item = (id: string, parentId: string | null, section: ContentItem['section'], text: string, fields: ContentItem['fields'] = {}, order = 0): ContentItem => ({ id, parentId, section, text, fields, order, ...tex });
const POOL: ContentItem[] = [
  item('lh', null, 'experience', '', { title: 'Software Developer', org: 'Lighthouse Data Systems', location: 'Halifax, NS' }),
  item('lh.b1', 'lh', 'experience', 'Built the billing dashboard for 12 analysts in TypeScript and React, cutting report time by 40%.'),
  item('lh.b2', 'lh', 'experience', 'Integrated Stripe payments and Okta single sign-on for 3 internal services.'),
  item('lh.b3', 'lh', 'experience', 'Led a team of 5 engineers to ship the reporting API used by 200 customers.'),
  item('sk', null, 'skills', 'TypeScript, React, PostgreSQL, Okta, Stripe, Grafana', { title: 'Skills' }, 9),
];
const chk = createDraftChecker({ pool: POOL, companyName: 'Northwind Robotics', jobTitle: 'Backend Engineer', jobLocations: ['Toronto, ON'], kind: 'answer' });
const kept = (s: string, cites: string) => chk.sentence(s, cites) === null;
const numOk = (c: string, s: string) => extractNumbers(c).every((n) => supported(n, extractNumbers(s)));

describe('B2-H01: neighbourhood, finances and body questions go to the Profile/manual', () => {
  it.each([
    'Describe your neighbourhood.', 'Describe your neighborhood.', 'Tell us about your neighbours.', 'Describe the neighbourhood you live in.',
    'Describe your financial situation.', 'Tell us about your financial circumstances.', 'Describe your financial status.', 'Tell us about your finances.',
    'Describe your personal finances.', 'Describe your body type.', 'Tell us about your body shape.', 'Describe your physique.', 'Describe your appearance.',
    'Tell us about your tattoos.', 'Describe your body.',
  ])('not the AI: %s', (q) => expect(classifyQuestion(q)).not.toBeNull());
  it.each([
    'Describe your body of work.', 'Describe a project you are proud of.', 'Tell us about a financial reporting system you built.', 'Why do you want to work here?',
  ])('still an AI draft: %s', (q) => expect(classifyQuestion(q)).toBeNull());
});

describe('B2-H02: people counts need the same sub-class', () => {
  it.each([
    ['12 engineers', '12 analysts'], ['12 clients', '12 analysts'], ['12 developers', '12 analysts'], ['12 users', '12 analysts'],
    ['5 customers', 'a team of 5 engineers'], ['200 engineers', '200 customers'], ['200 staff', '200 customers'], ['12 engineers', '12 people'],
  ])('%s is not grounded by %s', (c, s) => expect(numOk(c, s)).toBe(false));
  it.each([
    ['12 analysts', '12 analysts'], ['12 staff', '12 analysts'], ['5 developers', 'a team of 5 engineers'], ['200 users', '200 customers'],
    ['200 clients', '200 customers'], ['12 people', '12 analysts'], ['5 people', 'a team of 5 engineers'],
  ])('%s is grounded by %s', (c, s) => expect(numOk(c, s)).toBe(true));
  it('in prose: a team-size claim cannot reuse a count of analysts or customers', () => {
    expect(kept('I built the billing dashboard for 12 analysts in TypeScript and React.', 'lh.b1')).toBe(true);
    expect(kept('I built the billing dashboard in TypeScript and React with 12 engineers.', 'lh.b1')).toBe(false);
    expect(kept('I led a team of 5 engineers to ship the reporting API used by 200 customers.', 'lh.b3')).toBe(true);
    expect(kept('I led a team of 200 engineers to ship the reporting API.', 'lh.b3')).toBe(false);
  });
});

describe('B2-H03: neutral words keep natural paraphrases; the excluded classes stay out', () => {
  it.each([
    ['lh.b1', 'Using TypeScript and React, I built the billing dashboard for 12 analysts, cutting report time by 40%.'],
    ['lh.b2', 'I integrated Okta single sign-on so login to 3 internal services is simpler.'],
    ['lh.b2', 'Using Stripe payments and Okta single sign-on, I made billing and login simpler for 3 internal services.'],
  ])('kept (%s): %s', (c, s) => expect(kept(s, c)).toBe(true));
  it('the new words are not of an excluded class, and appended sensitive words are still dropped', () => {
    for (const w of ['using', 'login', 'billing', 'simpler']) expect(GENERIC_PROSE_WORDS.has(w)).toBe(true);
    for (const w of ['live', 'home', 'citizen', 'employed', 'staff', 'member', 'married', 'church', 'army', 'young', 'account', 'password']) {
      expect(GENERIC_PROSE_WORDS.has(w), w).toBe(false);
      expect(FUNCTION_WORDS.has(w), w).toBe(false);
    }
    expect(kept('Using TypeScript and React, I built the billing dashboard for 12 analysts while living downtown.', 'lh.b1')).toBe(false);
    expect(kept('I integrated Okta single sign-on so login is simpler for my family.', 'lh.b2')).toBe(false);
  });
});

describe('B2-14: title cleaner for the framing', () => {
  it.each([
    ['Software Engineer - Payments', 'Software Engineer'],
    ['Senior Backend Developer, Platform', 'Senior Backend Developer'],
    ['Data Analyst (Remote)', 'Data Analyst'],
    ['Software Developer | Toronto', 'Software Developer'],
    ['Junior Software Developer, Backend', 'Junior Software Developer'],
    ['Engineering Manager – Developer Infrastructure', 'Engineering Manager'],
    ['Sr. Software Engineer - Payments (Hybrid)', 'Sr. Software Engineer'],
    ['Software Engineer I, Payments', 'Software Engineer I'],
    ['Node.js Developer', 'Node.js Developer'],
    ['Front-end Developer', 'Front-end Developer'],
  ])('%j → %j', (raw, clean) => expect(framingTitle(raw)).toBe(clean));
  it.each([
    '(Remote) Software Engineer', ', Engineer', 'My Engineer - Payments', 'Engineer I Worked As, here', 'Software Engineer - Payments',
    'Software Engineer‮ - Payments', 'Engineer: I hold a PhD', 'Canada- Jr Software Engineer (SRE)', 'Where I Worked - Engineer',
  ])('%j gets the generic wording', (raw) => {
    expect(framingTitle(raw)).toBeNull();
    expect(letterFraming({ id: 1, companyName: 'Acme', title: raw, city: null, province: null, remote: 'unknown' }, defaultProfile(), 'x').opening).toContain('this position');
  });
  it('the cleaned title is used in the opening; the company keeps the strict rule', () => {
    const f = letterFraming({ id: 3, companyName: 'Acme, Inc.', title: 'Software Engineer, Payments (Remote)', city: 'Toronto', province: 'ON', remote: 'hybrid' }, defaultProfile(), 'x');
    expect(f.opening).toBe('I am writing to apply for the Software Engineer position in Toronto, ON.');
    expect(f.salutation).toBe('Dear Hiring Manager,');
  });
});
