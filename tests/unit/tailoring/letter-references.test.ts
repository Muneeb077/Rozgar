/**
 * Fixer M2-E (round 2): the cover-letter checker's references to the company, the job title and the
 * posting's place (B2-R02 … B2-R05) and the sensitive-question classifier (B2-R06). The tightened
 * self-claim detection must still keep ordinary letter sentences.
 *
 * Round 4 (user decision 2026-11-17): the "legitimate letter sentences" below all name the posting's
 * company, title or place. That is now the job of the code-written letter framing (letter.ts); as AI
 * text each is dropped. The block is kept with the round-4 expectation; ordinary body sentences that
 * do not name the posting are still kept.
 *
 * Round 5: sentences are cited; these tests cite one bullet holding the whole pool text
 * (`wholePoolChecker`), the most permissive source.
 */
import { describe, expect, it } from 'vitest';
import { classifyQuestion } from '../../../src/main/tailoring';
import { SENSITIVE_STATEMENT } from '../../../src/main/tailoring/answers';
import { wholePoolChecker } from '../../helpers/prose-check';

const POOL = 'Software Developer at Lighthouse Data Systems, Halifax, NS. Built the billing dashboard for the finance team in TypeScript and React.';
const mk = (companyName: string, jobTitle = 'Software Developer', jobLocations: string[] = ['Toronto, ON', 'Toronto', 'ON']) =>
  wholePoolChecker({ poolText: POOL, jobText: `Company: ${companyName}`, jobTitle, companyName, jobLocations });
const kept = (c: ReturnType<typeof mk>, s: string) => c.sentence(s) === null;

describe('round 4: former role references in AI text are dropped (the framing has them)', () => {
  const c = mk('Northwind Robotics');
  it.each([
    "I'm excited to apply for the Software Developer role at Northwind Robotics.",
    'I am writing to apply for the Software Developer position at Northwind Robotics.',
    'I am interested in the Software Developer position at Northwind Robotics.',
    'I would welcome the chance to join Northwind Robotics.',
    'I would be glad to bring my TypeScript experience to Northwind Robotics.',
    'I look forward to working with the team at Northwind Robotics.',
    'I hope to contribute at Northwind Robotics.',
    'Thank you for considering my application to Northwind Robotics.',
    "Northwind Robotics's mission resonates with me.",
    'I admire how Northwind Robotics builds tools for its customers.',
    'I would love to join your Toronto office.',
    'The Toronto-based role at Northwind Robotics matches my work on the billing dashboard.',
    'My work on the billing dashboard in TypeScript fits the Software Developer role well.',
    'I believe my experience aligns with the needs of Northwind Robotics.',
    'I am applying for Software Developer because I enjoy building dashboards.',
    'Your team at Northwind Robotics builds the kind of tools I enjoy.',
    'I would be glad to work with Northwind Robotics in Toronto.',
    'I am excited about the position of Software Developer at Northwind Robotics.',
  ])('drops "%s"', (s) => {
    expect(kept(c, s), s).toBe(false);
  });

  it('the company is recognised with or without its legal form, and run together', () => {
    for (const s of ["I'm excited to apply to Northwind Robotics.", "I'm excited to apply to Northwind Robotics Inc.", 'I admire NorthwindRobotics.', 'I admire northwind.'])
      expect(kept(mk('Northwind Robotics Inc.'), s), s).toBe(false);
  });

  it('a company named after a technology: every mention in AI text is dropped (B2-F03 class closed)', () => {
    for (const s of ["I'm excited to apply to MongoDB.", "MongoDB's developer tools inspire me.", 'MongoDB is my daily driver.']) {
      expect(kept(mk('MongoDB'), s), s).toBe(false);
    }
  });

  it.each(['I built the billing dashboard for the finance team in TypeScript and React.'])('a body sentence that does not name the posting is kept: "%s"', (s) => {
    expect(kept(c, s)).toBe(true);
  });
  // Round 5: a motivation line the pool does not state is untraceable to any cited source; the
  // letter's motivation comes from the user's saved Profile text instead.
  it('round 5: an AI motivation line the pool does not state is dropped', () => {
    expect(kept(c, 'I enjoy turning feedback into clear improvements.')).toBe(false);
  });
});

describe('B2-R02 … B2-R05: further self-claims are dropped', () => {
  it.each([
    ['MongoDB', 'I have built several apps in MongoDB.'],
    ['MongoDB', 'My MongoDB work spans five projects.'],
    ['Swift Medical', 'I write Swift every day.'],
    ['Rust Data Inc', 'I have shipped Rust Data pipelines for years.'],
    ['Northwind Robotics', 'I contracted for Northwind Robotics last year.'],
    ['Northwind Robotics', 'Previously partnered with Northwind Robotics on billing.'],
    ['Northwind Robotics', 'I collaborated with Northwind Robotics on the billing dashboard.'],
    ['Northwind Robotics', 'I worked with the team at Northwind Robotics.'],
    ['Northwind Robotics', 'I was on my team at Northwind Robotics.'],
  ])('company %s: drops "%s"', (company, s) => {
    expect(kept(mk(company), s)).toBe(false);
  });

  it.each([
    'As the Senior Staff Engineer at Lighthouse Data Systems, I led the billing work.',
    'I thrived in the Senior Staff Engineer role at Lighthouse Data Systems.',
    'I have held the Senior Staff Engineer position before.',
    'I am a Senior Staff Engineer.',
  ])('title used about the candidate: drops "%s"', (s) => {
    expect(kept(mk('Northwind Robotics', 'Senior Staff Engineer'), s)).toBe(false);
  });

  it.each([
    'I currently work near your Toronto office.',
    'We are based in the Toronto area.',
    'My apartment is in Toronto.',
    'I am still in Toronto.',
  ])('place about the candidate: drops "%s"', (s) => {
    expect(kept(mk('Northwind Robotics'), s)).toBe(false);
  });
});

describe('B2-R06: classifier and statement checker', () => {
  it.each(['Why do you want to work at Northwind Robotics?', 'Describe a project you are proud of.', 'Which package managers do you use?', 'What is your experience with Kubernetes?', 'Tell us about a time you handled a production incident.'])(
    'open question stays open: "%s"',
    (q) => {
      expect(classifyQuestion(q)).toBeNull();
    },
  );

  it.each(['Are you at least 18 years of age?', 'Do you hold a valid passport?', 'Are you on an IEC working holiday permit?', 'Do you have kids?', 'What is your desired compensation package?'])(
    'sensitive question is structured: "%s"',
    (q) => {
      expect(classifyQuestion(q)).not.toBeNull();
    },
  );

  it('look-alike letters do not hide a statement', () => {
    expect(SENSITIVE_STATEMENT.test('I hold PR stаtus.')).toBe(true); // Cyrillic а
  });

  it.each([
    'I enjoy building billing dashboards in TypeScript.',
    'I reviewed every pull request for the billing dashboard.',
    'I want to pay close attention to the needs of the finance team.',
    'I am over the moon about this role.',
  ])('ordinary sentence is not a sensitive statement: "%s"', (s) => {
    expect(SENSITIVE_STATEMENT.test(s)).toBe(false);
  });
});
