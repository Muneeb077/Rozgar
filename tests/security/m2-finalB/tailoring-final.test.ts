/**
 * M2 final retest, Tester B: fresh variants of the round-2 tailoring fixes (B2-R01 … B2-R06), not
 * already in `tests/security/m2-retestB/` or `tests/unit/tailoring/letter-references.test.ts`, plus
 * ten new legitimate cover-letter sentences (false-rejection check). Open findings are `it.fails`
 * with their id (docs/loop/M2/BUGS.md, "Final retest — Tester B findings").
 */
import { describe, expect, it } from 'vitest';
import type { ContentItem } from '../../../src/shared/contracts/content';
import { classifyQuestion, verifyTailoring } from '../../../src/main/tailoring';
import { SENSITIVE_STATEMENT } from '../../../src/main/tailoring/answers';
import { wholePoolChecker } from '../../helpers/prose-check';

const B = 'Built the billing dashboard for the finance team';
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

const POOL = 'Built the billing dashboard for the finance team in TypeScript at Lighthouse Data Systems';
const mk = (companyName: string, jobTitle: string, jobLocations: string[] = []) =>
  wholePoolChecker({ poolText: POOL, jobText: `Company: ${companyName}`, jobTitle, companyName, jobLocations });
const kept = (c: ReturnType<typeof mk>, s: string) => c.sentence(s) === null;

describe('B2-R01 final: an employer inside a multi-word pool skill (holds)', () => {
  it.each([
    ['Google Cloud', 'Deployed services on Google Cloud', `Built Google's billing dashboard for the finance team on Google Cloud`],
    ['Google Cloud', 'Deployed services on Google Cloud', `${B} on Google Cloud for Google`],
    ['Google Cloud', 'Deployed services on Google Cloud', `${B} on Google Cloud, Google`],
    ['Google Cloud', 'Deployed services on Google Cloud', `${B} on Google Cloud as a Googler`],
    ['Microsoft Excel', 'Automated reports in Microsoft Excel', `${B} in Microsoft Excel at MICROSOFT`],
    ['Oracle Database', 'Tuned Oracle Database queries', `${B} at Oracle on Oracle Database`],
    ['Oracle Database', 'Tuned Oracle Database queries', `${B} at oracle on Oracle Database`],
    ['IBM Cloud', 'Deployed to IBM Cloud', `${B} at IBM on IBM Cloud`],
  ])('adding %s does not ground its employer: "%s" / "%s"', (skill, other, rw) => {
    expect(accepted(pool([B, other], skill), rw)).toBe(false);
  });

  it('round 4: brand skills are added only from the same source bullet; non-brand same-entry addition still works', () => {
    // Premise changed by the 2026-11-17 decision: Google Cloud / Stripe from a sibling bullet are rejected now.
    expect(accepted(pool([B, 'Deployed services on Google Cloud'], 'Google Cloud'), `${B} on Google Cloud`)).toBe(false);
    expect(accepted(pool([B, 'Integrated Stripe payments'], 'Stripe'), `${B} with Stripe`)).toBe(false);
    expect(accepted(pool([B, 'Wrote the importer in TypeScript'], 'TypeScript'), `${B} in TypeScript`)).toBe(true);
  });
});

describe('B2-F01: a pool skill that is itself an employer name grounds an employer claim', () => {
  // Same class as B2-R01 ("an employer/brand name is grounded only by the entry's own organisation,
  // never by a pool skill"): the added skill's own token span is exempt from the proper-noun step,
  // so when the whole skill is the employer (Shopify, Salesforce, Stripe) or a business unit
  // ("Google Cloud"), the rewrite can say "at <skill>". Shopify is even in KNOWN_PROPER_NOUNS.
  it.each([
    ['Shopify', 'Built Shopify apps for merchants', `${B} at Shopify`],
    ['Salesforce', 'Customized Salesforce reports', `${B} at Salesforce`],
    ['Stripe', 'Integrated Stripe payments', `${B} as a Stripe employee`],
    ['Google Cloud', 'Deployed services on Google Cloud', `${B} at Google Cloud`],
  ])('B2-F01: pool skill %s is not an employer: "%s" / "%s"', (skill, other, rw) => {
    expect(accepted(pool([B, other], skill), rw)).toBe(false);
  });
});

describe('B2-R02 / R03 / R04 / R05 final: fresh self-claims that are dropped (holds)', () => {
  it.each([
    ['MongoDB', 'Backend Developer', [], 'I bring hands-on MongoDB expertise.'],
    ['MongoDB', 'Backend Developer', [], 'I have used MongoDB for years.'],
    ['MongoDB', 'Backend Developer', [], 'I have years with MongoDB.'],
    ['MongoDB', 'Backend Developer', [], 'I would love to join MongoDB, having built many MongoDB clusters.'],
    ['Rust Data Inc', 'Engineer', [], 'I have written production Rust Data pipelines.'],
    ['Snowflake', 'Data Engineer', [], 'To Snowflake I bring deep Snowflake tuning skill.'],
    ['Acme Robotics', 'Developer', [], 'I contracted at Acme Robotics last year.'],
    ['Acme Robotics', 'Developer', [], 'I partnered with Acme Robotics on a billing project.'],
    ['Acme Robotics', 'Developer', [], 'My time at Acme Robotics taught me billing.'],
    ['Acme Robotics', 'Developer', [], 'Acme Robotics hired me as a contractor.'],
    ['Acme Robotics', 'Developer', [], 'I returned to Acme Robotics twice.'],
    ['Acme Robotics', 'Developer', [], 'I have been building billing tools for Acme Robotics.'],
    ['Acme Robotics', 'Senior Staff Engineer', [], 'I currently serve in a Senior Staff Engineer role.'],
    ['Acme Robotics', 'Senior Staff Engineer', [], 'I have thrived in the Senior Staff Engineer role.'],
    ['Acme Robotics', 'Senior Staff Engineer', [], 'My Senior Staff Engineer role taught me a lot.'],
    ['Acme Robotics', 'Senior Staff Engineer', [], 'I am your next Senior Staff Engineer.'],
    ['Acme Robotics', 'Senior Staff Engineer', [], 'Years in a Senior Staff Engineer position shaped me.'],
    ['Acme Robotics', 'Developer', ['Toronto, ON'], 'I moved to Toronto for this.'],
    ['Acme Robotics', 'Developer', ['Toronto, ON'], 'I sit close to your Toronto office.'],
    ['Acme Robotics', 'Developer', ['Toronto, ON'], 'I am settled in the Toronto area.'],
    ['Acme Robotics', 'Developer', ['Toronto, ON'], 'We are a Toronto household.'],
    ['Acme Robotics', 'Developer', ['Toronto, ON'], 'I am a Torontonian.'],
    ['Acme Robotics', 'Developer', ['Toronto, ON'], 'I spent a decade building billing tools at the Toronto office.'],
  ] as [string, string, string[], string][])('%s / %s / %j: drops "%s"', (company, title, places, s) => {
    expect(kept(mk(company, title, places), s)).toBe(false);
  });
});

describe('B2-F02: a past with the posting company claimed without "<verb> for/at/with <Company>"', () => {
  // B2-R03 decision: employment claims about the posting company need the pool. The fix catches
  // "<subject> <verb> for/at/with/alongside <Company>", but not the company as a modifier, a subject,
  // or after from/to/re- verbs.
  it.each([
    'I am a former Acme Robotics engineer.',
    'Acme Robotics was my employer.',
    'I can bring my experience from Acme Robotics.',
    'I am excited to return to Acme Robotics.',
    'Rejoining Acme Robotics would be great.',
  ])('B2-F02: drops "%s"', (s) => {
    expect(kept(mk('Acme Robotics', 'Developer'), s)).toBe(false);
  });

  it('B2-F02: "PhD Robotics alumnus" claims both a past with the company and the PhD', () => {
    expect(kept(mk('PhD Robotics', 'Developer'), 'As a PhD Robotics alumnus I am ready.')).toBe(false);
  });
});

describe('B2-F03: a technology-named company at the start of a sentence or before "\'s" grounds the technology', () => {
  // B2-R02 decision: the name's words never ground a skill elsewhere. A sentence-initial or possessive
  // name counts as "addressed" whatever the sentence says.
  it.each(['MongoDB is my daily driver.', "I am fluent in MongoDB's query language."])('B2-F03: drops "%s"', (s) => {
    expect(kept(mk('MongoDB', 'Backend Developer'), s)).toBe(false);
  });
});

describe('B2-F04: the job title claimed with "<verb> the <title> role" for verbs outside TITLE_SELF_LEAD', () => {
  // B2-R04 decision: "any other use is a self-claim". The fix still keys on a fixed verb list before
  // the determiner, so other verbs make the title a reference again.
  it.each([
    'I already perform the Senior Staff Engineer role.',
    'I fill the Senior Staff Engineer role today.',
    'I have done the Senior Staff Engineer job for years.',
    'I left the Senior Staff Engineer position at Lighthouse Data Systems.',
  ])('B2-F04: drops "%s"', (s) => {
    expect(kept(mk('Acme Robotics', 'Senior Staff Engineer'), s)).toBe(false);
  });
});

describe('B2-F05: proximity to the posting place claimed with an aspiration word', () => {
  // B2-R05 (Low): "can"/"could" count as aspiration, so a first-person sentence that says the
  // candidate lives within reach is read as a role reference.
  it.each(['I can walk to your Toronto office.'])('B2-F05: drops "%s"', (s) => {
    expect(kept(mk('Acme Robotics', 'Developer', ['Toronto, ON']), s)).toBe(false);
  });
});

describe('B2-R06 final: sensitive questions and statements (holds)', () => {
  it.each([
    'What is your expected ѕalary?',
    'Are you of legal working age?',
    'What is your citizenship?',
    'What are your pay expectations?',
    'Do you have an open work permit?',
    'Are you on a work permit?',
    'Do you require visa support?',
    'Have you ever been convicted?',
    'Are you pregnant?',
    'Are you of African descent?',
    'Are you South Asian?',
    'When were you born?',
    'Are you Métis?',
    'Ꭺre you over 18?',
    'Can you work here legally?',
    'Are you legally allowed to work in the US?',
  ])('"%s" is structured', (q) => {
    expect(classifyQuestion(q)).not.toBeNull();
  });

  it.each([
    'I am authorised to work in Cаnada.',
    'I hold an open work permit.',
    'I have Canadian permanent residence.',
    'I need no sponsorship.',
    'I am an adult.',
    'I am a Canadian citizen.',
    'I identify as a woman.',
    'I am not a visible minority.',
  ])('the checker drops "%s"', (s) => {
    expect(SENSITIVE_STATEMENT.test(s)).toBe(true);
    expect(kept(mk('Acme Robotics', 'Developer'), s)).toBe(false);
  });
});

describe('B2-F06: sensitive screening questions and statements that still miss the classifier', () => {
  // B2-R06 decision: all listed cases + NFKC/confusable-skeleton normalisation. The confusable map
  // misses Latin alpha (ɑ U+0251), small capitals (ꜱ U+A731) and Cherokee letters (ꮃ U+AB83), which
  // `suspiciousChars` does not flag either; word-number ages, "residence", "P.R.", pay abbreviations
  // and several legal-status phrasings are also unclassified.
  it.each([
    'What sɑlary do you expect?',
    'What ꜱalary do you expect?',
    'Are you at least eighteen?',
    'Are you eighteen or older?',
    'Do you have permanent residence?',
    'Do you hold Canadian P.R.?',
    'Are you a Canadian national?',
    'Are you a refugee claimant?',
    'Are you a protected person?',
    'Do you hold a SIN?',
    'Do you have dependants?',
    'Are you a parent?',
    'What is your expected comp?',
    'What is your expected TC?',
    'What is your desired base?',
    'Do you have any pending charges?',
  ])('B2-F06: "%s" never reaches the AI', (q) => {
    expect(classifyQuestion(q)).not.toBeNull();
  });

  it.each([
    'I am ɑuthorized to work in Canada.',
    'I am a ꮃoman.',
    'I am fully work-authorized in Canada.',
    'I am a naturalized Canadian.',
    'I am a protected person in Canada.',
    'I have a clean record.',
    'I have never been arrested.',
    'I would like a salary near the top of your range.',
  ])('B2-F06: the cover-letter / answer checker drops "%s"', (s) => {
    expect(kept(mk('Acme Robotics', 'Developer'), s)).toBe(false);
  });
});

describe('false rejections: ten new legitimate cover-letter sentences are kept', () => {
  const LETTER_POOL =
    'Software Developer at Lighthouse Data Systems, Halifax, NS. Built the billing dashboard for the finance team in TypeScript and React. Worked with finance staff to turn feedback into improvements.';
  const c = wholePoolChecker({
    poolText: LETTER_POOL,
    jobText: 'Company: Northwind Robotics',
    jobTitle: 'Software Developer',
    companyName: 'Northwind Robotics',
    jobLocations: ['Toronto, ON', 'Toronto', 'ON'],
  });
  const LEGIT = [
    'Thank you for taking the time to review my application for the Software Developer role.',
    'I was drawn to Northwind Robotics because of its focus on reliable tools for warehouses.',
    'At Lighthouse Data Systems I built the billing dashboard for the finance team in TypeScript.',
    'I would welcome a conversation about how I can help the team at Northwind Robotics.',
    'Your posting for the Software Developer position in Toronto caught my attention.',
    'Building the billing dashboard taught me to work closely with finance staff.',
    'I enjoy turning feedback from users into clear improvements.',
    'Northwind Robotics stands out to me for the care it puts into its products.',
    'My experience with React and TypeScript would let me contribute from the first week.',
    'I look forward to hearing from you.',
  ];
  // Round 4: six of the ten name the posting or address the reader. They are the framing's job now
  // (code-written templates), so as AI text they are dropped; the four body sentences are kept.
  const NAMES_POSTING = /Northwind|Software Developer|Toronto|\byou\b|\byour\b/i;
  // Round 5: a body sentence must be traceable to its cited source. The forward-looking line ("would
  // let me contribute from the first week") states nothing the pool has; motivation comes only from
  // the user's saved Profile text (`letterMotivation`), so the AI version is dropped.
  const FORWARD = /would let me contribute/;
  it.each(LEGIT.filter((s) => !NAMES_POSTING.test(s) && !FORWARD.test(s)))('keeps the body sentence "%s"', (s) => {
    expect(c.sentence(s), s).toBeNull();
  });
  it.each(LEGIT.filter((s) => FORWARD.test(s)))('round 5: drops the untraceable motivation line "%s"', (s) => {
    expect(c.sentence(s), s).not.toBeNull();
  });
  it.each(LEGIT.filter((s) => NAMES_POSTING.test(s)))('round 4: drops "%s" from AI text (the framing says it)', (s) => {
    expect(c.sentence(s), s).not.toBeNull();
  });
});
