/**
 * M3-0a (B2-11): screening-question capture. The recorded Greenhouse / Ashby / Lever fixtures yield
 * the expected question lists; identity fields are dropped; the fetcher maps a job to the right
 * request and never throws.
 */
import { describe, expect, it } from 'vitest';
import type { ScreeningQuestion } from '../../../src/shared/contracts';
import { ScreeningQuestionSchema } from '../../../src/shared/contracts';
import {
  ashbyQuestionsRequest,
  createQuestionFetcher,
  isIdentityField,
  normalizeQuestions,
  parseAshbyQuestions,
  parseGreenhouseQuestions,
  parseLeverQuestions,
  postingRef,
  QUESTION_HOSTS,
} from '../../../src/main/sources/questions';
import { POSTINGS, QUESTION_ROUTES, questionClient, questionFixture } from '../../helpers/questions';

const brief = (qs: readonly ScreeningQuestion[]) => qs.map((q) => [q.label, q.kind, q.required, q.options?.length ?? 0]);
const job = (url: string, applyUrl: string | null = url) => ({ id: 1, url, applyUrl });

describe('Greenhouse fixtures (board API, questions=true)', () => {
  it('hootsuite: custom, location and demographic questions; identity fields dropped', () => {
    const qs = normalizeQuestions(parseGreenhouseQuestions(JSON.parse(questionFixture('greenhouse-hootsuite-8359647.json'))));
    expect(brief(qs)).toEqual([
      ['Have you previously worked at Hootsuite?', 'select', true, 2],
      ['Where are you located?', 'text', true, 0],
      ['Are you legally eligible to work for any employer in Canada?', 'select', true, 2],
      ['What are your salary expectations? (CAN - Gross Annual)', 'text', true, 0],
      ['How many years of professional working experience do you have as a Software Developer (including internships, or equivalent work)?', 'select', true, 4],
      ['Has your software development experience so far been Front-end or Back-end?', 'select', true, 3],
      ['What programming languages are you most familiar with?', 'text', true, 0],
      ['Location', 'text', true, 0],
      ['I have read the privacy notice, and understand that providing this information is voluntary and will not affect my application process', 'select', false, 2],
      ['I identify my ethnicity as (select all that apply):', 'multiselect', false, 10],
      ['I identify my gender as:', 'select', false, 8],
      ['I identify my sexual orientation as:', 'select', false, 7],
      ['I have a disability (select all that apply):', 'multiselect', false, 11],
      ['I am neurodivergent (select all that apply):', 'multiselect', false, 9],
    ]);
    expect(qs[0]!.options).toEqual(['Yes', 'No']);
    const labels = qs.map((q) => q.label);
    for (const gone of ['First Name', 'Last Name', 'Preferred First Name', 'Email', 'Phone', 'Resume/CV', 'LinkedIn Profile', 'Longitude', 'Latitude']) expect(labels).not.toContain(gone);
    for (const q of qs) expect(ScreeningQuestionSchema.safeParse(q).success).toBe(true);
  });

  it('geotab: cover letter and links dropped, current company kept', () => {
    const qs = normalizeQuestions(parseGreenhouseQuestions(JSON.parse(questionFixture('greenhouse-geotab-5422219008.json'))));
    const labels = qs.map((q) => q.label);
    expect(labels).toHaveLength(18);
    expect(labels.slice(0, 4)).toEqual(['Current company', 'How did you hear about Geotab?', 'How did you hear about this job opportunity?', 'City & Country in which you are currently located']);
    expect(labels).toContain('What are your compensation expectations for the role you are applying for?');
    expect(labels).toContain('What gender do you identify as?');
    for (const gone of ['Cover Letter', 'Github URL', 'Portfolio URL', 'Other Website', 'LinkedIn Profile', 'Resume/CV']) expect(labels).not.toContain(gone);
    expect(qs.find((q) => q.label === 'How did you hear about Geotab?')!.options).toHaveLength(19);
  });
});

describe('Ashby fixture (ApiJobPosting application form)', () => {
  it('wealthsimple: system identity fields dropped; kinds mapped', () => {
    const qs = normalizeQuestions(parseAshbyQuestions(JSON.parse(questionFixture('ashby-wealthsimple-a3468f20.json'))));
    expect(brief(qs)).toEqual([
      ['Why Wealthsimple?', 'textarea', true, 0],
      [
        'At Wealthsimple, we deeply value diversity, equity, inclusion and belonging. This is optional, however if you feel comfortable, what are your pronouns?',
        'text',
        false,
        0,
      ],
      ['Interview Recording Consent', 'select', true, 2],
      ['Are you legally eligible to work in Canada?', 'boolean', true, 0],
      ['What is the location where you permanently reside?', 'text', true, 0],
    ]);
  });

  it('the request body is the fixed read-only query with only the board slug and posting id', () => {
    const body = ashbyQuestionsRequest('wealthsimple', 'a3468f20-38fb-45cd-9ec7-2937b00d9815') as { operationName: string; variables: Record<string, string>; query: string };
    expect(body.operationName).toBe('ApiJobPosting');
    expect(body.variables).toEqual({ organizationHostedJobsPageName: 'wealthsimple', jobPostingId: 'a3468f20-38fb-45cd-9ec7-2937b00d9815' });
    expect(body.query).toMatch(/^query ApiJobPosting\(/);
    expect(body.query).not.toMatch(/mutation/i);
  });
});

describe('Lever fixtures (public apply page, card templates)', () => {
  it('fullscript: custom cards in page order', () => {
    const qs = normalizeQuestions(parseLeverQuestions(questionFixture('lever-fullscript-c32dd9de.html')));
    expect(brief(qs)).toEqual([
      ['Are you legally eligible to work full time in Canada without sponsorship?', 'select', true, 2],
      ['Please indicate your current Province of Residence', 'select', true, 13],
      ['What is your desired salary?', 'text', true, 0],
      ['What interests you most about Fullscript and/or the role?', 'textarea', true, 0],
      ['How many years of people management experience do you have?', 'textarea', true, 0],
      ['Please briefly explain your experience with Ruby on Rails.', 'textarea', true, 0],
    ]);
  });

  it('pointclickcare: no custom cards, the voluntary survey only; built-in fields are not questions', () => {
    const qs = normalizeQuestions(parseLeverQuestions(questionFixture('lever-pointclickcare-e56d6df3.html')));
    expect(brief(qs)).toEqual([
      ['Gender Identity', 'select', false, 5],
      ['Do you identify as a member of the LGBTQ+ Community?', 'select', false, 3],
      ['Race/Ethnicity', 'select', false, 9],
      ['Veteran Status', 'select', false, 3],
      ['Disability', 'select', false, 3],
    ]);
  });
});

describe('normalizeQuestions', () => {
  it('cleans labels and options, merges duplicates, caps sizes', () => {
    const qs = normalizeQuestions([
      { label: '  Why​ us?\u0000  *', kind: 'textarea', required: false },
      { label: 'why us', kind: 'text', required: true },
      { label: 'Pick one ✱', kind: 'select', required: false, options: ['A', ' A ', '', 'B‮'] },
      { label: 'Yes or no', kind: 'boolean', required: false, options: ['Yes', 'No'] },
      { label: '   ', kind: 'text', required: true },
      { label: 'x'.repeat(5000), kind: 'text', required: false },
    ]);
    expect(qs[0]).toEqual({ label: 'Why us?', kind: 'textarea', required: true });
    expect(qs[1]).toEqual({ label: 'Pick one', kind: 'select', required: false, options: ['A', 'B'] });
    expect(qs[2]).toEqual({ label: 'Yes or no', kind: 'boolean', required: false });
    expect(qs[3]!.label).toHaveLength(2000);
    expect(qs).toHaveLength(4);
    expect(normalizeQuestions(Array.from({ length: 500 }, (_, i) => ({ label: `Question ${i}`, kind: 'text' as const, required: false })))).toHaveLength(200);
  });

  it.each([
    ['First Name'], ['Legal Last Name'], ['Full name'], ['Email Address'], ['Phone Number'], ['Mobile'], ['Resume/CV'], ['Cover Letter'],
    ['LinkedIn Profile'], ['Github URL'], ['Portfolio URL'], ['Personal Website'], ['Twitter'],
  ])('identity field %s is dropped', (label) => expect(isIdentityField(label)).toBe(true));

  it.each([
    ['Why do you want to work here?'], ['What is your desired salary?'], ['Can we email you about future roles?'], ['Describe a project you built with GitHub Actions.'],
    ['Current company'], ['Location'], ['What name do you go by?'],
  ])('screening question %s is kept', (label) => expect(isIdentityField(label)).toBe(false));

  it('drops by ATS key even with an unusual label', () => {
    expect(isIdentityField('Your details', '_systemfield_email')).toBe(true);
    expect(isIdentityField('Legal given name(s)', 'first_name')).toBe(true);
  });
});

describe('postingRef', () => {
  it('maps fillable posting URLs to (ats, slug, id)', () => {
    expect(postingRef(job(POSTINGS.hootsuite))).toEqual({ ats: 'greenhouse', slug: 'hootsuite', id: '8359647' });
    expect(postingRef(job('https://boards.greenhouse.io/hootsuite/jobs/8359647?gh_jid=8359647'))).toEqual({ ats: 'greenhouse', slug: 'hootsuite', id: '8359647' });
    expect(postingRef(job(POSTINGS.wealthsimple, `${POSTINGS.wealthsimple}/application`))).toEqual({ ats: 'ashby', slug: 'wealthsimple', id: 'a3468f20-38fb-45cd-9ec7-2937b00d9815' });
    expect(postingRef(job(POSTINGS.fullscript, `${POSTINGS.fullscript}/apply`))).toEqual({ ats: 'lever', slug: 'fullscript', id: 'c32dd9de-93e1-446b-9d6d-8721910ecd36' });
  });

  it.each([
    'https://acme.wd3.myworkdayjobs.com/en-US/careers/job/123',
    'https://www.linkedin.com/jobs/view/123',
    'https://careers.acme.com/jobs?gh_jid=123',
    'https://boards.greenhouse.io/hootsuite',
    'https://jobs.lever.co/acme',
    'https://evil.jobs.lever.co/acme/c32dd9de-93e1-446b-9d6d-8721910ecd36',
    'http://jobs.lever.co/acme/c32dd9de-93e1-446b-9d6d-8721910ecd36',
    'https://jobs.lever.co:8443/acme/c32dd9de-93e1-446b-9d6d-8721910ecd36',
    'https://user:pw@jobs.ashbyhq.com/acme/a3468f20-38fb-45cd-9ec7-2937b00d9815',
  ])('unsupported or not one posting: %s', (url) => expect(postingRef(job(url))).toBeNull());
});

describe('createQuestionFetcher', () => {
  it('fetches each ATS through the exact host and parses the fixture', async () => {
    const { http, requests } = questionClient();
    const questionsFor = createQuestionFetcher({ http });
    expect(await questionsFor(job(POSTINGS.hootsuite))).toHaveLength(14);
    expect(await questionsFor(job(POSTINGS.wealthsimple, `${POSTINGS.wealthsimple}/application`))).toHaveLength(5);
    expect(await questionsFor(job(POSTINGS.fullscript))).toHaveLength(6);
    expect(requests.map((r) => `${r.method} ${r.url.hostname}${r.url.pathname}${r.url.search}`)).toEqual([
      'GET boards-api.greenhouse.io/v1/boards/hootsuite/jobs/8359647?questions=true',
      'POST jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting',
      'GET jobs.lever.co/fullscript/c32dd9de-93e1-446b-9d6d-8721910ecd36/apply',
    ]);
    expect([...QUESTION_HOSTS].sort()).toEqual(['jobs.ashbyhq.com', 'jobs.lever.co']);
  });

  it('unsupported hosts make no request and give []', async () => {
    const { http, requests } = questionClient();
    const questionsFor = createQuestionFetcher({ http });
    expect(await questionsFor(job('https://acme.wd3.myworkdayjobs.com/x/job/1'))).toEqual([]);
    expect(await questionsFor({ id: 2, url: 'https://www.adzuna.ca/details/1', applyUrl: null })).toEqual([]);
    expect(requests).toHaveLength(0);
  });

  it.each([
    ['404', { status: 404 }],
    ['500', { status: 500 }],
    ['not JSON', { status: 200, body: '<html>oops</html>' }],
    ['wrong shape', { status: 200, headers: { 'content-type': 'application/json' }, body: '{"questions":"no"}' }],
  ])('a %s answer gives [] (never throws)', async (_name, reply) => {
    const { http } = questionClient({ 'boards-api.greenhouse.io/v1/boards/hootsuite/jobs/8359647': reply });
    expect(await createQuestionFetcher({ http })(job(POSTINGS.hootsuite))).toEqual([]);
  });

  it('a timeout or a cancelled prepare gives []', async () => {
    const { http } = questionClient({ 'jobs.lever.co/fullscript/c32dd9de-93e1-446b-9d6d-8721910ecd36/apply': { status: 200, delayMs: 5_000 } });
    expect(await createQuestionFetcher({ http, timeoutMs: 50 })(job(POSTINGS.fullscript))).toEqual([]);
    const ctl = new AbortController();
    const p = createQuestionFetcher({ http })(job(POSTINGS.fullscript), ctl.signal);
    ctl.abort();
    expect(await p).toEqual([]);
  });

  it('without the extra hosts the hardened client refuses Lever/Ashby (exact allowlist) and capture falls back to []', async () => {
    const { http, requests } = questionClient(QUESTION_ROUTES, { widen: false });
    const questionsFor = createQuestionFetcher({ http });
    expect(await questionsFor(job(POSTINGS.fullscript))).toEqual([]);
    expect(await questionsFor(job(POSTINGS.wealthsimple))).toEqual([]);
    expect(requests).toHaveLength(0);
    // Greenhouse's API host is a default host.
    expect(await questionsFor(job(POSTINGS.hootsuite))).toHaveLength(14);
  });
});
