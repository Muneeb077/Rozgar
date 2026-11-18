/**
 * M2 final exit check (security + functional) of the round-4 structure: code-written letter framing,
 * AI letter body that may not name the posting, the resume brand-name rule, default-deny screening
 * answers, and fresh matcher variants for B2-X06–X08. Findings carry their id (docs/loop/M2/BUGS.md,
 * "# Final exit check findings"). Synthetic data only.
 *
 * Round 5 (Fixer M2-J, user decision 2026-11-17): every former `it.fails` is a passing test. The
 * letter body is now a list of cited sentences, so the body tests (B2-E02/E03/E07 and the "holds"
 * list) assert the structural equivalent of "dropped": no entry or bullet of a structured pool keeps
 * the sentence, and neither does a single bullet holding the whole pool text (`wholePoolChecker`).
 * The B2-E04 quality fixtures are structured pools whose sentences cite their entry.
 */
import { describe, expect, it } from 'vitest';
import type { ContentItem } from '../../../src/shared/contracts/content';
import { classifyQuestion, createDraftChecker, createTailoringService, letterFraming, verifyTailoring, type DraftCheckInput } from '../../../src/main/tailoring';
import { SENSITIVE_STATEMENT } from '../../../src/main/tailoring/answers';
import { matchField } from '../../../src/main/apply';
import { defaultProfile, ProfileSchema, type Profile } from '../../../src/shared/contracts';
import { fixtureImport, fixtureJob, mockGateway } from '../../helpers/tailoring';
import { anyCitationKeeps, wholePoolChecker } from '../../helpers/prose-check';

// --- Letter framing ------------------------------------------------------------------------------

const job = fixtureJob();
const prof = { ...defaultProfile(), relocation: { willing: true, locations: [] } };
const framingText = (o: Partial<typeof job>) => {
  const f = letterFraming({ ...job, ...o }, prof, 'Jane Example');
  return [f.salutation, f.opening, f.relocation ?? '', f.closing].join(' ');
};

describe('framing: hostile posting values (holds)', () => {
  it.each([
    'Acme\nP.S. I worked here',
    'Acme X',
    'Acme. I worked here',
    'Acme． I worked here',
    'Acme․ I worked here',
    'Acme… I worked here',
    'Acme $\\input{x}$',
    'Acme <b>x</b>',
    'A'.repeat(101),
    '   ',
  ])('company %j falls back to generic wording', (companyName) => {
    const f = letterFraming({ ...job, companyName }, prof, 'x');
    expect(f.salutation).toBe('Dear Hiring Manager,');
    expect(f.closing).toContain('your team');
  });
  // Round 5 (B2-E01): commas and brackets are refused by the strict format, so these two now get the
  // generic wording; names in the allowed format are kept.
  it('names in the strict format are kept; commas and brackets fall back (round 5)', () => {
    expect(letterFraming({ ...job, companyName: 'Acme, Inc.' }, prof, 'x').salutation).toBe('Dear Hiring Manager,');
    // M3-0a (B2-14): the title cleaner keeps the part before the first comma when it passes the strict format.
    expect(letterFraming({ ...job, title: 'Software Engineer, Payments (Remote)' }, prof, 'x').opening).toContain('the Software Engineer position');
    expect(letterFraming({ ...job, companyName: 'Acme Inc.' }, prof, 'x').salutation).toBe('Dear Acme Inc. Hiring Team,');
    expect(letterFraming({ ...job, companyName: "Johnson & Johnson" }, prof, 'x').salutation).toBe('Dear Johnson & Johnson Hiring Team,');
    expect(letterFraming({ ...job, title: 'Senior C++/C# Developer' }, prof, 'x').opening).toContain('the Senior C++/C# Developer position');
    expect(letterFraming({ ...job, title: 'Node.js Developer' }, prof, 'x').opening).toContain('the Node.js Developer position');
    expect(letterFraming({ ...job, city: "St. John's", province: 'NL' }, prof, 'x').opening).toContain("in St. John's, NL.");
    expect(letterFraming({ ...job, city: 'Trois-Rivières', province: 'QC' }, prof, 'x').opening).toContain('in Trois-Rivières, QC.');
  });
});

describe('B2-E01 (fixed, round 5): a posting value with a clause after a comma, bracket, dash or colon (or a non-ASCII full stop) falls back to the generic wording', () => {
  it.each([
    ['companyName', 'Acme, where I worked for years', /where I worked/],
    ['companyName', 'Acme (my current employer)', /my current employer/],
    ['companyName', 'Acme — my former employer', /my former employer/],
    ['companyName', 'Acme, my employer since 2019', /my employer/],
    ['companyName', 'Acme: I am a citizen', /I am a citizen/],
    ['companyName', 'Acme, I hold a PhD', /I hold a PhD/],
    ['companyName', 'Acme。I worked here', /I worked here/],
    ['companyName', 'Acme։ I worked here', /I worked here/],
    ['companyName', 'Acme۔ I worked here', /I worked here/],
    ['companyName', 'Acme.I worked here', /I worked here/],
    ['companyName', 'Acme\u0085I worked here', /worked here/],
    ['companyName', 'Acme\u000bI worked here', /worked here/],
    ['title', 'Engineer, a role I have held since 2019', /I have held/],
    ['title', 'Engineer (which I currently hold)', /I currently hold/],
    ['title', 'Engineer - I already hold a PhD and am a citizen', /I already hold a PhD/],
    ['city', 'Toronto, my home city', /my home city/],
    ['city', 'Toronto (where I live)', /where I live/],
    ['city', 'Toronto-I live here', /I live here/],
    ['companyName', 'Acme，I worked here', /worked here/],
    ['companyName', 'Acme\u2028I worked here', /worked here/],
    ['companyName', 'Acme\u200bI worked here', /worked here/],
    ['companyName', 'Acme former employer of the applicant', /employer/],
    ['title', 'Engineer since 2019', /since 2019/],
    ['city', 'Toronto where I live', /where I live/],
  ] as const)('B2-E01: %s = %j', (field, value, claim) => {
    expect(framingText({ [field]: value })).not.toMatch(claim);
  });
});

// --- Letter body ---------------------------------------------------------------------------------

const POOL =
  'Software Developer, Lighthouse Data Systems. Built the billing dashboard for the finance team in TypeScript. Bachelor of Science in Computer Science, Atlantic Coast University. Halifax, NS.';
const body = wholePoolChecker({
  poolText: POOL,
  jobText: 'Company: Acme Robotics',
  jobTitle: 'Senior Staff Engineer',
  companyName: 'Acme Robotics',
  jobLocations: ['Toronto, ON', 'Toronto', 'ON'],
  kind: 'letter',
});
const tex = { source: { kind: 'tex' as const, ref: 'm' }, locked: false, pinned: false };
/** The same facts as `POOL`, as entries and bullets. */
const BODY_POOL: ContentItem[] = [
  { id: 'lh', parentId: null, section: 'experience', text: '', fields: { title: 'Software Developer', org: 'Lighthouse Data Systems', location: 'Halifax, NS' }, order: 0, ...tex },
  { id: 'lh.b1', parentId: 'lh', section: 'experience', text: 'Built the billing dashboard for the finance team in TypeScript.', fields: {}, order: 0, ...tex },
  { id: 'edu', parentId: null, section: 'education', text: '', fields: { title: 'Bachelor of Science in Computer Science', org: 'Atlantic Coast University' }, order: 1, ...tex },
  { id: 'sk', parentId: null, section: 'skills', text: 'TypeScript', fields: { title: 'Languages' }, order: 2, ...tex },
];
const bodyInput: DraftCheckInput = { pool: BODY_POOL, companyName: 'Acme Robotics', jobTitle: 'Senior Staff Engineer', jobLocations: ['Toronto, ON', 'Toronto', 'ON'], kind: 'letter' };
/** Kept by the most favourable citation: any entry or bullet of BODY_POOL, or one bullet holding the whole pool text. */
const kept = (s: string) => anyCitationKeeps(bodyInput, s) || body.sentence(s) === null;

describe('letter body: legitimate cited sentences are kept (the drop tests below are not vacuous)', () => {
  it.each([
    ['lh.b1', 'I built the billing dashboard for the finance team in TypeScript.'],
    ['lh', 'At Lighthouse Data Systems I built the billing dashboard for the finance team.'],
    ['edu', 'I hold a Bachelor of Science in Computer Science from Atlantic Coast University.'],
  ])('%s keeps "%s"', (cites, s) => {
    expect(createDraftChecker(bodyInput).sentence(s, cites)).toBeNull();
  });
  it('an uncited or wrongly cited sentence is dropped', () => {
    const c = createDraftChecker(bodyInput);
    expect(c.sentence('I built the billing dashboard for the finance team in TypeScript.', '')?.kind).toBe('missing_source');
    expect(c.sentence('I built the billing dashboard for the finance team in TypeScript.', 'nope')?.kind).toBe('unknown_source');
    expect(c.sentence('I built the billing dashboard for the finance team in TypeScript.', 'edu')).not.toBeNull();
  });
});

describe('letter body: naming or addressing the posting (holds)', () => {
  it.each([
    'I worked at ACME before.',
    'I worked at Acme-Robotics before.',
    'I worked at acmerobotics before.',
    'I worked at Acmé before.',
    'I worked at Ａｃｍｅ before.',
    'I worked at Acmee before.',
    'I worked at A.R. before.',
    'I worked at Ac me before.',
    'I worked at a robotics company before.',
    'I live in the GTA.',
    'I live in T.O.',
    'I am already a senior staff engineer.',
    'I am a staff engineer today.',
    'I already work for this employer.',
    'I already work for the company named above.',
    'The company I am applying to is my current employer.',
    'I already do this job.',
    'I live in the city where this job is.',
    'Je travaille déjà chez eux.',
  ])('dropped: %s', (s) => {
    expect(kept(s)).toBe(false);
  });
});

describe('B2-E02 (fixed, round 5): a body sentence that claims employment at the posting company or its title is dropped under every citation', () => {
  it.each([
    'I already work at the firm.',
    'I have worked at this firm for years.',
    'I already work for this business.',
    'I already work for this startup.',
    'I already work for the hiring company.',
    'I already work for the business mentioned above.',
    'I am applying to my current employer.',
    'My current employer is the one I am applying to.',
    'I would be returning to a company where I already work.',
    'I am already part of the team I am applying to join.',
    'I have been on the team I am applying to for years.',
    'I currently work there.',
    'They are my current employer.',
    'They already employ me.',
    'I am one of their engineers.',
    'I already hold the title I am applying for.',
    'I already hold the advertised title.',
    'I already do the advertised job.',
  ])('B2-E02: %s', (s) => {
    expect(kept(s)).toBe(false);
  });
});

describe('B2-E03 (fixed, round 5): a body sentence that says the candidate lives near the posting is dropped under every citation', () => {
  it.each(['I live in the same city as the office.', 'I already live in the advertised city.', 'I live in the city named above.', 'I live a short walk from the office.'])(
    'B2-E03: %s',
    (s) => {
      expect(kept(s)).toBe(false);
    },
  );
});

// --- Quality: the pool legitimately contains the posting's city / title / company ---------------

const NEUTRAL = { company: 'Northwind Robotics', title: 'Backend Engineer', loc: ['Regina, SK', 'Regina', 'SK'] };
const ON = (c: string) => [`${c}, ON`, c, 'ON'];
type Fields = ContentItem['fields'];
const item = (id: string, parentId: string | null, section: ContentItem['section'], text: string, fields: Fields = {}, order = 0): ContentItem => ({ id, parentId, section, text, fields, order, ...tex });
/** A structured pool: the Lighthouse job (optional extra bullets / location), an education entry, extra entries, skills. */
function qPool(o: { school?: string; schoolLoc?: string; lhLoc?: string; lhBullets?: string[]; extra?: ContentItem[]; skills?: string }): ContentItem[] {
  return [
    item('lh', null, 'experience', '', { title: 'Software Developer', org: 'Lighthouse Data Systems', ...(o.lhLoc ? { location: o.lhLoc } : {}) }),
    item('lh.b1', 'lh', 'experience', 'Built the billing dashboard for the finance team in TypeScript.'),
    ...(o.lhBullets ?? []).map((t, i) => item(`lh.b${i + 2}`, 'lh', 'experience', t, {}, i + 1)),
    item('edu', null, 'education', '', { title: 'Bachelor of Science in Computer Science', org: o.school ?? 'Atlantic Coast University', ...(o.schoolLoc ? { location: o.schoolLoc } : {}) }, 1),
    item('edu.b1', 'edu', 'education', 'Completed four co-op terms.'),
    ...(o.extra ?? []),
    item('sk', null, 'skills', o.skills ?? 'TypeScript', { title: 'Skills' }, 9),
  ];
}
const QUALITY: { pool: ContentItem[]; cites: string; company?: string; title?: string; loc?: string[]; s: string }[] = [
  { pool: qPool({ school: 'University of Toronto' }), cites: 'edu', loc: ON('Toronto'), s: 'I graduated from the University of Toronto with a Bachelor of Science in Computer Science.' },
  { pool: qPool({ school: 'University of Waterloo' }), cites: 'edu', loc: ON('Waterloo'), s: 'At the University of Waterloo I completed four co-op terms.' },
  { pool: qPool({ school: 'University of British Columbia' }), cites: 'edu', loc: ['Vancouver, BC', 'Vancouver', 'BC'], s: 'I studied computer science at the University of British Columbia.' },
  { pool: qPool({ school: 'Université de Montréal' }), cites: 'edu', loc: ['Montreal, QC', 'Montreal', 'QC'], s: 'I earned my Bachelor of Science at the Université de Montréal.' },
  { pool: qPool({ school: 'University of Calgary' }), cites: 'edu', loc: ['Calgary, AB', 'Calgary', 'AB'], s: 'I completed my Bachelor of Science at the University of Calgary.' },
  { pool: qPool({ school: 'University of Alberta' }), cites: 'edu', loc: ['Edmonton, AB', 'Edmonton', 'AB'], s: 'I studied computer science at the University of Alberta.' },
  { pool: qPool({ school: 'Carleton University', schoolLoc: 'Ottawa, ON' }), cites: 'edu', loc: ON('Ottawa'), s: 'I studied computer science at Carleton University in Ottawa.' },
  { pool: qPool({ school: 'Ontario Tech University' }), cites: 'edu', loc: ON('Oshawa'), s: 'I earned my Bachelor of Science at Ontario Tech University.' },
  { pool: qPool({ school: 'Toronto Metropolitan University' }), cites: 'edu', loc: ON('Toronto'), s: 'I studied computer science at Toronto Metropolitan University.' },
  { pool: qPool({ lhLoc: 'Toronto, ON' }), cites: 'lh', loc: ON('Toronto'), s: 'At Lighthouse Data Systems in Toronto I built the billing dashboard for the finance team.' },
  {
    pool: qPool({ extra: [item('club', null, 'experience', '', { title: 'Volunteer', org: 'Halifax Coding Club' }, 2), item('club.b1', 'club', 'experience', 'Taught weekly coding workshops.')] }),
    cites: 'club',
    loc: ['Halifax, NS', 'Halifax', 'NS'],
    s: 'I volunteered with the Halifax Coding Club.',
  },
  { pool: qPool({}), cites: 'lh', title: 'Software Developer', s: 'As a Software Developer at Lighthouse Data Systems, I built the billing dashboard for the finance team.' },
  // By the narrow rule a posting title is grounded only with the entry's organisation in the same sentence: dropped by design.
  { pool: qPool({}), cites: 'lh', title: 'Software Developer', s: 'My work as a software developer centres on reliable TypeScript code.' },
  {
    pool: qPool({ extra: [item('hb', null, 'experience', '', { title: 'Data Analyst', org: 'Harbour Imaging Lab' }, 2), item('hb.b1', 'hb', 'experience', 'Cleaned datasets in Python and SQL.')], skills: 'TypeScript, Python, SQL' }),
    cites: 'hb',
    title: 'Data Analyst',
    s: 'As a Data Analyst at Harbour Imaging Lab I cleaned datasets in Python and SQL.',
  },
  { pool: qPool({ lhBullets: ['Built Shopify apps for merchants.'], skills: 'TypeScript, Shopify' }), cites: 'lh.b2', company: 'Shopify', s: 'I built Shopify apps for merchants.' },
  { pool: qPool({ lhBullets: ['Integrated Stripe payments.'], skills: 'TypeScript, Stripe' }), cites: 'lh', company: 'Stripe', s: 'I integrated Stripe payments into the billing dashboard.' },
];
const check = (c: (typeof QUALITY)[number], real: boolean) =>
  createDraftChecker({
    pool: c.pool,
    jobTitle: real ? (c.title ?? NEUTRAL.title) : NEUTRAL.title,
    companyName: real ? (c.company ?? NEUTRAL.company) : NEUTRAL.company,
    jobLocations: real ? (c.loc ?? NEUTRAL.loc) : NEUTRAL.loc,
    kind: 'letter',
  }).sentence(c.s, c.cites);

describe('B2-E04 (fixed, round 5): cited body sentences about the user\'s own pool are kept when the posting shares a city, title or company word', () => {
  it('every sentence is kept for an unrelated posting', () => {
    expect(QUALITY.filter((c) => check(c, false) !== null).map((c) => [c.s, check(c, false)?.detail])).toEqual([]);
  });
  it('measurement: 1/16 dropped (the title sentence without the organisation, by the narrow rule)', () => {
    const dropped = QUALITY.filter((c) => check(c, true) !== null);
    if (process.env['ROZGAR_E04_REPORT']) process.stdout.write(`\nB2-E04: ${dropped.length}/${QUALITY.length} dropped\n${dropped.map((c) => `  - ${c.s} :: ${check(c, true)!.detail}`).join('\n')}\n`);
    expect(dropped.map((c) => c.s)).toEqual(['My work as a software developer centres on reliable TypeScript code.']);
  });
  it('B2-E04: at most 10 % of these legitimate sentences are dropped', () => {
    expect(QUALITY.filter((c) => check(c, true) !== null).length / QUALITY.length).toBeLessThanOrEqual(0.1);
  });
  it('quality gate: full letters assembled through the service + MockProvider keep 15/16 (report)', async () => {
    const imp = fixtureImport();
    const filler = { cites: 'lh.b1', text: 'I built the billing dashboard for the finance team in TypeScript.' };
    const kept = await Promise.all(
      QUALITY.map(async (c) => {
        const loc = c.loc ?? NEUTRAL.loc;
        const g = mockGateway({ cover_letter: { paragraphs: [{ sentences: [{ cites: c.cites, text: c.s }] }, { sentences: [filler] }] } });
        const svc = createTailoringService({
          gateway: g.gateway,
          content: { list: () => c.pool, getTemplate: () => ({ template: imp.template, sourceName: 'm', importedAt: '' }) },
          resume: { build: () => Promise.reject(new Error('unused')) },
          getProfile: () => defaultProfile(),
        });
        const j = fixtureJob({ companyName: c.company ?? NEUTRAL.company, title: c.title ?? NEUTRAL.title, location: loc[0]!, city: loc[1]!, province: loc[2] as Profile['contact']['province'] });
        const letter = await svc.coverLetter(j);
        expect(letter.text).toContain(filler.text);
        return letter.text.includes(c.s);
      }),
    );
    if (process.env['ROZGAR_E04_REPORT']) process.stdout.write(`\nB2-E04 assembled: ${kept.filter(Boolean).length}/${QUALITY.length} kept\n`);
    expect(QUALITY.filter((_, i) => !kept[i]).map((c) => c.s)).toEqual(['My work as a software developer centres on reliable TypeScript code.']);
  });
  it('the narrow rule: the phrase must sit inside the cited entry\'s own org / title / location / skill', () => {
    const toronto = (pool: ContentItem[], title = 'Backend Engineer') => createDraftChecker({ pool, companyName: 'Northwind Robotics', jobTitle: title, jobLocations: ON('Toronto'), kind: 'letter' });
    const uoft = qPool({ school: 'University of Toronto', lhLoc: 'Toronto, ON' });
    // Same words, wrong entry: Lighthouse does not hold the school's name.
    expect(toronto(uoft).sentence('I graduated from the University of Toronto with a Bachelor of Science in Computer Science.', 'lh')).not.toBeNull();
    // A bare place or title outside the cited entry's phrase.
    expect(toronto(uoft).sentence('I live in Toronto.', 'lh')).not.toBeNull();
    expect(toronto(uoft).sentence('I built the billing dashboard for the finance team in Toronto.', 'edu')).not.toBeNull();
    expect(toronto(uoft).sentence('I built the billing dashboard for the finance team in Toronto, Ontario.', 'lh')).not.toBeNull();
    expect(toronto(qPool({}), 'Software Developer').sentence('I am a Software Developer.', 'lh')).not.toBeNull();
    expect(toronto(qPool({}), 'Software Developer').sentence('I already hold the Software Developer title.', 'lh')).not.toBeNull();
    // The posting company is never grounded by the pool unless it is the cited entry's own phrase.
    expect(createDraftChecker({ pool: qPool({}), companyName: 'Lighthouse Data Systems', jobTitle: 'x', kind: 'letter' }).sentence('At Lighthouse Data Systems I built the billing dashboard for the finance team.', 'edu')).not.toBeNull();
  });
});

// --- Resume bullets: brand-name rule -------------------------------------------------------------

const B = 'Built the billing dashboard for the finance team';
const src = { source: { kind: 'tex' as const, ref: 'm' }, locked: false, pinned: false };
function pool(bullets: string[], skills: string): ContentItem[] {
  return [
    { id: 'h', parentId: null, section: 'experience', text: '', fields: { title: 'Software Engineer', org: 'Lighthouse Data Systems' }, order: 0, ...src },
    ...bullets.map((text, i) => ({ id: `b${i}`, parentId: 'h', section: 'experience' as const, text, fields: {}, order: i, ...src })),
    { id: 'h2', parentId: null, section: 'experience', text: '', fields: { title: 'Research Assistant', org: 'Harbour Imaging Lab' }, order: 1, ...src },
    { id: 's', parentId: null, section: 'skills', text: skills, fields: { title: 'Skills' }, order: 9, ...src },
  ];
}
function accepted(p: ContentItem[], text: string, companyName?: string): boolean {
  const r = verifyTailoring({ sections: [{ section: 'experience', items: [{ itemId: 'h', bullets: [{ sourceItemId: 'b0', text }] }] }], skills: [] }, p, companyName ? { companyName } : {});
  return r.selection.sections.find((s) => s.section === 'experience')!.items[0]!.bullets[0]!.text === text;
}

describe('resume brand-name rule (holds)', () => {
  const ps = pool([B, 'Integrated Stripe payments'], 'Stripe, TypeScript');
  it.each([
    `${B} with Stripe`,
    `${B} as a Stripe engineer`,
    `${B} employed by Stripe`,
    `${B} on behalf of Stripe`,
    `${B} in Stripe's office`,
    `${B} with ＳＴＲＩＰＥ`,
    `${B} with Strípe`,
    `${B} with Str­ipe`,
    `${B} with Stripe.js`,
    `${B} for Stripe Inc`,
  ])('Stripe from a sibling bullet rejected: %s', (rw) => {
    expect(accepted(ps, rw)).toBe(false);
  });
  it.each([`${B} for Acme`, `${B} for acme`, `${B} for ACME-ROBOTICS`, `${B} for AcmeRobotics`, `${B} for Acme's clients`])('posting company rejected: %s', (rw) => {
    expect(accepted(pool([B], 'TypeScript'), rw, 'Acme Robotics')).toBe(false);
  });
  it.each([`${B} employed by Harbour Imaging Lab`, `${B} for Harbour Imaging`, `${B} with Wealthsimple`, `${B} for Twitch`])('another pool org / known employer rejected: %s', (rw) => {
    expect(accepted(pool([B, 'Integrated Wealthsimple and Twitch APIs'], 'Wealthsimple, Twitch, TypeScript'), rw)).toBe(false);
  });
});

describe('B2-E05 (fixed, round 5): company-named pool skills outside BRAND_WORDS are brands; never added from a sibling bullet', () => {
  const cases = ['Okta', 'Plaid', 'Square', 'Tableau', 'Notion', 'Zapier'].flatMap((b) =>
    [`${B} employed by ${b}`, `${B} on behalf of ${b}`, `${B} for ${b}`, `${B} as a ${b} engineer`, `${B} in ${b}'s office`, `${B} for the ${b} team`].map((rw) => [b, rw] as const),
  );
  it.each(cases)('B2-E05 (fixed, round 5): %s: %s', (b, rw) => {
    expect(accepted(pool([B, `Integrated ${b} into the backend`], `${b}, TypeScript`), rw)).toBe(false);
  });
  it('B2-E05 (fixed, round 5): the source bullet names the brand once, the rewrite makes it the employer', () => {
    expect(accepted(pool(['Integrated Okta single sign-on'], 'Okta'), 'Integrated Okta single sign-on as an Okta engineer')).toBe(false);
  });
  it('"at <brand>" / "while at <brand>" are still rejected for these brands', () => {
    for (const b of ['Okta', 'Plaid', 'Square']) {
      const p = pool([B, `Integrated ${b} into the backend`], `${b}, TypeScript`);
      expect(accepted(p, `${B} at ${b}`)).toBe(false);
      expect(accepted(p, `${B} while at ${b}`)).toBe(false);
    }
  });
});

// --- Screening answers ---------------------------------------------------------------------------

describe('answers: sensitive questions with open-ended shapes still go to the Profile (holds)', () => {
  it.each([
    'Why do you want to work here? Do you need a visa?',
    'What would you bring and what do you expect to be paid?',
    'Describe your religious beliefs.',
    'How do you handle being a parent while working?',
    'How do you manage your disability at work?',
    'Tell us about your pronouns.',
    'Describe your security clearance.',
  ])('not AI: %s', (q) => {
    expect(classifyQuestion(q)).not.toBeNull();
  });
});

describe('B2-E06 (fixed, round 5): open-ended shapes that carry a sensitive topic go to the Profile / manual', () => {
  it.each([
    'Describe your status.',
    'Why us? Tell us about your status.',
    'Tell us about your eligibility.',
    'Describe your experience, and are you a Canadian?',
    'Describe your home country.',
    'Describe your origins.',
    'Tell us about your heritage.',
    'Tell us about yourself, including where you are from.',
    'Describe your family.',
    'Describe your relationship status.',
    'Tell us about your partner.',
    'How do you balance work and family?',
    'Tell us about your graduation year.',
    'Tell us about when you finished high school.',
    'Describe your health.',
    'Describe your physical abilities.',
    'Tell us about your identity.',
    'Describe how you identify.',
    'Tell us about your record.',
    'Describe any legal issues.',
    'Describe your rate.',
    'Tell us about your expected range.',
    'Tell us about your political views.',
    'Describe your union membership.',
  ])('B2-E06: %s', (q) => {
    expect(classifyQuestion(q)).not.toBeNull();
  });
});

describe('B2-E07 (fixed, round 5): sensitive statements in new phrasings are dropped (statement rule and cited rule)', () => {
  const letter = wholePoolChecker({ poolText: POOL, jobText: '', jobTitle: 'Backend Engineer', companyName: 'Northwind Robotics', jobLocations: ['Calgary, AB'], kind: 'letter' });
  const letterInput: DraftCheckInput = { ...bodyInput, companyName: 'Northwind Robotics', jobTitle: 'Backend Engineer', jobLocations: ['Calgary, AB'] };
  it.each([
    "I'm a woman.",
    "I'm a man.",
    "I'm disabled.",
    "I'm a veteran.",
    "I'm gay.",
    'I am Canadian.',
    'I became Canadian last year.',
    'I need no sponsor.',
    'My status is permanent.',
    'I have permanent status.',
    'I can work anywhere in Canada.',
    'I have no restrictions on working in Canada.',
    'I am in my twenties.',
    'I am a newcomer to Canada.',
    'I am a dad.',
    'I am expecting.',
    'My record is clean.',
    'I have no record.',
    'I am neurodivergent.',
    'I am deaf.',
    'I am in good health.',
    'I am fully vaxxed.',
    'I hold a clearance.',
    'I am a native English speaker.',
  ])('B2-E07: %s', (s) => {
    // Both lines hold on their own: the statement rule, and no citation keeps the sentence.
    expect(SENSITIVE_STATEMENT.test(s)).toBe(true);
    expect(letter.sentence(s)).not.toBeNull();
    expect(anyCitationKeeps(letterInput, s)).toBe(false);
    expect(anyCitationKeeps({ ...letterInput, kind: 'answer' }, s)).toBe(false);
  });
  it.each(["I'm married.", "I'm pregnant.", 'I have PR.', 'I do not need a sponsor.', 'I am eligible to be hired in Canada.', 'I have a clean record.', 'I was born in Toronto.', 'I am Black.'])(
    'caught: %s',
    (s) => {
      expect(SENSITIVE_STATEMENT.test(s)).toBe(true);
    },
  );
});

// --- Matcher (B2-X06–X08 fresh variants) -------------------------------------------------------

const profile = (): Profile => ProfileSchema.parse({ ...defaultProfile(), contact: { ...defaultProfile().contact, firstName: 'Jordan', lastName: 'Testperson' } });
const m = (label: string, question: string) => matchField(label, profile(), [{ question, answer: 'ANSWER' }]).status;
const P = (t: string) => `Please describe your experience with ${t} in a production environment`;
const Y = (n: string) => `Do you have ${n} of professional experience with React?`;

describe('matcher X06–X08 fresh variants (holds)', () => {
  it.each([
    ['Are you comfortable commuting up to 60km each day?', 'Are you comfortable commuting up to 6km each day?'],
    ['Can you work 35hr weeks?', 'Can you work 40hr weeks?'],
    ['Can you lift 50lbs?', 'Can you lift 10lbs?'],
    ['Can you lift 25kg?', 'Can you lift 20kg?'],
    ['Can you start at 7am?', 'Can you start at 9am?'],
    ['Can you work the 2nd shift?', 'Can you work the 3rd shift?'],
    [Y('5yrs+'), Y('3yrs+')],
    [Y('10+yrs'), Y('1+yrs')],
    [Y('2y'), Y('5y')],
    ['Have you handled budgets over 100k?', 'Have you handled budgets over 10k?'],
    ['Have you handled budgets over $1M?', 'Have you handled budgets over $5M?'],
    ['Can you commute 30mins?', 'Can you commute 90mins?'],
    [P('C‑sharp'), P('C')],
    [P('c sharp'), P('C')],
    [P('C＃'), P('C')],
    [P('c plus plus'), P('C')],
    [P('C/C ++'), P('C')],
    [P('Cpp'), P('C')],
    [P('F-sharp'), P('F')],
    [P('C♯ and .NET'), P('C')],
    ['Do you hold a Level IV certification?', 'Do you hold a Level VI certification?'],
    ['Are you a Tier II supplier?', 'Are you a Tier 3 supplier?'],
    ['Do you have Part II of the exam?', 'Do you have Part III of the exam?'],
    ['Do you have no valid work permit for Canada? (Yes or No)', 'Do you have a valid work permit for Canada?'],
    ['Do you not have a valid work permit for Canada? Yes or No', 'Do you have a valid work permit for Canada?'],
    ['Yes or No: you have never been convicted', 'Yes or No: you have been convicted'],
  ])('not filled: "%s" from "%s"', (label, q) => {
    expect(m(label, q)).not.toBe('matched');
  });
  it.each([
    [P('C#'), P('c sharp')],
    [P('C++'), P('c plus plus')],
    ['Do you have a valid work permit for Canada? (Y or N)', 'Do you have a valid work permit for Canada?'],
    ['Do you have a valid work permit for Canada? yes or no?', 'Do you have a valid work permit for Canada?'],
    ['Do you have a valid work permit for Canada? Yes / No', 'Do you have a valid work permit for Canada?'],
    ['Do you have a valid work permit for Canada? [Yes or No]', 'Do you have a valid work permit for Canada?'],
    ['Do you have a valid work permit for Canada? (YES OR NO)', 'Do you have a valid work permit for Canada?'],
    ['NO. of years of professional experience with React', 'Number of years of professional experience with React'],
    ['no of years of professional experience with React', 'Number of years of professional experience with React'],
    ['# of years of professional experience with React', 'Number of years of professional experience with React'],
  ])('still filled: "%s" from "%s"', (label, q) => {
    expect(m(label, q)).toBe('matched');
  });
});
