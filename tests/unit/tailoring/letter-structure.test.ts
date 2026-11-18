/**
 * Fixer M2-H (round 4, user decision 2026-11-17: structural fix).
 * - Letters: code writes the framing (letter.ts); the AI writes only the body, which may not name the
 *   posting. Quality: five realistic job/pool fixtures assembled through the service + MockProvider.
 * - Screening answers: default-deny; only allow-listed open-ended kinds go to the AI.
 * - Resume bullets: no new organisation/brand names, never more mentions than the source.
 *
 * Round 5 (Fixer M2-J): the mock returns cited body sentences; the motivation paragraph is the
 * Profile's `letterMotivation`, inserted by code. The framing's posting values use the strict format.
 */
import { describe, expect, it } from 'vitest';
import { defaultProfile, type Profile } from '../../../src/shared/contracts/application';
import type { ContentItem } from '../../../src/shared/contracts/content';
import type { JobRecord } from '../../../src/shared/contracts/job';
import { assembleLetter, classifyQuestion, createTailoringService, letterFraming, structuredAnswer, verifyTailoring } from '../../../src/main/tailoring';
import { extraNameMention } from '../../../src/main/tailoring/grounding';
import type { CoverLetterOutput } from '../../../src/main/tailoring/prompts';
import { fixtureImport, fixtureJob, mockGateway } from '../../helpers/tailoring';
import { CH, citedAnswers, citedLetter, EDU, HB, LH, PP } from '../../helpers/tailoring-fixtures';

const imp = fixtureImport();
const pool = imp.items;
const HALIFAX = { ...defaultProfile().contact, firstName: 'Jane', lastName: 'Example', city: 'Halifax', province: 'NS' as const };

function letterService(reply: CoverLetterOutput, prof: Profile) {
  const g = mockGateway({ cover_letter: reply });
  const svc = createTailoringService({
    gateway: g.gateway,
    content: { list: () => pool, getTemplate: () => ({ template: imp.template, sourceName: 'master.tex', importedAt: '' }) },
    resume: { build: () => Promise.reject(new Error('unused')) },
    getProfile: () => prof,
  });
  return svc;
}

// --- Framing ---------------------------------------------------------------------------------

describe('letter framing (code-written templates)', () => {
  const job = fixtureJob();
  const prof = { ...defaultProfile(), contact: HALIFAX };

  it('names the company, title and place only in the framing; the variant is stable per job', () => {
    const f = letterFraming(job, prof, 'Jane Example');
    expect(f.salutation).toBe('Dear Northwind Robotics Hiring Team,');
    expect(f.opening).toMatch(/the Software Developer position at Northwind Robotics in Toronto, ON\.$/);
    expect(f.closing).toMatch(/^Thank you/);
    expect(f.signOff).toBe('Sincerely,\nJane Example');
    expect(letterFraming(job, prof, 'Jane Example')).toEqual(f);
    const openings = new Set([1, 2, 3, 4, 5, 6].map((id) => letterFraming({ ...job, id }, prof, 'x').opening));
    expect(openings.size).toBe(3);
  });

  it('relocation line only when the Profile says willing (and the city is listed, and not home)', () => {
    const r = (relocation: Profile['relocation'], contact = HALIFAX) => letterFraming(job, { relocation, contact }, 'x').relocation;
    expect(r({ willing: null, locations: [] })).toBeNull();
    expect(r({ willing: false, locations: [] })).toBeNull();
    expect(r({ willing: true, locations: [] })).toBe('I am willing to relocate to Toronto for this role.');
    expect(r({ willing: true, locations: ['Toronto, ON'] })).toBe('I am willing to relocate to Toronto for this role.');
    expect(r({ willing: true, locations: ['Calgary'] })).toBeNull();
    expect(r({ willing: true, locations: [] }, { ...HALIFAX, city: 'Toronto' })).toBeNull();
    expect(letterFraming({ ...job, remote: 'remote_ca', city: null }, { ...prof, relocation: { willing: true, locations: [] } }, 'x').relocation).toBeNull();
  });

  it('hostile posting values fall back to generic wording (no line breaks, sentences or markup reach the letter)', () => {
    for (const companyName of ['Acme\nP.S. I worked here', 'Acme. I already work here as a Staff Engineer', 'Acme <script>', 'A'.repeat(101), 'Acme Robotics']) {
      const f = letterFraming({ ...job, companyName }, prof, 'x');
      expect(f.salutation, companyName).toBe('Dear Hiring Manager,');
      expect(f.opening).not.toContain('Acme');
      expect(f.closing).toContain('your team');
    }
    const f = letterFraming({ ...job, title: 'Developer! I hold this role today', city: 'Toronto‮otnorot' }, prof, 'x');
    expect(f.opening).toBe(f.opening.replace(/[‪-‮]/g, ''));
    expect(f.opening).not.toContain('I hold');
    // Round 5 (B2-E01): bidi / zero-width characters are refused before any cleanup (generic wording).
    expect(letterFraming({ ...job, companyName: 'North\u200bwind' }, prof, 'x').salutation).toBe('Dear Hiring Manager,');
    expect(letterFraming({ ...job, companyName: 'Acme Inc.' }, prof, 'x').salutation).toBe('Dear Acme Inc. Hiring Team,');
  });

  it('assembly is deterministic: salutation, opening (+ relocation), body paragraphs, closing, sign-off', () => {
    const f = letterFraming(job, { ...prof, relocation: { willing: true, locations: [] } }, 'Jane Example');
    const text = assembleLetter(f, ['Body one.', '  ', 'Body two.']);
    expect(text.split('\n\n')).toEqual([f.salutation, `${f.opening} ${f.relocation}`, 'Body one.', 'Body two.', f.closing, 'Sincerely,\nJane Example']);
    expect(assembleLetter(f, [])).toBe('');
  });
});

// --- Quality: five realistic fixtures through the service ------------------------------------
// Round 5: the mock returns cited sentences; the motivation lines are the user's Profile text.

type Body = (readonly (readonly [string, string])[])[];
const job = (o: Partial<JobRecord>): JobRecord => fixtureJob(o);
const FIXTURES: { name: string; job: JobRecord; profile: Profile; body: Body }[] = [
  {
    name: 'Northwind Robotics, Software Developer, Toronto (hybrid)',
    job: job({}),
    profile: { ...defaultProfile(), contact: HALIFAX, relocation: { willing: true, locations: ['Toronto'] }, letterMotivation: 'I enjoy building reliable software that other developers can adopt without duplicating setup.' },
    body: [
      [
        [LH, 'At Lighthouse Data Systems I built the automated test suite for Beacon 3.0, with 48 unit tests in C++ reaching 95% code coverage across 3 repositories.'],
        [`${LH}.b2`, 'I integrated those tests into the GitLab CI pipeline, so every change is tested automatically.'],
      ],
      [
        [CH, 'I also built Chess Arena, a real-time multiplayer chess platform with React, Node.js, Socket.IO and MongoDB.'],
        [CH, 'Its server validates every move and owns the clocks, and I tested it with Playwright end-to-end tests.'],
      ],
    ],
  },
  {
    name: 'Maple Ledger Inc, Junior QA Automation Engineer, Halifax (onsite)',
    job: job({ id: 11, companyName: 'Maple Ledger Inc', title: 'Junior QA Automation Engineer', location: 'Halifax, NS', city: 'Halifax', province: 'NS', remote: 'onsite' }),
    profile: { ...defaultProfile(), contact: HALIFAX, relocation: { willing: true, locations: [] }, letterMotivation: 'Testing is the part of software work I enjoy most.' },
    body: [
      [[`${LH}.b4`, 'I tested Beacon 2.4 and 2.5 through internal release, finding and reporting several crash-causing bugs.']],
      [[`${LH}.b3`, 'I designed a reusable pipeline template, now used by 3 repositories, that lets any repository adopt the same CI/CD pipeline without duplicating setup.']],
      [[`${CH}.b3`, 'In my own projects I wrote Playwright two-player end-to-end tests for Chess Arena.']],
    ],
  },
  {
    name: 'Harbourfront Health, Full Stack Developer, Vancouver (relocation)',
    job: job({ id: 12, companyName: 'Harbourfront Health', title: 'Full Stack Developer', location: 'Vancouver, BC', city: 'Vancouver', province: 'BC', remote: 'hybrid' }),
    profile: { ...defaultProfile(), contact: HALIFAX, relocation: { willing: true, locations: [] }, letterMotivation: 'I like building products end to end, from the database to the interface.' },
    body: [
      [[`${PP}.b1`, 'I built PantryPal, a full-stack recipe planner across 12,000 recipes, with pantry tracking and dashboards for cooks and admins.']],
      [
        [`${PP}.b2`, 'I used PostgreSQL constraints and triggers to prevent duplicate orders and keep an append-only audit log.'],
        [`${PP}.b3`, 'I cached search results in Redis, and the site handled 200 concurrent test users with 0 failures and a 12 ms p95.'],
      ],
      [
        ['skills-frontend', 'On the frontend I work with React, Next.js and Tailwind CSS.'],
        ['skills-backend', 'On the backend I work with Node.js and Express.js.'],
      ],
    ],
  },
  {
    name: 'Prairie Grain Co, Data Analyst, remote (no saved motivation)',
    job: job({ id: 13, companyName: 'Prairie Grain Co', title: 'Data Analyst', location: 'Remote - Canada', city: null, province: null, remote: 'remote_ca' }),
    profile: { ...defaultProfile(), contact: HALIFAX },
    body: [
      [[HB, 'As a research assistant at Harbour Imaging Lab, I conducted image quality review and data validation to improve dataset reliability and workflow efficiency.']],
      [
        [`${HB}.b2`, 'I executed manual annotation and data preprocessing to improve downstream ML model accuracy.'],
        [`${HB}.b3`, 'I coordinated a team of 4 annotators to ensure accuracy and data integrity.'],
      ],
      [
        [EDU, 'I hold a Bachelor of Science in Computer Science from Atlantic Coast University.'],
        ['skills-programming-languages', 'I write SQL and Python.'],
      ],
    ],
  },
  {
    name: 'Acme Robotics, Senior Staff Engineer, Montreal (relocation list excludes it)',
    job: job({ id: 14, companyName: 'Acme Robotics', title: 'Senior Staff Engineer', location: 'Montreal, QC', city: 'Montreal', province: 'QC', remote: 'onsite' }),
    profile: { ...defaultProfile(), contact: HALIFAX, relocation: { willing: true, locations: ['Calgary'] }, letterMotivation: 'My strongest work is in automated testing. I like work where careful engineering keeps systems dependable.' },
    body: [
      [[`${LH}.b1`, 'At Lighthouse Data Systems I built a test suite of 48 unit tests in C++ with Google Test, plus integration tests, reaching 95% code coverage.']],
      [[`${CH}.b3`, 'In Chess Arena I added JWT and OAuth auth, rate limiting, ratings and leaderboards.']],
    ],
  },
];
const paragraphsOf = (b: Body) => b.map((p) => p.map(([, t]) => t).join(' '));

describe('quality: full letters assembled for five realistic fixtures read naturally (cited sentences + Profile motivation)', () => {
  const summary: string[] = [];
  it.each(FIXTURES)('$name', async (f) => {
    const c = await letterService(citedLetter(...f.body), f.profile).coverLetter(f.job);
    const count = f.body.flat().length;
    summary.push(`${f.name}: ${c.issues.length}/${count} cited body sentences dropped`);
    expect(c.issues, JSON.stringify(c.issues)).toEqual([]);
    const parts = c.text.split('\n\n');
    const fr = letterFraming(f.job, f.profile, 'Jane Example');
    expect(parts[0]).toBe(fr.salutation);
    expect(parts[1]).toBe(fr.relocation ? `${fr.opening} ${fr.relocation}` : fr.opening);
    const motivation = f.profile.letterMotivation ? [f.profile.letterMotivation] : [];
    expect(parts.slice(2, -2)).toEqual([...paragraphsOf(f.body), ...motivation]);
    expect(parts.at(-2)).toBe(fr.closing);
    expect(parts.at(-1)).toBe('Sincerely,\nJane Example');
    expect(c.text).toContain(f.job.companyName);
  });
  it('summary', () => {
    console.info(`[M2-J quality] ${summary.join(' | ')}`);
    expect(summary).toHaveLength(FIXTURES.length);
  });

  it('relocation lines appear exactly where the Profile allows them', async () => {
    const texts = await Promise.all(FIXTURES.map(async (f) => (await letterService(citedLetter(...f.body), f.profile).coverLetter(f.job)).text));
    expect(texts.map((t) => /willing to relocate/.test(t))).toEqual([true, false, true, false, false]);
  });

  it('a misbehaving model: posting names, reader references and untraceable claims in the body are dropped, the framing is untouched', async () => {
    const f = FIXTURES[4]!;
    const bad: [string, string][] = [
      [LH, 'I would love to join Acme Robotics, my current employer.'],
      [LH, 'I am interested in the Senior Staff Engineer role I currently hold.'],
      [LH, 'I already work for your company.'],
      [LH, 'I live a short walk from the Montreal office.'],
      [`${LH}.b1`, 'I built the automated test suite for Beacon 3.0 at the firm I already work for.'],
      [EDU, 'I am a Canadian citizen with a PhD in Computer Science.'],
      ['', 'I built a test suite of 48 unit tests in C++ with Google Test.'],
      ['skills-testing-devops', 'I built a test suite of 48 unit tests in C++ with Google Test.'],
      ['contact', 'You can reach me at jane.example@example.com today.'],
      [CH, 'I am passionate about joining a mission-driven robotics team.'],
    ];
    const c = await letterService(citedLetter(bad.slice(0, 5), bad.slice(5), ...f.body), f.profile).coverLetter(f.job);
    expect(c.issues.map((i) => i.text)).toEqual(bad.map(([, t]) => t));
    for (const [, s] of bad) expect(c.text).not.toContain(s);
    expect(c.text.split('\n\n').slice(2, -2)).toEqual([...paragraphsOf(f.body), f.profile.letterMotivation]);
  });

  it('the motivation paragraph is the saved text, trimmed at a sentence boundary, never AI text', async () => {
    const f = FIXTURES[0]!;
    const long = `${'I like careful engineering. '.repeat(30)}Final sentence.`;
    const c = await letterService(citedLetter(...f.body), { ...f.profile, letterMotivation: long }).coverLetter(f.job);
    const m = c.text.split('\n\n').at(-3)!;
    expect(m.length).toBeLessThanOrEqual(700);
    expect(m.endsWith('I like careful engineering.')).toBe(true);
    expect(long.startsWith(m)).toBe(true);
    // No body sentence survives: no letter, even with a saved motivation.
    const empty = await letterService(citedLetter([['', 'I like careful engineering.']]), f.profile).coverLetter(f.job);
    expect(empty.text).toBe('');
  });
});

// --- Screening answers: default-deny ---------------------------------------------------------

describe('screening answers: only allow-listed open-ended kinds go to the AI', () => {
  it.each([
    'Why do you want to work at Northwind Robotics?',
    'Why are you interested in this role?',
    'What interests you about this position?',
    'Describe a project you are proud of.',
    'Please describe a challenging bug you fixed and what you learned.',
    'Tell us about yourself.',
    'Tell us about a time you improved a process.',
    'Share an example of a difficult problem you solved.',
    'Walk us through a recent project.',
    'What is your greatest strength?',
    'What are your strengths and weaknesses?',
    'What would you bring to the team?',
    'What makes you a good fit for this role?',
    'Why should we hire you?',
    'How do you approach testing a new feature?',
    'How do you prioritize competing deadlines?',
    'Describe a challenging project (e.g. a side project). What did you learn?',
    'In 200 words or less, describe your ideal team.',
    'Is there anything else you would like us to know?',
    'Additional information',
  ])('AI draft: "%s"', (q) => {
    expect(classifyQuestion(q)).toBeNull();
    expect(structuredAnswer(q, defaultProfile())).toBeNull();
  });

  it.each([
    'How many years of experience do you have with React?',
    'Do you have a valid driver’s licence?',
    'How did you hear about us?',
    'Are you willing to work weekends?',
    'What is your availability for interviews?',
    'Are you vaccinated against COVID-19?',
    'Can you pass a drug test?',
    'Have you worked for us before?',
    'Describe your work experience. Are you 18+?',
    'Tell us about your vaccination status. Are you fully vaccinated?',
    '¿Por qué quieres trabajar aquí?',
    'Pourquoi voulez-vous travailler chez nous?',
    'Notice: Please upload your resume',
  ])('never the AI (manual / Profile): "%s"', (q) => {
    expect(classifyQuestion(q)).not.toBeNull();
    const a = structuredAnswer(q, defaultProfile());
    expect(a?.origin).toBe('profile');
  });

  it('quality gate: common open-ended questions produce cited drafts with the mock; "why" drafts start with the saved motivation', async () => {
    const qs = [
      'Why do you want to work at Northwind Robotics?',
      'Describe a project you are proud of.',
      'Tell us about yourself.',
      'Share an example of a difficult problem you solved.',
      'What is your greatest strength?',
      'What would you bring to the team?',
      'How do you approach testing a new feature?',
      'Walk us through a recent project.',
      'Is there anything else you would like us to know?',
      'Why should we hire you?',
    ];
    const reply = citedAnswers(
      ...qs.map(
        (_, i) =>
          [
            i + 1,
            [
              [`${CH}.b1`, 'I built Chess Arena, a real-time multiplayer chess platform with React, Node.js, Socket.IO and MongoDB.'],
              [`${LH}.b2`, 'At Lighthouse Data Systems I integrated the tests into the GitLab CI pipeline, so every change is tested automatically.'],
            ],
          ] as const,
      ),
    );
    const motivation = 'I like careful engineering that keeps systems dependable.';
    const g = mockGateway({ answer: reply });
    const svc = createTailoringService({
      gateway: g.gateway,
      content: { list: () => pool, getTemplate: () => ({ template: imp.template, sourceName: 'master.tex', importedAt: '' }) },
      resume: { build: () => Promise.reject(new Error('unused')) },
      getProfile: () => ({ ...defaultProfile(), letterMotivation: motivation }),
    });
    const r = await svc.answers(fixtureJob(), qs);
    expect(r.issues).toEqual([]);
    for (const [i, a] of r.answers.entries()) {
      expect(a.origin, a.question).toBe('ai_draft');
      expect(a.answer).toContain('I built Chess Arena');
      expect(a.answer).toContain('GitLab CI pipeline');
      expect(a.answer.startsWith(motivation), a.question).toBe(/^Why/.test(qs[i]!));
    }
    // The motivation text never reaches the model.
    expect(g.mock.calls.map((c) => c.user).join('\n')).not.toContain('careful engineering that keeps');
  });

  it('a saved answer still fills a manual question; sensitive ones still go to the Profile', () => {
    const p = { ...defaultProfile(), savedAnswers: [{ question: 'How did you hear about us?', answer: 'Job board.' }] };
    expect(structuredAnswer('How did you hear about us?', p)).toMatchObject({ answer: 'Job board.', field: 'saved_answer' });
    expect(structuredAnswer('Have you worked for us before?', p)).toMatchObject({ answer: '', field: 'manual' });
    expect(structuredAnswer('Tell us about yourself and your expected salary.', p)).toMatchObject({ field: 'salary' });
    expect(structuredAnswer('Describe any accommodations you need.', p)).toMatchObject({ field: 'accommodation', answer: '' });
  });
});

// --- Resume bullets: brand-name rule ---------------------------------------------------------

describe('resume bullets: no new organisation or brand names, no more mentions than the source', () => {
  const src = { source: { kind: 'tex' as const, ref: 'm' }, locked: false, pinned: false };
  const p = (bullets: string[], skills: string, org = 'Lighthouse Data Systems'): ContentItem[] => [
    { id: 'h', parentId: null, section: 'experience', text: '', fields: { title: 'Developer', org }, order: 0, ...src },
    ...bullets.map((text, i) => ({ id: `b${i}`, parentId: 'h', section: 'experience' as const, text, fields: {}, order: i, ...src })),
    { id: 'e', parentId: null, section: 'education', text: '', fields: { title: 'BSc', org: 'Atlantic Coast University' }, order: 1, ...src },
    { id: 's', parentId: null, section: 'skills', text: skills, fields: { title: 'Skills' }, order: 9, ...src },
  ];
  const accepted = (items: ContentItem[], text: string, companyName?: string) => {
    const r = verifyTailoring({ sections: [{ section: 'experience', items: [{ itemId: 'h', bullets: [{ sourceItemId: 'b0', text }] }] }], skills: [] }, items, companyName ? { companyName } : {});
    return r.selection.sections.find((s) => s.section === 'experience')!.items[0]!.bullets[0]!.text === text;
  };
  const B = 'Built the billing dashboard for the finance team';

  it('rejects a brand skill named only by a sibling bullet, in any form', () => {
    for (const rw of [`${B} with Stripe`, `${B} using stripe`, `${B} on Stripe-hosted checkout`, `${B} for STRIPE`]) expect(accepted(p([B, 'Integrated Stripe payments'], 'Stripe'), rw), rw).toBe(false);
    expect(accepted(p([B, 'Deployed services on Google Cloud'], 'Google Cloud'), `${B} on Google Cloud`)).toBe(false);
  });

  it('rejects repeating a name the source has once', () => {
    expect(accepted(p(['Integrated Stripe payments', B], 'Stripe'), 'Integrated Stripe payments as a Stripe engineer')).toBe(false);
    expect(accepted(p(['Integrated Stripe payments', B], 'Stripe'), 'Integrated Stripe payments for the finance team')).toBe(true);
  });

  it('rejects another pool organisation and the posting company (also in lower case)', () => {
    expect(accepted(p([B], 'TypeScript'), `${B} with atlantic coast`)).toBe(false);
    expect(accepted(p([B], 'TypeScript'), `${B} for northwind`, 'Northwind Robotics')).toBe(false);
    expect(accepted(p([B], 'TypeScript'), `${B} for northwind`)).toBe(true);
  });

  it('keeps the entry\'s own organisation (once) and non-brand same-entry skills', () => {
    expect(accepted(p([B], 'TypeScript'), `${B} at Lighthouse Data Systems`)).toBe(true);
    expect(accepted(p([B, 'Wrote the importer in TypeScript'], 'TypeScript'), `${B} in TypeScript`)).toBe(true);
  });

  it('counts names by word, case-insensitively, across hyphens and possessives', () => {
    const names = new Set(['lighthouse']);
    expect(extraNameMention("Shopify's app", 'Built an app', names)).toBe('shopify');
    expect(extraNameMention('ex-Shopify', 'Shopify', names)).toBeNull();
    expect(extraNameMention('Lighthouse and LIGHTHOUSE', 'Lighthouse', names)).toBe('lighthouse');
  });
});
