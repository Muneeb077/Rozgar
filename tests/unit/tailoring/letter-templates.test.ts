/**
 * Fixer M2-F (round 3) wrote these as tests of the role-reference templates (`ROLE_TEMPLATES`).
 * Round 4 (user decision 2026-11-17) removed the templates: the posting's company, title and
 * location appear only in the code-written letter framing (letter.ts), and any AI sentence naming
 * them is dropped. The sentences below are kept as a corpus with the round-4 expectation:
 * - the round-3 "kept" sentences all name the posting (or address the reader), so as AI text they are
 *   dropped now; what they said is what the framing says (see letter-structure.test.ts);
 * - the round-3 "dropped" sentences stay dropped.
 * Retired: "every template documents an example" (no templates exist).
 */
import { describe, expect, it } from 'vitest';
import { wholePoolChecker } from '../../helpers/prose-check';

const POOL =
  'Software Developer at Lighthouse Data Systems, Halifax, NS. Built the billing dashboard for the finance team in TypeScript and React. Worked with finance staff to turn feedback into improvements.';
const mk = (jobTitle = 'Software Developer', companyName = 'Northwind Robotics', kind: 'letter' | 'answer' = 'letter') =>
  wholePoolChecker({ poolText: POOL, jobText: `Company: ${companyName}`, jobTitle, companyName, jobLocations: ['Toronto, ON', 'Toronto', 'ON'], kind });
const kept = (c: ReturnType<typeof mk>, s: string) => c.sentence(s) === null;

/** Round-3 "kept" sentences: each names the posting's company, title or place, or addresses the reader. */
const FORMER_KEPT = [
  'I am writing to express my interest in the Software Developer role at Northwind Robotics.',
  'I would be thrilled to join Northwind Robotics as a Software Developer.',
  "Northwind Robotics's work on warehouse automation inspires me.",
  "I am eager to contribute to Northwind Robotics's mission of building reliable warehouse tools.",
  'Thank you for your time and consideration.',
  'I would welcome the opportunity to discuss how my experience fits the Software Developer position.',
  'The Software Developer role in Toronto is an exciting next step for me.',
  'I am keen to help Northwind Robotics build reliable tools for its customers.',
  'Northwind Robotics builds products that warehouse teams rely on every day.',
  'I would love to bring my React and TypeScript experience to your Toronto office.',
  'Working with the team at Northwind Robotics would let me keep building tools that people rely on.',
  'My work on the billing dashboard has prepared me well for the Software Developer role.',
  'I am excited by the products Northwind Robotics is building.',
  'Please consider me for the Software Developer position in Toronto.',
  'Your Toronto office sounds like a great place to grow.',
  'I am excited to apply for the Software Developer role at Northwind Robotics.',
  'I am interested in the Software Developer position.',
  'Thank you for considering my application to Northwind Robotics.',
  'Please consider me for the Software Developer position.',
  'I would welcome the chance to join Northwind Robotics.',
  'I would love to join Northwind Robotics as a Software Developer.',
  'I hope to contribute at Northwind Robotics.',
  'I look forward to working with the team at Northwind Robotics.',
  'I would be glad to bring my TypeScript experience to Northwind Robotics.',
  'I am keen to help Northwind Robotics build reliable tools.',
  'I admire how Northwind Robotics builds tools for its customers.',
  'I was drawn to Northwind Robotics because of its focus on reliable tools.',
  'Northwind Robotics stands out to me for its focus on reliable tools.',
  "Northwind Robotics's mission resonates with me.",
  'I believe my experience aligns with the needs of Northwind Robotics.',
  'My work on the billing dashboard fits the Software Developer role.',
  'The Software Developer role at Northwind Robotics matches my work on the billing dashboard.',
  'This position in Toronto fits my work on the billing dashboard.',
  'I am excited to apply for the Toronto-based role.',
  'I would be glad to join your Toronto office.',
  'I am applying for the Software Developer position in Toronto.',
  'The position is based in Toronto.',
  'I want to work at Northwind Robotics because I enjoy building dashboards.',
];

describe('round 4: AI text that names the posting or addresses the reader is dropped (the framing says it)', () => {
  it.each(FORMER_KEPT)('letter body drops "%s"', (s) => {
    expect(kept(mk(), s)).toBe(false);
  });
  it.each(FORMER_KEPT.filter((s) => /Northwind|Software Developer|Toronto/.test(s)))('answer drops "%s" (names the posting)', (s) => {
    expect(kept(mk('Software Developer', 'Northwind Robotics', 'answer'), s)).toBe(false);
  });
});

describe('default-deny: posting words in AI text stay dropped', () => {
  it.each([
    'I had the chance to join Northwind Robotics.',
    'I would love to join Northwind Robotics again.',
    'I used to work for Northwind Robotics.',
    'Working at Northwind Robotics taught me billing.',
    'Joining Northwind Robotics was the best decision I made.',
    'I worked at your Toronto office.',
    "Northwind Robotics's engineers trained me.",
    'Northwind Robotics is my current employer.',
    'I spent years with the team at Northwind Robotics.',
    'I got the opportunity to work with Northwind Robotics.',
    'I can drive to your Toronto office in minutes.',
    'I bring my experience from Northwind Robotics.',
    'I would be glad to bring my skills back to Northwind Robotics.',
    'The team at Northwind Robotics hired me.',
    'I admire how Northwind Robotics trained me.',
    'I admire how Northwind Robotics pays me.',
    'I applied for the Software Developer role at Northwind Robotics and was hired.',
    'I would love to join Northwind Robotics, where I worked for years.',
    'I would love to join your Toronto office, which is close to where I live.',
    'I would be glad to join your Toronto office, where I have family.',
  ])('company / place: drops "%s"', (s) => {
    expect(kept(mk(), s)).toBe(false);
  });

  it.each([
    'I already hold the Senior Staff Engineer role at Lighthouse Data Systems.',
    'The Senior Staff Engineer role is one I held for years.',
    'I was promoted to the Senior Staff Engineer position.',
    'I perform the Senior Staff Engineer job every day.',
  ])('title: drops "%s"', (s) => {
    expect(kept(mk('Senior Staff Engineer'), s)).toBe(false);
  });

  it('no exceptions: a posting phrase that is also in the pool is still dropped from AI text', () => {
    // Round 3 let the pool ground it; round 4 has no exceptions (the pool would otherwise ground "I live in Toronto" for a UofT graduate).
    expect(kept(mk('Software Developer', 'Lighthouse Data Systems'), 'I built the billing dashboard at Lighthouse Data Systems.')).toBe(false);
    expect(kept(mk('Software Developer'), 'As a Software Developer I built the billing dashboard.')).toBe(false);
    // The same sentences pass when the posting is someone else's.
    expect(kept(mk('Data Analyst', 'Acme'), 'I built the billing dashboard at Lighthouse Data Systems.')).toBe(true);
    expect(kept(mk('Data Analyst', 'Acme'), 'As a Software Developer I built the billing dashboard.')).toBe(true);
  });
});
