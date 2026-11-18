/**
 * M3-0a (B2-11): `applications.prepare` captures the posting's screening questions first
 * (`questionsFor`), stores them with the draft, drafts answers (Profile / saved answers first; the AI
 * only for allow-listed open-ended free-text questions, cited), and never sends a sensitive question
 * to the AI (asserted on the MockProvider's calls). Real encrypted DB, real tailoring service, real
 * hardened HttpClient over recorded fixtures.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Profile } from '../../../src/shared/contracts';
import { PreparedApplicationSchema, defaultProfile } from '../../../src/shared/contracts';
import { createQuestionRepo, type QuestionRepo } from '../../../src/main/applications/questions-repo';
import type { MockCall } from '../../../src/main/llm/mock';
import { createQuestionFetcher } from '../../../src/main/sources/questions';
import { createTailoringService } from '../../../src/main/tailoring';
import { setup, type Ctx } from '../m2/helpers';
import { FIXTURE_SCORE, fixtureImport, mockGateway } from '../../helpers/tailoring';
import { CH, citedAnswers, GOOD_COVER_LETTER, GOOD_TAILOR, LH } from '../../helpers/tailoring-fixtures';
import { POSTINGS, QUESTION_ROUTES, questionClient } from '../../helpers/questions';
import type { FakeRoute } from '../../helpers/fake-transport';
import { MINIMAL_PDF } from '../../helpers/apply-fixtures';

const imp = fixtureImport();

/** Sensitive questions in the fixtures: they must never appear in any AI request. */
const SENSITIVE = [
  'Are you legally eligible to work for any employer in Canada?',
  'What are your salary expectations?',
  'Where are you located?',
  'I identify my ethnicity as',
  'I identify my gender as',
  'I identify my sexual orientation as',
  'I have a disability',
  'I am neurodivergent',
  'Are you legally eligible to work in Canada?',
  'What is the location where you permanently reside?',
  'what are your pronouns',
  'Are you legally eligible to work full time in Canada without sponsorship?',
  'Please indicate your current Province of Residence',
  'What is your desired salary?',
  'Will you now or in the future require sponsorship',
  'compensation expectations',
  'Will you consent to a background check?',
  'veteran of the armed forces',
  'What gender do you identify as?',
];

const ANSWER_SENTENCES = [
  [`${CH}.b1`, 'I built Chess Arena, a real-time multiplayer chess platform with React, Node.js, Socket.IO and MongoDB.'],
  [`${LH}.b2`, 'At Lighthouse Data Systems I integrated the tests into the GitLab CI pipeline, so every change is tested automatically.'],
] as const;

interface World {
  c: Ctx;
  calls: MockCall[];
  requests: ReturnType<typeof questionClient>['requests'];
}

let w: World | null = null;
afterEach(() => {
  w?.c.cleanup();
  w = null;
});

async function world(opts: { profile?: Partial<Profile>; routes?: Parameters<typeof questionClient>[0]; questionsFor?: 'real' | 'throws' | 'none' } = {}): Promise<World> {
  const g = mockGateway((call) => {
    switch (call.req.task) {
      case 'score':
        return FIXTURE_SCORE;
      case 'tailor':
        return GOOD_TAILOR;
      case 'cover_letter':
        return GOOD_COVER_LETTER;
      case 'answer': {
        const block = call.user.split('Application questions:')[1] ?? '';
        const n = (block.match(/^\d+\. /gm) ?? []).length || 1;
        return citedAnswers(...Array.from({ length: n }, (_, i) => [i + 1, ANSWER_SENTENCES] as const));
      }
    }
  });
  const profile: Profile = { ...defaultProfile(), contact: { ...defaultProfile().contact, firstName: 'Jordan', lastName: 'Testperson', city: 'Toronto', province: 'ON' }, workAuthorization: 'citizen', requiresSponsorship: false, ...opts.profile };
  const tailoring = createTailoringService({
    gateway: g.gateway,
    content: { list: () => imp.items, getTemplate: () => ({ template: imp.template, sourceName: 'master.tex', importedAt: '' }) },
    resume: {
      build: () => Promise.resolve({ ok: true, tex: '\\documentclass{article}', pdf: new Uint8Array(MINIMAL_PDF), warnings: [], report: { passed: true, pageCount: 1, checks: [{ name: 'single_page', passed: true, detail: '1 page' }] } }),
    },
    getProfile: () => profile,
  });
  const client = questionClient(opts.routes);
  const fetcher = createQuestionFetcher({ http: client.http });
  let repo: QuestionRepo | null = null;
  const lazyRepo: QuestionRepo = { replace: (id, qs) => repo!.replace(id, qs), list: (id) => repo!.list(id) };
  const c = await setup({
    tailoring,
    getProfile: () => profile,
    questions: lazyRepo,
    ...(opts.questionsFor === 'none'
      ? {}
      : { questionsFor: opts.questionsFor === 'throws' ? () => Promise.reject(new Error('boom')) : (job, signal) => fetcher(job, signal) }),
  });
  repo = createQuestionRepo(c.t.db.orm);
  w = { c, calls: g.mock.calls, requests: client.requests };
  return w;
}

const aiText = (calls: readonly MockCall[]) => calls.map((c) => `${c.prompt.system}\n${c.user}`).join('\n');

describe('prepare captures, stores and answers the form questions', () => {
  it('Greenhouse: questions stored and returned; Profile answers for structured ones; nothing sensitive reaches the AI', async () => {
    const { c, calls } = await world();
    const jobId = c.addJob({ url: POSTINGS.hootsuite, applyUrl: POSTINGS.hootsuite, boardSlug: 'hootsuite', companyName: 'Hootsuite' });
    const p = await c.service.prepare(jobId);
    expect(PreparedApplicationSchema.safeParse(p).success).toBe(true);
    expect(p.questions).toHaveLength(14);
    expect(p.questions[0]).toEqual({ label: 'Have you previously worked at Hootsuite?', kind: 'select', required: true, options: ['Yes', 'No'] });
    // Stored: re-opening returns the same questions without re-fetching.
    expect(c.service.get(p.application.id)).toEqual(p);
    // One answer row per question (in order); structured ones come from the Profile.
    expect(p.answers.map((a) => a.question)).toEqual(p.questions.map((q) => q.label));
    const byQ = new Map(p.answers.map((a) => [a.question, a]));
    // B3-07: a choice question's Profile answer is the form's own option.
    expect(byQ.get('Are you legally eligible to work for any employer in Canada?')).toMatchObject({ origin: 'profile', answer: 'Yes' });
    expect(byQ.get('I identify my gender as:')).toMatchObject({ origin: 'profile', answer: 'Prefer not to answer' });
    expect(byQ.get('I identify my sexual orientation as:')).toMatchObject({ origin: 'profile', answer: 'Prefer not to answer' });
    expect(byQ.get('Location')).toMatchObject({ origin: 'profile', answer: 'Toronto, ON' });
    // A choice question is never an AI draft.
    expect(byQ.get('Has your software development experience so far been Front-end or Back-end?')).toMatchObject({ origin: 'profile', answer: '' });
    // No question on this form is an allow-listed open-ended one: no `answer` call at all.
    expect(calls.map((x) => x.req.task)).toEqual(['tailor', 'cover_letter']);
    const sent = aiText(calls);
    for (const s of SENSITIVE) expect(sent, s).not.toContain(s);
  });

  it('Ashby: "Why Wealthsimple?" is the only question sent to the AI and gets a cited draft', async () => {
    const { c, calls } = await world();
    const jobId = c.addJob({ url: POSTINGS.wealthsimple, applyUrl: `${POSTINGS.wealthsimple}/application`, boardSlug: 'wealthsimple', companyName: 'Wealthsimple', atsType: 'ashby', source: 'ashby' });
    const p = await c.service.prepare(jobId);
    expect(p.questions.map((q) => q.label)).toEqual([
      'Why Wealthsimple?',
      'At Wealthsimple, we deeply value diversity, equity, inclusion and belonging. This is optional, however if you feel comfortable, what are your pronouns?',
      'Interview Recording Consent',
      'Are you legally eligible to work in Canada?',
      'What is the location where you permanently reside?',
    ]);
    const answerCalls = calls.filter((x) => x.req.task === 'answer');
    expect(answerCalls).toHaveLength(1);
    expect(answerCalls[0]!.user).toContain('Why Wealthsimple?');
    const sent = aiText(calls);
    for (const s of SENSITIVE) expect(sent, s).not.toContain(s);
    expect(sent).not.toContain('Interview Recording Consent');
    const why = p.answers.find((a) => a.question === 'Why Wealthsimple?')!;
    expect(why.origin).toBe('ai_draft');
    expect(why.answer).toContain('I built Chess Arena');
    expect(p.answers.find((a) => a.question === 'Are you legally eligible to work in Canada?')).toMatchObject({ origin: 'profile', answer: 'Yes' }); // B3-07: Yes/No option
  });

  it('Lever: the open-ended card goes to the AI; salary, eligibility and province never do; saved answers win', async () => {
    const { c, calls } = await world({ profile: { savedAnswers: [{ question: 'How many years of people management experience do you have?', answer: 'Two years.' }] } });
    const jobId = c.addJob({ url: POSTINGS.fullscript, applyUrl: `${POSTINGS.fullscript}/apply`, boardSlug: 'fullscript', companyName: 'Fullscript', atsType: 'lever', source: 'lever' });
    const p = await c.service.prepare(jobId);
    expect(p.questions).toHaveLength(6);
    const answerCalls = calls.filter((x) => x.req.task === 'answer');
    expect(answerCalls).toHaveLength(1);
    expect(answerCalls[0]!.user).toContain('What interests you most about Fullscript and/or the role?');
    const sent = aiText(calls);
    for (const s of SENSITIVE) expect(sent, s).not.toContain(s);
    expect(sent).not.toContain('people management');
    expect(p.answers.find((a) => a.question.startsWith('How many years of people management'))).toMatchObject({ origin: 'profile', answer: 'Two years.' });
    expect(p.answers.find((a) => a.question === 'What is your desired salary?')).toMatchObject({ origin: 'profile', answer: '' });
    expect(p.answers.find((a) => a.question.startsWith('What interests you most'))!.origin).toBe('ai_draft');
  });

  it('a re-prepare replaces the stored questions (current form only)', async () => {
    let gone = false;
    const live = QUESTION_ROUTES['boards-api.greenhouse.io/v1/boards/hootsuite/jobs/8359647'] as FakeRoute;
    const { c } = await world({ routes: { 'boards-api.greenhouse.io/v1/boards/hootsuite/jobs/8359647': (req) => (gone ? { status: 404 } : live(req)) } });
    const jobId = c.addJob({ url: POSTINGS.hootsuite, applyUrl: POSTINGS.hootsuite, boardSlug: 'hootsuite', companyName: 'Hootsuite' });
    const first = await c.service.prepare(jobId);
    expect(first.questions).toHaveLength(14);
    // The board now answers 404: the next prepare proceeds and stores [] (matched at fill time).
    gone = true;
    const p = await c.service.prepare(jobId);
    expect(p.application.id).toBe(first.application.id);
    expect(p.questions).toEqual([]);
    expect(p.answers).toEqual([]);
    expect(c.service.get(p.application.id).questions).toEqual([]);
  });
});

describe('fallback: prepare proceeds with [] when capture fails or the host is unsupported', () => {
  it.each([
    ['server error', { 'boards-api.greenhouse.io/v1/boards/hootsuite/jobs/8359647': { status: 503 } }],
    ['timeout-like network error', { 'boards-api.greenhouse.io/v1/boards/hootsuite/jobs/8359647': () => Promise.reject(new Error('ECONNRESET')) }],
  ] as const)('%s', async (_n, routes) => {
    const { c, calls } = await world({ routes });
    const jobId = c.addJob({ url: POSTINGS.hootsuite, applyUrl: POSTINGS.hootsuite, boardSlug: 'hootsuite', companyName: 'Hootsuite' });
    const p = await c.service.prepare(jobId);
    expect(p.application.status).toBe('prepared');
    expect(p.questions).toEqual([]);
    expect(calls.some((x) => x.req.task === 'answer')).toBe(false);
  });

  it('a questionsFor that throws does not fail the prepare', async () => {
    const { c } = await world({ questionsFor: 'throws' });
    const jobId = c.addJob({ url: POSTINGS.hootsuite, applyUrl: POSTINGS.hootsuite, boardSlug: 'hootsuite', companyName: 'Hootsuite' });
    const p = await c.service.prepare(jobId);
    expect(p.application.status).toBe('prepared');
    expect(p.questions).toEqual([]);
  });

  it('prepare-only and email postings make no question request', async () => {
    const { c, requests } = await world();
    const a = c.addJob({ url: 'https://acme.wd3.myworkdayjobs.com/en-US/x/job/1', applyUrl: 'https://acme.wd3.myworkdayjobs.com/en-US/x/job/1', atsType: 'other', boardSlug: null });
    const b = c.addJob({ url: 'https://www.adzuna.ca/details/9', applyUrl: null, applyEmail: 'jobs@example.com', atsType: 'other', boardSlug: null, source: 'adzuna' });
    expect((await c.service.prepare(a)).questions).toEqual([]);
    expect((await c.service.prepare(b)).questions).toEqual([]);
    expect(requests).toHaveLength(0);
  });

  it('without a questionsFor dep (M2 wiring) prepare still returns questions: []', async () => {
    const { c } = await world({ questionsFor: 'none' });
    const jobId = c.addJob({ url: POSTINGS.hootsuite, applyUrl: POSTINGS.hootsuite, boardSlug: 'hootsuite', companyName: 'Hootsuite' });
    expect((await c.service.prepare(jobId)).questions).toEqual([]);
  });
});
