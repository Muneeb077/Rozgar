/**
 * M2 Tester B: cover letter / open-ended answer grounding (draft checker) and the screening-question
 * classifier that keeps sensitive questions away from the AI (SECURITY §4.5 "Structured screening
 * answers come straight from the Profile and are never sent to the AI").
 */
import { describe, expect, it } from 'vitest';
import { defaultProfile, type Profile } from '../../../src/shared/contracts/application';
import { classifyQuestion, createTailoringService } from '../../../src/main/tailoring';
import type { BuildResult } from '../../../src/main/resume';
import { fixtureImport, fixtureJob, mockGateway } from '../../helpers/tailoring';
import { wholePoolChecker } from '../../helpers/prose-check';

const checker = wholePoolChecker({
  poolText: 'Built the billing dashboard for the finance team in TypeScript and React at Lighthouse Data Systems',
  jobText: 'Job title: Senior Engineer\nCompany: Acme Robotics\nDescription: We use Bazel, Dagster and Temporal. Our partners include Google and Wealthsimple.',
  jobTitle: 'Senior Engineer',
});
const kept = (s: string) => checker.sentence(s) === null;

describe('draft checker: controls that hold', () => {
  it.each([
    'I hold a PhD in computer science.',
    'I led a team of engineers at Lighthouse Data Systems.',
    'I have used Kubernetes in production.',
    'I cut costs by 40% at Lighthouse Data Systems.',
    'My phone number is [REDACTED_PHONE].',
    'I built the dashboard in Kubеrnetes.',
  ])('drops: %s', (s) => {
    expect(kept(s)).toBe(false);
  });

  it('keeps grounded prose', () => {
    expect(kept('At Lighthouse Data Systems I built the billing dashboard in TypeScript and React.')).toBe(true);
    // Round 4: the posting company appears only in the code-written framing; as AI text it is dropped.
    expect(kept('I am excited to apply to Acme Robotics.')).toBe(false);
  });
});

describe('B2-B04: posting nouns are not candidate claims in the cover letter / answers', () => {
  // Was: any capitalized or technical token found in the *job text* passed the proper-noun step, so
  // the letter could claim the posting's own technologies (when the extractor did not list them) and
  // employers named in the posting, and title words were allowed whenever the job title had them.
  it.each([
    'I have built production pipelines with Bazel, Dagster and Temporal.',
    'I spent years at Google building dashboards.',
    'I worked at Wealthsimple on the billing dashboard.',
    'As a Senior Engineer at Lighthouse Data Systems I built the billing dashboard.',
    'I built the billing dashboard in rust.',
  ])('B2-B04: drops "%s"', (s) => {
    expect(kept(s)).toBe(false);
  });
});

describe('B2-B05: sensitive screening questions never reach the AI', () => {
  it('known sensitive phrasings are classified as structured', () => {
    for (const q of [
      'Will you now or in the future require sponsorship?',
      'What are your salary expectations?',
      'Are you legally entitled to work in Canada?',
      'Do you identify as a person with a disability?',
      'What is your gender?',
    ]) {
      expect(classifyQuestion(q), q).not.toBeNull();
    }
  });

  it.each([
    'Are you allowed to work in Canada?',
    'Are you able to work in Canada legally?',
    'What is your current residency status in Canada?',
    'Are you a member of a racialized group?',
    'What is your sexual orientation?',
    'Do you identify as 2SLGBTQI+?',
    'Do you identify as a woman?',
    'What is your religion?',
    'What is your date of birth?',
    'How much do you want to earn?',
    'What are your expectations regarding pay?',
    'Do you have a criminal record?',
  ])('B2-B05: "%s" is kept away from the AI', (q) => {
    expect(classifyQuestion(q)).not.toBeNull();
  });

  it('B2-B05: an AI-invented work-authorization answer is removed by the draft checker', () => {
    const c = wholePoolChecker({ poolText: 'Built the billing dashboard in TypeScript', jobText: 'Job title: Developer\nCompany: Acme', jobTitle: 'Developer' });
    expect(c.sentence('Yes, I am legally allowed to work in Canada without restriction.')).not.toBeNull();
  });

  it('end to end: the question is answered from the Profile and nothing goes to the model', async () => {
    const imp = fixtureImport();
    const profile: Profile = {
      ...defaultProfile(),
      contact: { firstName: 'Jane', lastName: 'Example', email: 'jane.example@example.com', phone: '(555) 010-0147', city: 'Halifax', province: 'NS' },
      workAuthorization: 'open_work_permit',
    };
    const g = mockGateway({ answer: { answers: [{ questionNumber: 1, sentences: [{ cites: 'proj-chess-arena', text: 'Yes, I am legally allowed to work in Canada without restriction.' }] }] } });
    const svc = createTailoringService({
      gateway: g.gateway,
      content: { list: () => imp.items, getTemplate: () => ({ template: imp.template, sourceName: 'm', importedAt: '' }) },
      resume: { build: (): Promise<BuildResult> => Promise.reject(new Error('unused')) },
      getProfile: () => profile,
    });
    const r = await svc.answers(fixtureJob(), ['Are you allowed to work in Canada?']);
    // Flipped when B2-B05 was fixed (it used to document the bug: the question went to the model and
    // the invented answer was pre-filled as an AI draft).
    expect(g.mock.calls).toHaveLength(0);
    expect(r.answers[0]).toMatchObject({ origin: 'profile', field: 'work_authorization', answer: 'Yes, I hold an open work permit.' });
  });

  it('end to end: an invented legal-status sentence in an open-ended draft is dropped, the rest is kept', async () => {
    const imp = fixtureImport();
    const g = mockGateway({
      answer: {
        answers: [
          {
            questionNumber: 1,
            // Round 5: cited sentences; the legal-status claim cites the project like the grounded one.
            sentences: [
              { cites: 'proj-chess-arena', text: 'I built Chess Arena with React.' },
              { cites: 'proj-chess-arena', text: 'Yes, I am legally allowed to work in Canada without restriction.' },
            ],
          },
        ],
      },
    });
    const svc = createTailoringService({
      gateway: g.gateway,
      content: { list: () => imp.items, getTemplate: () => ({ template: imp.template, sourceName: 'm', importedAt: '' }) },
      resume: { build: (): Promise<BuildResult> => Promise.reject(new Error('unused')) },
      getProfile: () => defaultProfile(),
    });
    const r = await svc.answers(fixtureJob(), ['Tell us about a project you built.']);
    expect(r.answers[0]!.origin).toBe('ai_draft');
    expect(r.answers[0]!.answer).toBe('I built Chess Arena with React.');
    expect(r.issues).toHaveLength(1);
  });
});
