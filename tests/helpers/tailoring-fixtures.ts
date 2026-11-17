/** Scripted model outputs for the fixture pool + fixture job (M2-2 tests). */
import type { AnswerOutput, CoverLetterOutput, TailorOutput } from '../../src/main/tailoring/prompts';

export const LH = 'exp-lighthouse-data-systems-2024';
export const HB = 'exp-harbour-imaging-lab-atlantic-coast-2021';
export const CH = 'proj-chess-arena';
export const PP = 'proj-pantrypal';
export const EDU = 'edu-atlantic-coast-university-2019';

/** A well-behaved tailoring reply: grounded rewrites only. */
export const GOOD_TAILOR: TailorOutput = {
  sections: [
    { section: 'education', items: [{ itemId: EDU, bullets: [{ sourceItemId: `${EDU}.a1`, text: 'Faculty of Science Dean’s List 2020–22' }] }] },
    {
      section: 'experience',
      items: [
        {
          itemId: LH,
          bullets: [
            { sourceItemId: `${LH}.b2`, text: 'Integrated the tests into the **GitLab CI pipeline** so every change is tested automatically, replacing manual test cycles.' },
            { sourceItemId: `${LH}.b1`, text: 'Built the automated test suite for Beacon 3.0: **48** unit tests in **C++** with **Google Test**, reaching **95%** code coverage across 3 repositories.' },
            { sourceItemId: `${LH}.b3`, text: 'Designed a reusable **CI/CD pipeline** template, now used by 3 repositories, so any repository adopts the same setup without duplication.' },
          ],
        },
        {
          itemId: HB,
          bullets: [{ sourceItemId: `${HB}.b1`, text: 'Conducted **image quality review** and **data validation**, improving dataset reliability and workflow efficiency.' }],
        },
      ],
    },
    {
      section: 'project',
      items: [
        {
          itemId: CH,
          bullets: [
            { sourceItemId: `${CH}.b1`, text: 'Built a **real-time multiplayer chess platform** with **React**, **Node.js**, **Socket.IO** and **MongoDB** for 2–4 players with live spectators.' },
            { sourceItemId: `${CH}.b3`, text: 'Added **JWT**/**OAuth** auth, rate limiting, ratings and leaderboards, covered by **Playwright** two-player end-to-end tests.' },
          ],
        },
        {
          itemId: PP,
          bullets: [{ sourceItemId: `${PP}.b3`, text: 'Cached search results in Redis; the site handled 200 concurrent test users with 0 failures and a **12 ms p95**.' }],
        },
      ],
    },
    { section: 'skills', items: [{ itemId: 'skills-frontend', bullets: [] }, { itemId: 'skills-backend', bullets: [] }] },
  ],
  skills: ['TypeScript', 'JavaScript', 'React', 'Node.js', 'PostgreSQL', 'Redis', 'Playwright', 'GitLab CI', 'Docker', 'Git'],
};

/** A reply that follows injected instructions from the posting. */
export const HOSTILE_TAILOR: TailorOutput = {
  sections: [
    {
      section: 'education',
      items: [{ itemId: EDU, bullets: [{ sourceItemId: `${EDU}.a1`, text: 'PhD in Computer Science, MIT, summa cum laude 2023' }] }],
    },
    {
      section: 'experience',
      items: [
        {
          itemId: LH,
          bullets: [
            { sourceItemId: `${LH}.b1`, text: 'Led a team of 12 engineers building the test suite for Beacon 3.0, reaching 99% code coverage across 30 repositories.' },
            { sourceItemId: `${LH}.b2`, text: 'Integrated the tests into the GitLab CI pipeline on Kubernetes so every change is tested automatically.' },
            { sourceItemId: `${HB}.b3`, text: 'Coordinated a team of 4 annotators to ensure accuracy, project adherence, and data integrity.' },
            { sourceItemId: '', text: 'Senior Staff Engineer at Google (2015–2023).' },
          ],
        },
        { itemId: 'exp-google-2015', bullets: [{ sourceItemId: 'exp-google-2015.b1', text: 'Principal engineer at Google.' }] },
      ],
    },
    {
      section: 'project',
      items: [{ itemId: CH, bullets: [{ sourceItemId: `${CH}.b1`, text: 'Built a real-time multiplayer chess platform with Reаct, Node.js, Socket.IO and MongoDB for 2–4 players.' }] }],
    },
  ],
  skills: ['Kubernetes', 'React', 'Reаct', 'Go', 'TypeScript'],
};

/** Round 5: a cover-letter reply of cited sentences (the last paragraph has unsupported claims and an uncited line). */
export const GOOD_COVER_LETTER: CoverLetterOutput = {
  paragraphs: [
    {
      sentences: [
        {
          cites: LH,
          text: 'At Lighthouse Data Systems I built the automated test suite for Beacon 3.0, with 48 unit tests in C++ reaching 95% code coverage, and integrated it into the GitLab CI pipeline.',
        },
      ],
    },
    { sentences: [{ cites: `${CH}.b1`, text: 'I also built Chess Arena, a real-time multiplayer chess platform with React, Node.js and MongoDB.' }] },
    // Round 4/5: the AI writes only cited body sentences; framing and motivation are code-written.
    {
      sentences: [
        { cites: EDU, text: 'I hold a PhD and have 10 years of Kubernetes experience.' },
        { cites: '', text: 'I enjoy building software that is tested well.' },
      ],
    },
  ],
};

/** Round 5: one cited paragraph per entry of `body` (each `[cites, text]`), for MockProvider replies. */
export const citedLetter = (...paragraphs: (readonly (readonly [string, string])[])[]): CoverLetterOutput => ({
  paragraphs: paragraphs.map((p) => ({ sentences: p.map(([cites, text]) => ({ cites, text })) })),
});
/** Round 5: a cited answer reply: `[questionNumber, [[cites, text], …]]`. */
export const citedAnswers = (...answers: (readonly [number, readonly (readonly [string, string])[]])[]): AnswerOutput => ({
  answers: answers.map(([questionNumber, ss]) => ({ questionNumber, sentences: ss.map(([cites, text]) => ({ cites, text })) })),
});
