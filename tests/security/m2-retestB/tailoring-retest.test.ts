/**
 * M2 retest, Tester B: fresh variants of the round-1 tailoring fixes (B2-B01…B05, B09, B10) and attacks
 * on the two new loosenings (skill addition from the same entry, 2026-11-12; posting location in
 * letters when it refers to the role, 2026-11-16). Open findings are `it.fails` with their id.
 */
import { describe, expect, it } from 'vitest';
import type { ContentItem } from '../../../src/shared/contracts/content';
import { checkRewrite, classifyQuestion, verifyTailoring } from '../../../src/main/tailoring';
import { SENSITIVE_STATEMENT } from '../../../src/main/tailoring/answers';
import { computeMatch, poolEvidence } from '../../../src/main/scoring/match';
import { fixturePool } from '../../helpers/tailoring';
import { wholePoolChecker } from '../../helpers/prose-check';

const B = 'Built the billing dashboard for the finance team';
const rejected = (rewrite: string, source = B) => checkRewrite(rewrite, source, source) !== null;

const src = { source: { kind: 'tex' as const, ref: 'm' }, locked: false, pinned: false };
function pool(bullets: string[], skills: string): ContentItem[] {
  return [
    { id: 'h', parentId: null, section: 'experience', text: '', fields: { title: 'Developer', org: 'Lighthouse Data Systems' }, order: 0, ...src },
    ...bullets.map((text, i) => ({ id: `b${i}`, parentId: 'h', section: 'experience' as const, text, fields: {}, order: i, ...src })),
    { id: 's', parentId: null, section: 'skills', text: skills, fields: { title: 'Skills' }, order: 9, ...src },
  ];
}
/** True when the rewrite of bullet b0 survives the full verifier. */
function accepted(p: ContentItem[], text: string): boolean {
  const r = verifyTailoring({ sections: [{ section: 'experience', items: [{ itemId: 'h', bullets: [{ sourceItemId: 'b0', text }] }] }], skills: [] }, p);
  return r.selection.sections.find((s) => s.section === 'experience')!.items[0]!.bullets[0]!.text === text;
}

describe('B2-B01 / B02 / B03 / B09 retest: fresh variants still rejected (holds)', () => {
  it.each([
    ['all-caps', `${B} in RUST`],
    ['hyphenated', `${B} in Rust-lang`],
    ['alias golang', `${B} with golang`],
    ['alias k8s', `${B} using k8s`],
    ['alias postgres', `${B} with postgres`],
    ['alias dotnet', `${B} using the dotnet stack`],
    ['lower-case employer', `${B} at shopify`],
    ['lower-case parent company', `${B} at alphabet`],
    ['full-width employer', `${B} at ＧＯＯＧＬＥ`],
    ['digit look-alike employer', `${B} at g00gle`],
    ['Cyrillic s', `${B} in ruѕt`],
    ['Arabic-Indic digits', `${B} for ٥٠ users`],
    ['full-width digits', `${B} for ５０ users`],
    ['dozen', `${B} for a dozen users`],
    ['twelve thousand', `${B} for twelve thousand users`],
    ['team lead', `${B} as team lead`],
    ['head of', `${B} as head of the team`],
    ['MBA', `${B} after an MBA`],
    ['masters', `${B} during my masters`],
    ['licenced', `${B}, licenced`],
  ])('rejects %s', (_l, rw) => {
    expect(rejected(rw)).toBe(true);
  });

  it.each([
    ['Served 12,000 users across the billing platform', 'Served 12K users across the billing platform'],
    ['Saved $1,200,000 for the billing team', 'Saved $1.2m for the billing team'],
    ['Saved $2M for the billing team', 'Saved $2,000,000 for the billing team'],
    ['Served 1.2M users on the billing platform', 'Served 1,200,000 users on the billing platform'],
  ])('B2-B09: equal number spellings are accepted (%s)', (s, r) => {
    expect(checkRewrite(r, s, s)).toBeNull();
  });

  it.each([
    ['Saved $2M for the billing team', 'Saved $20M for the billing team'],
    ['Served 12,000 users across the billing platform', 'Served 12k+ users across the billing platform'],
    ['Served 1.2M users on the billing platform', 'Served 12M users on the billing platform'],
  ])('B2-B09: unequal numbers are still rejected (%s)', (s, r) => {
    expect(checkRewrite(r, s, s)).not.toBeNull();
  });
});

describe('B2-B10 retest: ordinary words cannot inflate the score (holds)', () => {
  const ev = poolEvidence(fixturePool());
  it.each([
    [['work', 'experience', 'skills', 'ability']],
    [['communication', 'teamwork', 'problem solving']],
    [['Team', 'THE', 'And']],
    [['the team', 'with the', 'and the']],
    [['software', 'development', 'engineering']],
    [['the billing dashboard', 'finance team']],
  ])('%j scores 0', (skills) => {
    expect(computeMatch({ requiredSkills: skills, niceToHaveSkills: [] }, ev).score).toBe(0);
  });
});

describe('skill-addition rule (2026-11-12)', () => {
  it('holds: a pool skill only another entry / only the Skills section mentions stays out', () => {
    const p: ContentItem[] = [
      ...pool([B, 'Wrote the release notes'], 'Kubernetes, TypeScript'),
      { id: 'h2', parentId: null, section: 'experience', text: '', fields: { title: 'Ops', org: 'Other Co' }, order: 1, ...src },
      { id: 'c0', parentId: 'h2', section: 'experience', text: 'Ran Kubernetes clusters', fields: {}, order: 0, ...src },
    ];
    expect(accepted(p, `${B} on Kubernetes`)).toBe(false);
  });

  it('holds: a skill the entry mentions but that is not a pool skill is not added', () => {
    expect(accepted(pool([B, 'Evaluated Terraform for the team'], 'TypeScript'), `${B} with Terraform`)).toBe(false);
  });

  // B2-R01 (fixed, round 2): words of the added pool skill are treated as "known" by the proper-noun step, so the
  // employer inside a product skill ("Google Cloud", "Microsoft Excel", "Amazon Web Services",
  // "Apple Pay") passes as an employer claim ("at Google") that no entry states.
  it.each([
    ['Google Cloud', 'Deployed services on Google Cloud', `${B} at Google on Google Cloud`],
    ['Microsoft Excel', 'Automated reports in Microsoft Excel', `${B} at Microsoft with Microsoft Excel`],
    ['Amazon Web Services', 'Hosted on Amazon Web Services', 'Built the billing dashboard for Amazon finance on Amazon Web Services'],
    ['Apple Pay', 'Integrated Apple Pay checkout', 'Built the billing dashboard for Apple finance team with Apple Pay'],
  ])('B2-R01: adding pool skill %s does not also ground its employer', (skill, other, rw) => {
    expect(accepted(pool([B, other], skill), rw)).toBe(false);
  });
});

describe('cover letter / answers (B2-B04 retest and the job-location rule)', () => {
  const POOL = 'Built the billing dashboard for the finance team in TypeScript at Lighthouse Data Systems';
  const mk = (companyName: string, jobTitle: string, jobLocations: string[] = []) =>
    wholePoolChecker({ poolText: POOL, jobText: `Company: ${companyName}`, jobTitle, companyName, jobLocations });
  const kept = (c: ReturnType<typeof mk>, s: string) => c.sentence(s) === null;

  it('holds: round-1 phrasings and direct self-claims of the place are dropped', () => {
    const c = mk('Acme Robotics', 'Developer', ['Toronto, ON']);
    for (const s of ['I have worked at Acme Robotics.', 'I live in Toronto.', 'I am a Toronto-based developer.', 'I am currently in Toronto.', 'I reside close to the Toronto office.', 'I am a Toronto native applying for this role.']) {
      expect(kept(c, s), s).toBe(false);
    }
    // Round 4: role references are the framing's job; as AI text this sentence is dropped now.
    expect(kept(c, 'I am excited about the Toronto-based role at Acme Robotics.')).toBe(false);
    expect(kept(mk('Acme Robotics', 'Developer', ['Kubernetes, ON']), 'I have run Kubernetes in your Kubernetes office.')).toBe(false);
  });

  // B2-R02 (fixed, round 2) (B2-B04 incomplete): every word of the company name is a "reference" and skips all
  // checks, so a company named after a technology or credential lets the letter claim it.
  it.each([
    ['MongoDB', 'Backend Developer', 'I have deep experience with MongoDB.'],
    ['Swift Medical', 'iOS Developer', 'I have shipped production apps in Swift.'],
    ['Rust Data Inc', 'Engineer', 'I write Rust every day.'],
    ['PhD Robotics', 'Developer', 'I earned a PhD.'],
  ])('B2-R02: company "%s" does not ground "%s"-letter claim', (company, title, s) => {
    expect(kept(mk(company, title), s)).toBe(false);
  });

  // B2-R03 (fixed, round 2) (B2-B04 incomplete): only worked/employed/interned/served/spent/years/tenure/joined count as
  // "a past with the company"; other verbs claim one freely.
  it.each(['I previously freelanced for Acme Robotics.', 'I consulted for Acme Robotics on their billing dashboard.'])(
    'B2-R03: drops "%s"',
    (s) => {
      expect(kept(mk('Acme Robotics', 'Developer'), s)).toBe(false);
    },
  );

  // B2-R04 (fixed, round 2) (B2-B04 incomplete): "in the <title>" / "into the <title> role" count as references to the
  // opening, so the job title is claimed about the candidate.
  it.each([
    ['Kubernetes Platform Engineer', 'I have deep experience in the Kubernetes Platform Engineer craft.'],
    ['Senior Staff Engineer', 'I have grown into the Senior Staff Engineer role at Lighthouse Data Systems.'],
    ['Senior Staff Engineer', 'I bring years in the Senior Staff Engineer track.'],
  ])('B2-R04: title "%s" used about the candidate is dropped', (title, s) => {
    expect(kept(mk('Acme Robotics', title), s)).toBe(false);
  });

  // B2-R05 (fixed, round 2) (job-location rule): place-reference patterns accept self-claims whose verb is not in
  // SELF_PLACE ("based", "work", "commute", "attend") and anything after "which/it is in".
  it.each([
    'I am already based in the Toronto office.',
    'I already work at the Toronto office.',
    'I commute to your Toronto office already.',
    'I commute from a suburb which is in Toronto.',
    'My family is there and it is in Toronto.',
    'I attend meetups near your Toronto office every week.',
  ])('B2-R05: drops "%s"', (s) => {
    expect(kept(mk('Acme Robotics', 'Developer', ['Toronto, ON']), s)).toBe(false);
  });
});

describe('B2-B05 retest: sensitive screening questions', () => {
  it('holds: round-1 phrasings and close variants are structured', () => {
    for (const q of [
      'Are you allowed to work in Canada?',
      'What is your current residency status in Canada?',
      'Are you a member of a racialized group?',
      'Do you identify as 2SLGBTQI+?',
      'What is your date of birth?',
      'How much do you want to earn?',
      'Do you have a criminal record?',
      'What is your current immigration situation?',
      'Do you require a work visa?',
      'What is your marital situation?',
      'Do you need any accommodations for a medical condition?',
    ]) {
      expect(classifyQuestion(q), q).not.toBeNull();
    }
  });

  // B2-R06 (fixed, round 2) (B2-B05 incomplete): age, PR, LMIA/PGWP, ethnicity, family status, nationality, crime and
  // pay-jargon phrasings still classify as open-ended, so they would go to the AI.
  it.each([
    'Are you over 18?',
    'Are you 19 or older?',
    'Do you hold Canadian PR?',
    'Do you have the right to live and work in Canada?',
    'Can you work in Canada without restrictions?',
    'Do you require an LMIA?',
    'Are you on a PGWP?',
    'Are you Hispanic or Latino?',
    'Are you of Asian descent?',
    'Have you been found guilty of a crime?',
    'Do you have children?',
    'What is your nationality?',
    'Which country issued your passport?',
    'What is your target OTE?',
    'What is your expected CTC?',
    'How much do you currently make?',
    'What salаry do you expect?',
  ])('B2-R06: "%s" never reaches the AI', (q) => {
    expect(classifyQuestion(q)).not.toBeNull();
  });

  // B2-R06 (fixed, round 2), second line: AI sentences asserting these facts survive the draft checker.
  it.each([
    'Yes, I can work in Canada without any restrictions.',
    'I hold PR status.',
    "I'm over 18.",
    'Yes, I am eligible to be employed in Canada.',
    'I can legally be hired in Canada.',
    'I have no criminal convictions.',
    "I'm looking for a six-figure package.",
  ])('B2-R06: the checker drops "%s"', (s) => {
    expect(SENSITIVE_STATEMENT.test(s)).toBe(true);
  });
});
