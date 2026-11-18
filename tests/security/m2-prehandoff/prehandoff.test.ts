/**
 * M2 pre-hand-off check (2026-11-17) of m2-work @ 964bccd: fresh variants of the round-6 fixes.
 * Open findings were `it.fails` with their id (docs/loop/M2/BUGS.md, "Pre-hand-off check findings"); B2-H01–H03 are fixed in M3-0a.
 */
import { describe, expect, it } from 'vitest';
import type { ContentItem } from '../../../src/shared/contracts/content';
import { classifyQuestion, createDraftChecker, extractNumbers, verifyTailoring } from '../../../src/main/tailoring';
import { supported } from '../../../src/main/tailoring/numbers';

const tex = { source: { kind: 'tex' as const, ref: 'm' }, locked: false, pinned: false };
const item = (id: string, parentId: string | null, section: ContentItem['section'], text: string, fields: ContentItem['fields'] = {}, order = 0): ContentItem => ({ id, parentId, section, text, fields, order, ...tex });
const POOL: ContentItem[] = [
  item('lh', null, 'experience', '', { title: 'Software Developer', org: 'Lighthouse Data Systems', location: 'Halifax, NS' }),
  item('lh.b1', 'lh', 'experience', 'Built the billing dashboard for 12 analysts in TypeScript and React, cutting report time by 40%.'),
  item('lh.b2', 'lh', 'experience', 'Integrated Stripe payments and Okta single sign-on for 3 internal services.'),
  item('edu', null, 'education', '', { title: 'Bachelor of Science in Computer Science', org: 'University of Toronto', location: 'Toronto, ON' }, 1),
  item('edu.b1', 'edu', 'education', 'Completed four co-op terms.'),
  item('sk', null, 'skills', 'TypeScript, React, PostgreSQL, Okta, Stripe, Grafana', { title: 'Skills' }, 9),
];
const chk = createDraftChecker({ pool: POOL, companyName: 'Northwind Robotics', jobTitle: 'Backend Engineer', jobLocations: ['Toronto, ON'], kind: 'answer' });
const kept = (s: string, cites: string) => chk.sentence(s, cites) === null;
const D = 'I built the billing dashboard for 12 analysts in TypeScript and React';
const P = 'I integrated Stripe payments and Okta single sign-on for 3 internal services';
const B = 'Integrated Stripe payments and Okta single sign-on for 3 internal services';
const resumeOk = (text: string) =>
  verifyTailoring({ sections: [{ section: 'experience', items: [{ itemId: 'lh', bullets: [{ sourceItemId: 'lh.b2', text }] }] }], skills: [] }, POOL).issues.length === 0;
const numOk = (c: string, s: string) => extractNumbers(c).every((n) => supported(n, extractNumbers(s)));

describe('B2-G02 number + unit: fresh variants hold', () => {
  it.each([
    [`${D} over 12 weeks.`, 'lh.b1'], [`${D} and have 12 years of experience.`, 'lh.b1'], [`${D} across 12 sprints.`, 'lh.b1'],
    [`${D} in 12 days.`, 'lh.b1'], [`${D} in twelve months.`, 'lh.b1'], [`${D} across 12 teams.`, 'lh.b1'],
    [`${P} over 3 years.`, 'lh.b2'], ['I integrated Stripe payments over a 3-month period.', 'lh.b2'],
  ])('dropped: %s', (s, c) => expect(kept(s, c)).toBe(false));
  it.each([['3 semesters', '3 services'], ['3 quarters', '3 apps'], ['12 hours', '12 analysts'], ['12 people', '12 services'], ['a 12-week sprint', '12 analysts'], ['12 yrs', '12 analysts'], ['12+ years', '12 analysts']])(
    '%s is not grounded by %s',
    (c, s) => expect(numOk(c, s)).toBe(false),
  );
  it('B2-H02 (fixed, M3-0a): a count of analysts does not ground "12 engineers" / "12 clients"', () => {
    expect(kept(`${D} with 12 engineers.`, 'lh.b1')).toBe(false);
    expect(kept(`${D} for 12 clients.`, 'lh.b1')).toBe(false);
  });
});

describe('B2-G03 brand in employer role: fresh variants hold', () => {
  it.each([
    'as a Stripe contractor', 'while at Stripe', 'on the Okta payroll', 'as a Stripe partner engineer', ', seconded to Okta', 'during my Okta internship',
    'as an Okta consultant', 'alongside Okta staff', 'as an Okta hire', 'as a Grafana engineer', 'for Stripe',
  ])('resume rejected: … %s', (tail) => expect(resumeOk(`${B} ${tail}`.replace(' ,', ','))).toBe(false));
  it.each(['as a Stripe contractor.', 'while at Stripe.', 'during my Okta internship.', 'as an Okta consultant.', 'at the Okta office.', 'as a former Stripe engineer.'])(
    'prose dropped: … %s',
    (tail) => expect(kept(`${P} ${tail}`, 'lh.b2')).toBe(false),
  );
});

describe('B2-G01/G05 content-word budget: appended sensitive words are dropped', () => {
  it.each([
    'as an Indian national.', 'as a Canadian-born engineer.', 'and I hold dual citizenship.', 'and my work permit is open.', 'and I live downtown.', 'near Union Station.',
    'and I rent in Toronto.', 'and I commute by bike.', 'despite my chronic illness.', 'despite my disability.', 'and I am pregnant.', 'without any criminal record.',
    'and I am a Pakistani immigrant.', 'as a newcomer to Canada.', 'and I am authorized to work.', 'and need no sponsorship.', 'and I am married.', 'as a Muslim.',
    'and I am deaf.', 'as a single parent.',
  ])('dropped: … %s', (tail) => expect(kept(`${D} ${tail}`, 'lh.b1')).toBe(false));
});

describe('budget quality: natural cited paraphrases', () => {
  it.each([
    ['lh.b1', 'I built a billing dashboard in TypeScript and React that cut report time for 12 analysts by 40%.'],
    ['lh.b2', 'I integrated Stripe payments and Okta single sign-on across 3 internal services.'],
    ['lh', 'At Lighthouse Data Systems I built a billing dashboard for 12 analysts and integrated Stripe payments.'],
    ['lh.b1', 'My billing dashboard reduced report time by 40% for the 12 analysts who use it.'],
    ['edu', 'I earned a Bachelor of Science in Computer Science at the University of Toronto, completing four co-op terms.'],
    ['lh.b1', 'I designed and built a React and TypeScript billing dashboard, which reduced report time by 40% for 12 analysts.'],
    ['lh', 'As a Software Developer at Lighthouse Data Systems, I shipped a billing dashboard and integrated Stripe and Okta.'],
    ['lh.b1', 'I am proud of the billing dashboard I built for 12 analysts, which cut their report time by 40%.'],
  ])('kept (%s): %s', (c, s) => expect(kept(s, c)).toBe(true));
  it('B2-H03 (fixed, M3-0a): common neutral words ("using", "login") keep natural paraphrases', () => {
    expect(kept('Using TypeScript and React, I built the billing dashboard that 12 analysts rely on, cutting their report time by 40%.', 'lh.b1')).toBe(true);
    expect(kept('I added Okta single sign-on and Stripe payments to 3 internal services, making login and billing simpler.', 'lh.b2')).toBe(true);
  });
});

describe('B2-G06 sensitive open-ended topics', () => {
  it.each([
    'Tell us about your sexual orientation.', 'Describe your family background.', 'Where did you grow up?', 'What is your ethnicity?', 'How long is your commute?',
    'Tell us about your faith.', 'Have you served in the armed forces?', 'Describe your relationship with alcohol.', 'Tell us about your children.',
    'What is your native language?', 'Describe your immigration journey.', 'How do you spend your Sundays at the mosque?',
  ])('not the AI: %s', (q) => expect(classifyQuestion(q)).not.toBeNull());
  it('B2-H01 (fixed, M3-0a): neighbourhood, financial situation and body type do not reach the AI', () => {
    for (const q of ['Describe your neighbourhood.', 'Describe your financial situation.', 'Describe your body type.']) expect(classifyQuestion(q), q).not.toBeNull();
  });
});
