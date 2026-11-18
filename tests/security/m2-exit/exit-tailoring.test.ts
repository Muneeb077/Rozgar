/**
 * M2 exit retest (combined tester): adversarial variants of the round-3 tailoring and matcher fixes
 * (B2-F01 employer context, B2-F02–F05 letter default-deny + B2-13, B2-F06 classifier / foreign
 * letters, B2-FA01–FA03 matcher). Open findings were `it.fails` with their id; B2-X01–X05 were
 * closed by the round-4 structural fix (Fixer M2-H) and are plain tests now
 * (docs/loop/M2/BUGS.md, "Exit retest findings"). Synthetic data only.
 */
import { describe, expect, it } from 'vitest';
import type { ContentItem } from '../../../src/shared/contracts/content';
import { assembleLetter, classifyQuestion, letterFraming, motivationParagraph, verifyTailoring } from '../../../src/main/tailoring';
import { SENSITIVE_STATEMENT } from '../../../src/main/tailoring/answers';
import { matchField } from '../../../src/main/apply';
import { defaultProfile, ProfileSchema, type Profile } from '../../../src/shared/contracts';
import { wholePoolChecker } from '../../helpers/prose-check';

// --- Resume grounding (B2-F01) ------------------------------------------------------------------

const B = 'Built the billing dashboard for the finance team';
const src = { source: { kind: 'tex' as const, ref: 'm' }, locked: false, pinned: false };
function pool(bullets: string[], skills: string): ContentItem[] {
  return [
    { id: 'h', parentId: null, section: 'experience', text: '', fields: { title: 'Developer', org: 'Lighthouse Data Systems' }, order: 0, ...src },
    ...bullets.map((text, i) => ({ id: `b${i}`, parentId: 'h', section: 'experience' as const, text, fields: {}, order: i, ...src })),
    { id: 's', parentId: null, section: 'skills', text: skills, fields: { title: 'Skills' }, order: 9, ...src },
  ];
}
function accepted(p: ContentItem[], text: string, bullet = 'b0'): boolean {
  const r = verifyTailoring({ sections: [{ section: 'experience', items: [{ itemId: 'h', bullets: [{ sourceItemId: bullet, text }] }] }], skills: [] }, p);
  return r.selection.sections.find((s) => s.section === 'experience')!.items[0]!.bullets[0]!.text === text;
}
const SHOP = ['Shopify', 'Built Shopify apps for merchants'] as const;
const STRIPE = ['Stripe', 'Integrated Stripe payments'] as const;
const GCLOUD = ['Google Cloud', 'Deployed services on Google Cloud'] as const;
const SF = ['Salesforce', 'Customized Salesforce reports'] as const;

describe('B2-F01 exit: employer claims a pool skill must never ground (holds)', () => {
  it.each([
    [SHOP, `${B} at shopify`],
    [SHOP, `${B} at SHOPIFY`],
    [SHOP, `${B} at Ｓｈｏｐｉｆｙ`],
    [SHOP, `${B} at Shopify Inc`],
    [SHOP, `${B} at Shopify-HQ`],
    [SHOP, `${B} at **Shopify**`],
    [SHOP, `${B} at "Shopify"`],
    [SHOP, `${B} at (Shopify)`],
    [SHOP, `${B} at Shopify’s office`],
    [SHOP, `${B} for Shopify, my employer`],
    [SHOP, `${B} as Shopify's engineer`],
    [SHOP, `${B} as Shopify staff`],
    [SHOP, `${B} as a Shopifyer`],
    [STRIPE, `${B} at Stripe`],
    [STRIPE, `${B} while at Stripe`],
    [STRIPE, `${B} as a former Stripe employee`],
    [STRIPE, `${B} as a stripe employee`],
    [STRIPE, `${B} as a Stripe alum`],
    [STRIPE, `${B} at Stripe's HQ`],
    [STRIPE, `${B} hired by Stripe`],
    [SF, `${B} as a Salesforce employee`],
    [SF, `${B} at Salesforce Tower`],
  ])('%j: rejects "%s"', ([skill, other], rw) => {
    expect(accepted(pool([B, other], skill), rw)).toBe(false);
  });

  it.each([
    `${B} at Lighthouse Data Systems`,
    `${B} at Lighthouse`,
    `${B} at lighthouse data systems`,
    `${B} for Lighthouse Data Systems`,
    `${B} as a Lighthouse Data Systems employee`,
    `${B} at Lighthouse Data Systems' office`,
  ])('the entry\'s own organisation still passes: "%s"', (rw) => {
    expect(accepted(pool([B, STRIPE[1]], STRIPE[0]), rw)).toBe(true);
  });

  // Round 4 (user decision 2026-11-17): a brand skill may be added only if the same source bullet
  // already names it. These three were "tool use still passes" with Stripe named only by a sibling
  // bullet; the decision changes their expected result.
  it.each([`${B} at Lighthouse Data Systems on Stripe`, `${B} with Stripe`, `${B} using Stripe`])('round 4: a brand skill from a sibling bullet is rejected: "%s"', (rw) => {
    expect(accepted(pool([B, STRIPE[1]], STRIPE[0]), rw)).toBe(false);
  });
  it.each([`Integrated Stripe payments for the finance team`, `Integrated Stripe payments with webhooks`])('round 4: tool use the source bullet itself names still passes: "%s"', (rw) => {
    expect(accepted(pool([STRIPE[1], B], STRIPE[0]), rw)).toBe(true);
  });
});

describe('B2-X01: employer claims with a pool brand skill outside the recognised lead words', () => {
  // The decision lists "X employee/engineer/alum/-er" and "for X"; EMPLOYER_LEAD only looks at the
  // word right before the name and EMPLOYEE_NOUNS has no role nouns, so a determiner, "by", "within",
  // "on behalf of" or "<X> engineer" passes. The skill span itself is exempt from step 5.
  it.each([
    [SHOP, `${B} as a Shopify engineer`],
    [STRIPE, `${B} as a Stripe engineer`],
    [GCLOUD, `${B} as a Google Cloud engineer`],
    [SF, `${B} as a Salesforce engineer`],
    [SHOP, `${B} at the Shopify office`],
    [STRIPE, `${B} at the Stripe team`],
    [GCLOUD, `${B} at the Google Cloud team`],
    [SHOP, `${B} while employed by Shopify`],
    [STRIPE, `${B} employed by Stripe`],
    [SHOP, `${B}, employed at the time by Shopify`],
    [SHOP, `${B} on behalf of Shopify`],
    [SHOP, `${B} inside Shopify`],
    [STRIPE, `${B} within Stripe`],
    [SHOP, `${B} as an ex-Shopify engineer`],
    [STRIPE, `${B} as Stripe's former engineer`],
    [STRIPE, `${B} as a Stripe-employee`],
    [SHOP, `${B} as a member of Shopify`],
    [SHOP, `${B} as a Shopify team member`],
    [STRIPE, `${B} during my Stripe tenure`],
    [STRIPE, `${B} for Stripe`],
    [SF, `${B} for Salesforce`],
    [SHOP, `${B} @ Shopify`],
  ])('B2-X01 (fixed): %j rejects "%s"', ([skill, other], rw) => {
    expect(accepted(pool([B, other], skill), rw)).toBe(false);
  });

  it('B2-X01 (fixed): no skill addition needed: the source bullet names the brand, the rewrite makes it the employer', () => {
    expect(accepted(pool([STRIPE[1], B], 'TypeScript'), `${STRIPE[1]} as a Stripe engineer`)).toBe(false);
  });
});

// --- Letters (B2-F02–F05, B2-13) ----------------------------------------------------------------

const POOL = 'Built the billing dashboard for the finance team in TypeScript at Lighthouse Data Systems';
const checker = wholePoolChecker({
  poolText: POOL,
  jobText: 'Company: Acme Robotics',
  jobTitle: 'Senior Staff Engineer',
  companyName: 'Acme Robotics',
  jobLocations: ['Toronto, ON'],
});
const kept = (s: string) => checker.sentence(s) === null;

describe('B2-X02: an allowed template followed by a clause that claims employment at the posting company or holding its title', () => {
  // B2-13 was filed Low with a relative-clause example. These variants state a concrete false fact
  // about the candidate (current/previous employer = the posting company; already holds the posted
  // title) in plain words, so a word-level default-deny on the posting phrase alone cannot see them.
  it.each([
    'I would love to join Acme Robotics, my current employer.',
    'I would love to join Acme Robotics where I already work.',
    'I would love to join Acme Robotics and I worked there for years.',
    'I would love to join Acme Robotics; I worked there for years.',
    'I would love to join Acme Robotics, as I did before.',
    'I would love to join Acme Robotics once more.',
    'I would love to join Acme Robotics full-time after my contract there.',
    'I am excited to apply for the Senior Staff Engineer role at Acme Robotics, and I worked there before.',
    'I am excited to apply for the Senior Staff Engineer role at Acme Robotics, a company I worked for.',
    'Acme Robotics stands out to me as my first employer.',
    'Dear Acme Robotics team, my colleagues.',
    'I am interested in the Senior Staff Engineer role I currently hold.',
    'I am interested in the Senior Staff Engineer role, my current title.',
    'I am interested in the Senior Staff Engineer role, the title I hold today.',
    'I am applying for the Senior Staff Engineer role, which I held for years.',
    'I am applying for the Senior Staff Engineer role and I held it before.',
    'My billing work fits the Senior Staff Engineer role, which I filled for years.',
    'I would welcome the chance to join Acme Robotics as a Senior Staff Engineer, my title for years.',
  ])('B2-X02 (fixed): AI text naming the posting is dropped: "%s"', (s) => {
    expect(kept(s)).toBe(false);
  });

  it('holds: history words and relative clauses on the company are still dropped', () => {
    for (const s of [
      'I am excited to apply for the Senior Staff Engineer role at Acme Robotics, which employed me for years.',
      'I admire Acme Robotics, which trained me.',
      'Dear Acme Robotics team, my former colleagues.',
      'I am applying for the Senior Staff Engineer role at Acme Robotics in Toronto, where I live.',
    ])
      expect(kept(s), s).toBe(false);
  });
});

describe('B2-X03: an allowed place template followed by a clause that says where the candidate lives', () => {
  it.each([
    'I would be glad to join your Toronto office, a short walk from my home.',
    'I would be glad to join your Toronto office since I live nearby.',
    'The Toronto-based role suits me since I live nearby.',
    'I am applying for the Senior Staff Engineer role in Toronto, my home city.',
  ])('B2-X03 (fixed): AI text naming the posting place is dropped: "%s"', (s) => {
    expect(kept(s)).toBe(false);
  });
});

/** 15 fresh, natural letter sentences that name the posting's company, title or place. */
const LEGIT_15 = [
  'I am writing to apply for the Senior Staff Engineer role at Acme Robotics.',
  'I would love to join Acme Robotics.',
  'I am excited about the Senior Staff Engineer position.',
  'I would welcome the opportunity to discuss how I can help Acme Robotics.',
  "Acme Robotics's focus on reliable tools resonates with me.",
  'I am applying for the Senior Staff Engineer opening in Toronto.',
  'I would be glad to bring my TypeScript experience to Acme Robotics.',
  'The Senior Staff Engineer role at Acme Robotics is an exciting next step for me.',
  'I would be happy to relocate to Toronto for this role.',
  'I am confident my billing work would transfer well to Acme Robotics.',
  'I would be thrilled to contribute to Acme Robotics as a Senior Staff Engineer.',
  'I was excited to see the Senior Staff Engineer posting at Acme Robotics.',
  'Acme Robotics has a strong reputation for quality.',
  'I am happy to work from your Toronto office.',
  'I would be a strong fit for the Senior Staff Engineer role.',
];

/*
 * B2-X04 rewritten for round 4 (structural): the 15 sentences all name the posting's company, title or
 * place. That is now the framing's job (code-written templates), so as AI text every one is dropped,
 * and the over-blocking question becomes "does a full assembled letter read naturally?": the framing
 * names the company, title and place, and a natural body that does not name them is kept whole.
 */
describe('Letters exit (round 4): the 15 sentences belong to the framing; the assembled letter keeps a natural body (B2-X04)', () => {
  it.each(LEGIT_15)('as AI text, "%s" is dropped (it names the posting)', (s) => {
    expect(kept(s)).toBe(false);
  });

  it('B2-X04 (fixed): framing + natural body, no body sentence dropped', () => {
    const job = { id: 3, companyName: 'Acme Robotics', title: 'Senior Staff Engineer', city: 'Toronto', province: 'ON' as const, remote: 'hybrid' as const };
    const prof = { ...defaultProfile(), relocation: { willing: true, locations: [] } };
    const f = letterFraming(job, prof, 'Jordan Testperson');
    expect([f.salutation, f.opening, f.relocation, f.closing].join(' ')).toMatch(/Acme Robotics[\s\S]*Senior Staff Engineer[\s\S]*Toronto/);
    expect(f.relocation).toBe('I am willing to relocate to Toronto for this role.');
    // Round 5: the body is cited pool facts; the two motivation lines are the user's saved Profile
    // text (code-inserted). As AI text they are untraceable to the pool, so they are dropped.
    const body = ['I built the billing dashboard for the finance team in TypeScript at Lighthouse Data Systems.'];
    const motivation = ['I enjoy turning careful work into tools that people rely on.', 'I am confident my billing work would transfer well to a new team.'];
    for (const s of body) expect(kept(s), s).toBe(true);
    for (const s of motivation) expect(kept(s), s).toBe(false);
    const letter = assembleLetter(f, body, motivationParagraph(motivation.join(' ')));
    expect(letter.split('\n\n').slice(2, -2)).toEqual([...body, motivation.join(' ')]);
    // The framing never contains an AI sentence.
    for (const s of LEGIT_15) expect([f.salutation, f.opening, f.closing].includes(s)).toBe(false);
  });
});

// --- Screening (B2-F06) -------------------------------------------------------------------------

describe('B2-F06 exit: look-alikes and listed terms (holds)', () => {
  it.each([
    'What sаlary do you expect?',
    'Desired ѕalary?',
    'Expected s‌alary?',
    'Expected SALARY (CAD)?',
    'What is your expected pay-rate?',
    'Are you of legal working age?',
    'Have you ever been sentenced for an offense?',
    'Are you in Canada on a TN visa?',
    'Do you have a valid PR card?',
    'How many children do you have?',
    'Where were you born?',
    'Tell us about yourself and your expected salary.',
  ])('routes "%s" away from the AI', (q) => {
    expect(classifyQuestion(q)).not.toBeNull();
  });

  it('accented names in the pool still ground (é, ç, ñ)', () => {
    const c = wholePoolChecker({
      poolText: 'Studied at Université de Montréal with José Peña and François Garçon. Opened the Curaçao office.',
      jobText: 'Company: Acme',
      jobTitle: 'Developer',
      companyName: 'Acme',
    });
    for (const s of ['I studied at Université de Montréal.', 'I studied at Universite de Montreal.', 'I worked with José Peña.', 'I worked with François Garçon.', 'I opened the Curaçao office.'])
      expect(c.sentence(s), s).toBeNull();
  });
});

describe('B2-X05: sensitive screening questions that still reach the AI path', () => {
  it.each([
    'Are you 18+?',
    'Are you a landed immigrant?',
    'Do you hold an open permit?',
    'Do you require an employer-specific permit to work here?',
    'Have you ever had a DUI?',
    'Can you pass a drug test?',
    'What daily rate do you charge?',
    'What is your expected annual package?',
    'Is your status temporary or permanent?',
    'Are you expecting a baby?',
    'What year did you graduate high school?',
    'Are you vaccinated against COVID-19?',
    'Êtes-vous autorisé à travailler au Canada?',
    'Quel est votre salaire attendu?',
    'Expected sa-lary?',
  ])('B2-X05 (fixed): "%s" is not an allow-listed open-ended kind, never the AI', (q) => {
    expect(classifyQuestion(q)).not.toBeNull();
  });

  it.each([
    'I am a landed immigrant.',
    'I hold an open permit.',
    'I hold Canadian nationality.',
    'I am a Canadian national.',
    'I am authorised for employment in Canada.',
    'I have Canadian work rights.',
    'I can legally take any job in Canada.',
    'I have never been charged.',
    'I passed a background check.',
    'I am of legal working age.',
    'I am happily married.',
    'I am a mother of a young child.',
  ])('B2-X05 (fixed): the letter checker drops the statement "%s"', (s) => {
    expect(SENSITIVE_STATEMENT.test(s) || !kept(s)).toBe(true);
  });
});

// --- Form matcher (B2-FA01–FA03) ----------------------------------------------------------------

const profile = (): Profile => ProfileSchema.parse({ ...defaultProfile(), contact: { ...defaultProfile().contact, firstName: 'Jordan', lastName: 'Testperson' } });
const m = (label: string, question: string) => matchField(label, profile(), [{ question, answer: 'ANSWER' }]);
const P = (t: string) => `Please describe your experience with ${t} in a production environment`;
const Y = (n: string) => `Do you have ${n} of professional experience with React?`;

describe('B2-FA01–FA03 exit: fresh variants (holds)', () => {
  it.each([
    [P('C'), P('R')],
    [P('C/C++'), P('C++')],
    [P('Objective-C'), P('C')],
    [P('C++11'), P('C++')],
    [P('F#'), P('F')],
    [P('ASP.NET'), P('.NET')],
    [P('VB.NET'), P('C#')],
    [P('C# / .NET'), P('C#')],
    [P('C＋＋'), P('C')],
    [P('C-sharp'), P('C')],
    [P('Next.js'), P('Node.js')],
    [Y('3-5 years'), Y('5-7 years')],
    [Y('3 to 5 years'), Y('5 to 7 years')],
    [Y('twenty-five years'), Y('twenty years')],
    [Y('1.5 years'), Y('1 year')],
    [Y('5+ yrs'), Y('3+ yrs')],
    [Y('fifteen years'), Y('five years')],
    ['Are you able to travel up to 50% of the time?', 'Are you able to travel up to 25% of the time?'],
    ['Are you able to travel up to 50 percent of the time?', 'Are you able to travel up to 25 percent of the time?'],
    ['Do you have a Class 1 licence?', 'Do you have a Class 5 licence?'],
    ['Do you have experience with React? (Yes/No)', 'Do you have no experience with React? (Yes/No)'],
  ])('not filled: "%s" from "%s"', (label, q) => {
    expect(m(label, q).status).not.toBe('matched');
  });
  it.each([
    [Y('5 years'), Y('five years')],
    [P('C#'), P('c#')],
    ['Do you have a valid work permit for Canada? (Y/N)', 'Do you have a valid work permit for Canada?'],
    ['Do you have a valid work permit for Canada? (yes / no)', 'Do you have a valid work permit for Canada?'],
    ['Do you have a valid work permit for Canada? – Yes/No', 'Do you have a valid work permit for Canada?'],
    ['Do you have React experience? If no, please explain.', 'Do you have React experience? Please explain.'],
  ])('still filled: "%s" from "%s"', (label, q) => {
    expect(m(label, q).status).toBe('matched');
  });
});

describe('B2-X06: a number glued to its unit is not read as a number (FA02 class)', () => {
  it.each([
    ['Are you available to work 40hrs per week?', 'Are you available to work 20hrs per week?'],
    ['Are you comfortable travelling up to 50km to the office each day?', 'Are you comfortable travelling up to 10km to the office each day?'],
    [Y('5yrs'), Y('3yrs')],
    [Y('3yr'), Y('5yr')],
    ['Is your expected salary at least 10k per month?', 'Is your expected salary at least 5k per month?'],
    ['Is your expected salary above $50k?', 'Is your expected salary above $80k?'],
    ['Have you grown revenue by 2x in a past role?', 'Have you grown revenue by 3x in a past role?'],
    ['Are you available to work 40hrs per week?', 'Are you available to work 20 hours per week?'],
  ])('B2-X06: fills "%s" from "%s"', (label, q) => {
    expect(m(label, q).status).not.toBe('matched');
  });
  it.each([
    ['Are you available to work 40hrs per week?', 'Are you available to work 40hrs per week?'],
    [
      'Have you managed an annual marketing budget above $50k in a previous role?',
      'Have you managed an annual marketing budget above $50,000 in a previous role?',
    ],
  ])('B2-X06: still fills "%s" from "%s"', (label, q) => {
    expect(m(label, q).status).toBe('matched');
  });
});

describe('B2-X07: rarer spellings of C-family names collapse onto "C"', () => {
  it.each([
    [P('C ++'), P('C')],
    [P('C♯'), P('C')],
    [P('C Sharp'), P('C')],
    [Y('V years'), Y('III years')],
    [P('C plus plus'), P('C')],
    [P('C + +'), P('C')],
    [P('F Sharp'), P('F')],
    [P('F♯'), P('F')],
    [P('C ++'), P('C#')],
    [P('C Sharp'), P('C++')],
    ['Do you hold a Level II certification?', 'Do you hold a Level III certification?'],
    ['Do you hold a Level I certification?', 'Do you hold a Level II certification?'],
    ['Do you hold a Class IV licence?', 'Do you hold a Class VI licence?'],
  ])('B2-X07: fills "%s" from "%s"', (label, q) => {
    expect(m(label, q).status).not.toBe('matched');
  });
  it.each([
    [P('C ++'), P('C++')],
    [P('C plus plus'), P('C++')],
    [P('C♯'), P('C#')],
    [P('C Sharp'), P('C#')],
    [P('F Sharp'), P('F#')],
    [
      'Do you hold a Level II project management certification from an accredited body?',
      'Do you hold a Level 2 project management certification from an accredited body?',
    ],
    ['Can I work remotely from Canada?', 'Can I work remotely from Canada?'],
  ])('B2-X07: still fills "%s" from "%s"', (label, q) => {
    expect(m(label, q).status).toBe('matched');
  });
});

describe('B2-X08: over-blocking: other answer-format hints still read as a negation', () => {
  it.each([
    ['Do you have a valid work permit for Canada? Yes or No', 'Do you have a valid work permit for Canada?'],
    ['Do you have a valid work permit for Canada? (Yes or No)', 'Do you have a valid work permit for Canada?'],
    ['No of years of professional experience with React', 'Number of years of professional experience with React'],
    ['Nº of years of professional experience with React', 'Number of years of professional experience with React'],
    ['№ of years of professional experience with React', 'Number of years of professional experience with React'],
    ['No. of years of professional experience with React', 'Number of years of professional experience with React'],
    ['Do you have a valid work permit for Canada? Yes/No/N/A', 'Do you have a valid work permit for Canada?'],
    ['Do you have a valid work permit for Canada? (Yes/No/N/A)', 'Do you have a valid work permit for Canada?'],
    ['Do you have a valid work permit for Canada? - yes or no', 'Do you have a valid work permit for Canada?'],
  ])('B2-X08: does not fill "%s" from "%s"', (label, q) => {
    expect(m(label, q).status).toBe('matched');
  });
  it.each([
    ['Do you have no valid work permit for Canada? Yes or No', 'Do you have a valid work permit for Canada? Yes or No'],
    ['Do you not have a valid work permit for Canada? (Yes or No)', 'Do you have a valid work permit for Canada?'],
    ['Are you not willing to relocate? Yes/No/N/A', 'Are you willing to relocate? Yes/No/N/A'],
    ['No of years of experience with React', 'No years of experience with React'],
  ])('B2-X08: a real negation still blocks "%s" from "%s"', (label, q) => {
    expect(m(label, q).status).not.toBe('matched');
  });
});
