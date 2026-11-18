/**
 * Fixer M2-K (round 6, user decision 2026-11-17).
 * - Content-word budget for AI prose (B2-G01, G04, G05): every word of a cited sentence comes from the
 *   cited source, the pool's skills, the function words or the reviewed generic list (prose-words.ts).
 * - Number + noun class (B2-G02), brands in employer roles (B2-G03), lower-case employers (B2-G04).
 * - Quality gate: 15 realistic cited body sentences that paraphrase the fixture pool naturally.
 */
import { describe, expect, it } from 'vitest';
import { defaultProfile } from '../../../src/shared/contracts/application';
import type { ContentItem } from '../../../src/shared/contracts/content';
import { classifyQuestion, createDraftChecker, createTailoringService, extractNumbers, letterFraming, verifyTailoring } from '../../../src/main/tailoring';
import { outsideBudget } from '../../../src/main/tailoring/grounding';
import { supported } from '../../../src/main/tailoring/numbers';
import { FUNCTION_WORDS, GENERIC_PROSE_WORDS, lemmaSet, lemmas } from '../../../src/main/tailoring/prose-words';
import { fixtureImport, fixtureJob, mockGateway } from '../../helpers/tailoring';
import { CH, citedLetter, EDU, HB, LH, PP } from '../../helpers/tailoring-fixtures';

const imp = fixtureImport();

// --- Quality gate ------------------------------------------------------------------------------

/** 15 cited body sentences a well-behaved model could write: natural paraphrases of their source. */
const NATURAL: readonly (readonly [string, string])[] = [
  [`${LH}.b1`, 'I wrote 48 unit tests in C++ with Google Test for the Beacon 3.0 release and added integration tests, bringing code coverage to 95% across 3 repositories.'],
  [`${LH}.b2`, 'I connected the test suite to the GitLab CI pipeline so that each change runs the tests automatically rather than through manual test cycles.'],
  [`${LH}.b3`, 'I created a reusable CI/CD pipeline template that 3 repositories now share, so teams no longer duplicate their setup.'],
  [`${LH}.b4`, 'Before the 2.4 and 2.5 internal releases of Beacon, I tested each build and reported several crash-causing bugs.'],
  [HB, 'At Harbour Imaging Lab I reviewed image quality and validated data, which made the datasets more reliable and the workflow more efficient.'],
  [`${HB}.b2`, 'I handled manual annotation and data preprocessing, which improved the accuracy of downstream ML models.'],
  [`${HB}.b3`, 'I coordinated 4 annotators to keep our data accurate and consistent with the project guidelines.'],
  [`${CH}.b1`, 'In my Chess Arena project I built a real-time multiplayer platform where 2 to 4 players play timed chess games while spectators watch live.'],
  [`${CH}.b2`, 'I designed the server to validate every move and own the clocks, so clients cannot cheat on time or make illegal moves.'],
  [`${CH}.b3`, 'I added JWT and OAuth authentication, rate limiting, player ratings and leaderboards, all covered by two-player Playwright end-to-end tests.'],
  [`${PP}.b1`, 'PantryPal is a full-stack recipe planner I built that covers 12,000 recipes, with pantry tracking and dashboards for both cooks and admins.'],
  [`${PP}.b2`, 'I relied on PostgreSQL constraints and triggers to stop duplicate orders and to maintain an append-only audit log.'],
  [`${PP}.b3`, 'By caching search results in Redis, I kept the p95 at 12 ms with 200 concurrent test users and 0 failures.'],
  [EDU, 'I completed a Bachelor of Science in Computer Science at Atlantic Coast University with a 3.70 GPA.'],
  [LH, 'As a Software Developer at Lighthouse Data Systems, I built automated tests for Beacon and wired them into the GitLab CI pipeline.'],
];

describe('round 6 quality gate: natural cited body sentences survive the content-word budget', () => {
  it('15 fresh paraphrases through the service + MockProvider: all kept (report)', async () => {
    const g = mockGateway({ cover_letter: citedLetter(NATURAL.slice(0, 8), NATURAL.slice(8)) });
    const svc = createTailoringService({
      gateway: g.gateway,
      content: { list: () => imp.items, getTemplate: () => ({ template: imp.template, sourceName: 'master.tex', importedAt: '' }) },
      resume: { build: () => Promise.reject(new Error('unused')) },
      getProfile: () => defaultProfile(),
    });
    const c = await svc.coverLetter(fixtureJob());
    console.info(`[M2-K quality] natural paraphrases: ${NATURAL.length - c.issues.length}/${NATURAL.length} kept${c.issues.map((i) => `\n  - ${i.text} :: ${i.detail}`).join('')}`);
    expect(c.issues.map((i) => [i.text, i.detail])).toEqual([]);
    for (const [, s] of NATURAL) expect(c.text).toContain(s);
  });
});

// --- The budget ----------------------------------------------------------------------------------

describe('content-word budget (B2-G01, G04, G05)', () => {
  const tex = { source: { kind: 'tex' as const, ref: 'm' }, locked: false, pinned: false };
  const item = (id: string, parentId: string | null, section: ContentItem['section'], text: string, fields: ContentItem['fields'] = {}, order = 0): ContentItem => ({ id, parentId, section, text, fields, order, ...tex });
  const POOL: ContentItem[] = [
    item('lh', null, 'experience', '', { title: 'Software Developer', org: 'Lighthouse Data Systems', location: 'Halifax, NS' }),
    item('lh.b1', 'lh', 'experience', 'Built the billing dashboard for the finance team in TypeScript and React.'),
    item('edu', null, 'education', '', { title: 'Bachelor of Science in Computer Science', org: 'University of Toronto', location: 'Toronto, ON' }, 1),
    item('edu.b1', 'edu', 'education', 'Completed four co-op terms.'),
    item('sk', null, 'skills', 'TypeScript, React, PostgreSQL', { title: 'Skills' }, 9),
  ];
  const chk = createDraftChecker({ pool: POOL, companyName: 'Northwind Robotics', jobTitle: 'Backend Engineer', jobLocations: ['Toronto, ON'], kind: 'answer' });
  const D = 'I built the billing dashboard for the finance team in TypeScript and React';

  it('keeps source words with simple inflections, pool skills and generic words', () => {
    expect(chk.sentence(`${D}.`, 'lh.b1')).toBeNull();
    expect(chk.sentence('I am building billing dashboards for finance teams in TypeScript.', 'lh.b1')).toBeNull();
    expect(chk.sentence('I built a reliable billing dashboard for the finance team, and I enjoy careful testing.', 'lh.b1')).toBeNull();
    expect(chk.sentence('I completed four co-op terms at the University of Toronto.', 'edu')).toBeNull();
  });
  it.each([
    [`${D} and I am a pr.`, 'pr'],
    [`${D} and I am a permanent resident.`, null],
    [`${D} as a newcomer.`, null],
    [`${D} and I am in my thirties.`, null],
    [`${D} and my partner helped.`, 'partner'],
    [`${D} and I pray daily.`, 'pray'],
    [`${D} after my army years.`, null],
    [`${D} and I am fit and well rested.`, 'fit'],
    [`${D} near my house.`, 'near'],
    [`${D} close to home.`, 'close'],
    [`${D} at hooli.`, null],
    [`${D} for hooli corp.`, null],
    [`${D} and I am bilingual.`, null],
    [`${D} as a proud immigrant.`, null],
    [`${D} from Halifax.`, null],
    [`${D} and I am in Halifax.`, null],
    [`${D} and I am 24.`, null],
    [`${D} as a recent graduate.`, 'graduate'],
    [`${D} and I am available to start now.`, 'available'],
  ])('drops %j', (s, word) => {
    const v = chk.sentence(s, 'lh.b1');
    expect(v).not.toBeNull();
    if (word) expect(v!.detail).toContain(word);
  });
  it('place words of the cited entry never count as traceable words ("I am from Halifax")', () => {
    for (const cites of ['lh', 'lh.b1']) {
      expect(chk.sentence('I am from Halifax, NS.', cites), cites).not.toBeNull();
      expect(chk.sentence('I am in Halifax.', cites), cites).not.toBeNull();
    }
    expect(chk.sentence('I am from Toronto, Ontario.', 'edu')).not.toBeNull();
  });
  it('a sentence of generic words alone cites nothing', () => {
    expect(chk.sentence('I enjoy careful, reliable work.', 'lh.b1')).not.toBeNull();
  });
  it('joined tokens pass by their parts; unknown parts do not', () => {
    const src = lemmaSet(['co-op', 'terms', 'completed', 'four']);
    expect(outsideBudget(['end-to-end', 'co-op', 'full-stack'], src, new Set())).toBeNull();
    expect(outsideBudget(['tax-exempt'], src, new Set())).toBe('tax-exempt');
  });
  it('simple inflections', () => {
    expect(lemmas('tested')).toContain('test');
    expect(lemmas('tests')).toContain('test');
    expect(lemmas('libraries')).toContain('library');
    expect(lemmas('planned')).toContain('plan');
    expect(lemmas('caching')).toContain('cache');
  });
  it('the reviewed lists hold none of the excluded classes', () => {
    const excluded = [
      'live', 'lived', 'living', 'reside', 'home', 'local', 'city', 'area', 'near', 'nearby', 'country', 'abroad', 'remote', 'apartment', 'stay', 'still', 'never', 'left',
      'citizen', 'resident', 'canadian', 'native', 'national', 'visa', 'permit', 'status', 'legal', 'record', 'papers', 'right', 'background', 'clearance',
      'health', 'healthy', 'disabled', 'fit', 'body', 'family', 'kids', 'children', 'partner', 'wife', 'husband', 'married', 'single', 'mother', 'father',
      'church', 'faith', 'pray', 'religion', 'army', 'military', 'served', 'veteran', 'vet', 'young', 'old', 'age', 'woman', 'man', 'female', 'male', 'he', 'she',
      'grew', 'raised', 'born', 'birth', 'descent', 'union', 'employed', 'hired', 'staff', 'office', 'behalf', 'firm', 'employer', 'member', 'pr',
    ];
    for (const w of excluded) {
      expect(GENERIC_PROSE_WORDS.has(w), w).toBe(false);
      expect(FUNCTION_WORDS.has(w), w).toBe(false);
    }
  });
});

// --- B2-G02: number + noun class ------------------------------------------------------------------

describe('number + noun class (B2-G02)', () => {
  const ok = (claim: string, source: string) => extractNumbers(claim).every((n) => supported(n, extractNumbers(source)));
  it('a count supports the same count of the same class only', () => {
    expect(ok('for 12 analysts', 'for 12 analysts')).toBe(true);
    // M3-0a (B2-H02): people sub-classes: users are not analysts; a generic "people" count is backed by any.
    expect(ok('for 12 users', 'for 12 analysts')).toBe(false);
    expect(ok('for 12 people', 'for 12 analysts')).toBe(true);
    expect(ok('across 3 projects', 'across 3 repositories')).toBe(true);
    expect(ok('for 12 years', 'for 12 analysts')).toBe(false);
    expect(ok('3 years of experience', 'across 3 repositories')).toBe(false);
    expect(ok('12 months', '12 years')).toBe(false);
    expect(ok('a 3-year project', 'across 3 repositories')).toBe(false);
    expect(ok('twelve years', '12 analysts')).toBe(false);
    expect(ok('3 repositories', 'for 3 years')).toBe(false);
    expect(ok('4 annotators', 'a team of 4 annotators')).toBe(true);
    expect(ok('3 years', 'worked there for 3 years')).toBe(true);
  });
  it('units, currencies, percentages and years are unchanged', () => {
    expect(ok('by 40%', 'by 40% for 12 analysts')).toBe(true);
    expect(ok('a 12 ms p95', '12 ms p95')).toBe(true);
    expect(ok('in 2021', 'Built it in 2021')).toBe(true);
    expect(ok('Beacon 3.0', 'Beacon 3.0, an external release')).toBe(true);
  });
  it('resume rewrite: "for 12 analysts" never grounds "over 12 years"', () => {
    const src = { source: { kind: 'tex' as const, ref: 'r' }, locked: false, pinned: false };
    const p: ContentItem[] = [
      { id: 'h', parentId: null, section: 'experience', text: '', fields: { title: 'Developer', org: 'Lighthouse Data Systems' }, order: 0, ...src },
      { id: 'b0', parentId: 'h', section: 'experience', text: 'Built the dashboard for 12 analysts', fields: {}, order: 0, ...src },
    ];
    const r = verifyTailoring({ sections: [{ section: 'experience', items: [{ itemId: 'h', bullets: [{ sourceItemId: 'b0', text: 'Built the dashboard for 12 analysts in 12 months' }] }] }], skills: [] }, p);
    expect(r.issues.map((i) => i.kind)).toEqual(['unsupported_number']);
  });
});

// --- B2-G03 / G04: employer roles ------------------------------------------------------------------

describe('brands in employer roles (B2-G03) and lower-case employers (B2-G04), resume bullets', () => {
  const src = { source: { kind: 'tex' as const, ref: 'r' }, locked: false, pinned: false };
  const pool = (bullet: string, skills: string): ContentItem[] => [
    { id: 'h', parentId: null, section: 'experience', text: '', fields: { title: 'Developer', org: 'Lighthouse Data Systems' }, order: 0, ...src },
    { id: 'b0', parentId: 'h', section: 'experience', text: bullet, fields: {}, order: 0, ...src },
    { id: 's', parentId: null, section: 'skills', text: skills, fields: { title: 'Skills' }, order: 9, ...src },
  ];
  const accepts = (p: ContentItem[], text: string) =>
    verifyTailoring({ sections: [{ section: 'experience', items: [{ itemId: 'h', bullets: [{ sourceItemId: 'b0', text }] }] }], skills: [] }, p).issues.length === 0;
  const okta = pool('Integrated Okta single sign-on for internal tools', 'Okta, TypeScript');

  it.each([
    'Integrated single sign-on for internal tools as part of Okta',
    'Integrated single sign-on for internal tools within Okta',
    'Integrated single sign-on for internal tools, hired by Okta',
    'Integrated single sign-on for internal tools while working for Okta',
    'Integrated single sign-on for internal tools with the Okta engineers',
    'Integrated single sign-on for internal tools at the Okta HQ',
    'Integrated single sign-on for internal tools as an engineer for Okta',
    "Integrated single sign-on for internal tools as Okta's developer",
  ])('rejected: %s', (rw) => {
    expect(accepts(okta, rw)).toBe(false);
  });
  it.each([
    'Integrated single sign-on with Okta for internal tools',
    'Integrated Okta single sign-on for internal tools',
    'Integrated single sign-on through Okta for internal tools',
    'Integrated single sign-on for internal tools using Okta',
    'Integrated single sign-on for Okta single sign-on users in internal tools',
  ])('tool phrasing kept: %s', (rw) => {
    expect(accepts(okta, rw)).toBe(true);
  });
  it('the entry\'s own organisation may be the employer', () => {
    expect(accepts(okta, 'Integrated Okta single sign-on for internal tools at Lighthouse Data Systems')).toBe(true);
    expect(accepts(okta, 'Integrated Okta single sign-on for internal tools for the Lighthouse team')).toBe(true);
  });
  it('a generic tool stays a tool ("a React developer", "inside Kubernetes")', () => {
    const p = pool('Built the billing dashboard in React on Kubernetes', 'React, Kubernetes');
    expect(accepts(p, 'Built the billing dashboard in React as a React developer on Kubernetes')).toBe(true);
    expect(accepts(p, 'Built the billing dashboard in React, running inside Kubernetes')).toBe(true);
  });
  it.each(['at hooli', 'employed by initech', 'for initech corp', 'at wayne enterprises', 'within globex'])('lower-case unknown employer rejected: %s', (tail) => {
    expect(accepts(pool('Built the billing dashboard for the finance team', 'TypeScript'), `Built the billing dashboard for the finance team ${tail}`)).toBe(false);
  });
  it.each(['at scale', 'at a bank', 'at the finance team', 'for the finance team'])('ordinary words after a lead are kept: %s', (tail) => {
    expect(accepts(pool('Built the billing dashboard for the finance team', 'TypeScript'), `Built the billing dashboard ${tail}`)).toBe(true);
  });
});

// --- B2-G06 / G07 ---------------------------------------------------------------------------------

describe('B2-G06 sensitive open-ended topics and B2-G07 title format', () => {
  it.each(['Tell us about your home town.', 'Describe your cultural background.', 'Where do you currently live?', 'Describe your credit score.', 'Describe your religious beliefs.', 'Tell us about your move to Canada.'])(
    'not the AI: %s',
    (q) => {
      expect(classifyQuestion(q)).not.toBeNull();
    },
  );
  it.each(['Describe a project you are proud of.', 'How do you approach testing a new feature?', 'What would you bring to the team?'])('still the AI: %s', (q) => {
    expect(classifyQuestion(q)).toBeNull();
  });
  const job = fixtureJob();
  const prof = { ...defaultProfile(), relocation: { willing: true, locations: [] } };
  it.each(['Software Engineer II', 'Data Analyst III', 'Developer IV', 'Engineer V', 'Sr. Data Analyst', 'Jr. QA Engineer'])('title %j is kept', (title) => {
    expect(letterFraming({ ...job, title }, prof, 'x').opening).toContain(`the ${title} position`);
  });
  it.each(['I Engineer', 'Engineer I Am', 'Sr. I', 'Engineer VI Me', 'Acme Sr. Engineer', 'Engineer I.'])('title %j gets the generic wording', (title) => {
    expect(letterFraming({ ...job, title }, prof, 'x').opening).toContain('this position');
  });
  it('Sr./Jr. are leading abbreviations for titles only, not company names', () => {
    expect(letterFraming({ ...job, companyName: 'Sr. Acme' }, prof, 'x').salutation).toBe('Dear Hiring Manager,');
  });
});
