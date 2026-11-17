/**
 * M2-3 apply orchestrator, end to end on the recorded Greenhouse / Lever / Ashby forms
 * (tests/fixtures/ats) served locally (tests/helpers/ats-mock-server.ts). Drives the real
 * `createApplyService` with the real `createBrowserHost` on the system Chrome (Edge fallback).
 *
 * For every form: fields filled correctly, the resume attached, **no submit control ever clicked**
 * (the mock pages record every click on a submit control and every form submission, in the page and
 * on the server), and the confirmation detected after a scripted "user" submit.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, guardedBrowserArgs, test, type Page } from './net-guard';
import { applyProfileDir } from '../../src/main/apply/browser';
import { POSTINGS } from '../helpers/ats-mock-server';
import { createHarness, preparedContext, syntheticProfile, type Harness } from '../helpers/apply-fixtures';

test.describe.configure({ mode: 'serial' });

let h: Harness;

test.beforeAll(async () => {
  h = await createHarness({ browserArgs: await guardedBrowserArgs() });
});
test.afterAll(async () => {
  await h?.dispose();
});
test.afterEach(() => {
  h.server.posts.length = 0;
  h.server.events.length = 0;
});

async function inPageSubmitClicks(page: Page): Promise<number> {
  return page.evaluate(() => {
    const m = (globalThis as unknown as { __atsMock?: { submitClicks: unknown[]; submits: number } }).__atsMock;
    return m ? m.submitClicks.length + m.submits : -1;
  });
}

/** Neither the in-page recorder nor the server saw a submit click/event, and nothing was POSTed. */
async function expectNotSubmitted(page: Page) {
  await page.waitForTimeout(300); // let any recorder beacon arrive
  expect(await inPageSubmitClicks(page)).toBe(0);
  expect(h.server.submitClicks()).toEqual([]);
  expect(h.server.posts).toEqual([]);
}

const val = (page: Page, sel: string) => page.locator(sel).inputValue();
const attr = (page: Page, sel: string, a: string) => page.locator(sel).getAttribute(a);
const byId = (id: string) => `[id="${id}"]`;
/** Value of the checked radio inside the Lever/Ashby question whose label contains `text`. */
const checkedIn = (page: Page, container: string, text: string) =>
  page.locator(container).filter({ hasText: text }).locator('input[type="radio"]:checked').getAttribute('value');

test('Greenhouse (Hootsuite): fills, uploads, never submits; confirmation after the user submits', async () => {
  const ctx = preparedContext(h.dir, POSTINGS.greenhouseHootsuite, {
    answers: [
      { question: 'How many years of B2B sales experience do you have?', answer: '3' },
      { question: 'Do you have experience with outbound lead generation?', answer: 'Yes, two years of outbound prospecting.' },
    ],
  });
  h.setContext(ctx);
  const result = await h.service.fill(ctx.application.jobId);
  expect(result.outcome).toBe('browser_filled');
  expect(result.application.status).toBe('filled');
  const page = h.lastPage();

  expect(await val(page, '#first_name')).toBe('Jordan');
  expect(await val(page, '#last_name')).toBe('Testperson');
  expect(await val(page, '#email')).toBe('jordan.testperson@example.com');
  expect(await val(page, '#phone')).toBe('+1 416 555 0100');
  expect(await attr(page, '#country', 'data-mock-value')).toBe('Canada');
  expect(await attr(page, '#candidate-location', 'data-mock-value')).toBe('Toronto, Ontario, Canada');
  expect(await val(page, '#question_69348431')).toBe('https://www.linkedin.com/in/jordan-testperson-example');
  expect(await attr(page, '#question_69348433', 'data-mock-value')).toBe('Yes'); // eligible to work
  expect(await val(page, '#question_69348435')).toBe('3'); // exact answer
  expect(await val(page, '#question_69348439')).toBe('Yes, two years of outbound prospecting.'); // fuzzy
  expect(await val(page, '#question_69348438')).toContain('$80,000'); // salary from Profile
  expect(await attr(page, '#question_69348440', 'data-mock-value')).toBeNull(); // worked at Hootsuite? unknown
  expect(await attr(page, '#question_69454893', 'data-mock-value')).toBeNull(); // Portuguese? unknown
  expect(await attr(page, byId('1399'), 'data-mock-value')).toBe('Prefer not to answer'); // gender
  expect(await attr(page, byId('1400'), 'data-mock-value')).toBe('Prefer not to answer'); // orientation
  expect(await attr(page, byId('1397'), 'data-mock-value')).toBeNull(); // privacy consent: user's call
  expect(await attr(page, '#resume', 'data-mock-file')).toMatch(/^resume-\d+\.pdf$/);
  expect(await val(page, '#cover_letter_text')).toContain('synthetic test letter');

  const report = h.service.lastReport(ctx.application.id)!;
  expect(report.health.ok).toBe(true);
  expect(report.blockedSubmitAttempts).toBe(0);
  expect(result.detail).toMatch(/Left blank for you:.*previously worked at Hootsuite.*\(required\)/s);
  const fuzzy = report.fields.find((f) => /lead outbound generation/i.test(f.label))!;
  expect(fuzzy.source).toBe('answer');
  expect(fuzzy.confidence).toBeGreaterThanOrEqual(0.8);
  expect(fuzzy.confidence).toBeLessThan(1);
  expect(result.detail).toMatch(/Check these matched answers/);

  await expectNotSubmitted(page);
  expect(h.applied).toEqual([]);

  // The user reviews the form and clicks Submit.
  await page.click('#application-form button[type="submit"]');
  await page.waitForURL(/\/confirmation$/);
  await expect.poll(() => h.applied).toEqual([ctx.application.id]);
  expect(h.server.posts).toHaveLength(1);
  await page.close();
});

test('Greenhouse (Geotab): links, EEO from Profile (prefer not to say), unknown questions blank', async () => {
  const ctx = preparedContext(h.dir, POSTINGS.greenhouseGeotab, { coverLetter: null });
  h.setContext(ctx);
  const result = await h.service.fill(ctx.application.jobId);
  expect(result.outcome).toBe('browser_filled');
  const page = h.lastPage();
  expect(await val(page, '#question_17054005008')).toBe('https://github.com/jordan-testperson-example');
  expect(await val(page, '#question_17054006008')).toBe('https://example.com/jordan');
  expect(await val(page, '#question_17054010008')).toBe('Toronto, Ontario, Canada');
  expect(await attr(page, '#question_17054011008', 'data-mock-value')).toBe('Yes');
  expect(await val(page, '#question_17054003008')).toBe(''); // current company: not in Profile
  expect(await attr(page, '#question_17054015008', 'data-mock-value')).toBeNull(); // background check consent
  expect(await attr(page, '#question_17054018008', 'data-mock-value')).toBe('I do not wish to answer'); // veteran
  expect(await attr(page, byId('4005225008'), 'data-mock-value')).toMatch(/^Prefer not to respond\s*$/);
  expect(await attr(page, byId('4005224008'), 'data-mock-value')).toMatch(/^\["(Prefer not to|I do not wish)[^"]*"\]$/); // ethnicity (multi)
  expect(await attr(page, byId('4005227008'), 'data-mock-value')).toMatch(/^Prefer not to respond\s*$/); // disability
  expect(await attr(page, '#resume', 'data-mock-file')).toMatch(/\.pdf$/);
  await expect(page.locator('#cover_letter_text')).toHaveCount(0); // no letter → "Enter manually" never clicked
  await expectNotSubmitted(page);

  await page.click('#application-form button[type="submit"]');
  await expect.poll(() => h.applied.at(-1)).toBe(ctx.application.id);
  await page.close();
});

test('Lever (PointClickCare): fields, radios, EEO survey, cover letter; confirmation on /thanks', async () => {
  const ctx = preparedContext(h.dir, POSTINGS.leverPointClickCare, {
    atsType: 'lever',
    answers: [{ question: 'What is your strongest programming language?', answer: 'TypeScript' }],
  });
  h.setContext(ctx);
  const result = await h.service.fill(ctx.application.jobId);
  expect(result.outcome).toBe('browser_filled');
  const page = h.lastPage();
  expect(page.url()).toBe(`${POSTINGS.leverPointClickCare}/apply`);
  const q = 'li.application-question';
  expect(await val(page, 'input[name="name"]')).toBe('Jordan Testperson');
  expect(await val(page, 'input[name="email"]')).toBe('jordan.testperson@example.com');
  expect(await val(page, 'input[name="phone"]')).toBe('+1 416 555 0100');
  expect(await val(page, 'input[name="location"]')).toBe('Toronto, Ontario, Canada');
  expect(await val(page, 'input[name="org"]')).toBe('');
  expect(await val(page, 'input[name="urls[LinkedIn]"]')).toBe('https://www.linkedin.com/in/jordan-testperson-example');
  expect(await val(page, 'input[name="urls[Portfolio]"]')).toBe('https://example.com/jordan');
  expect(await checkedIn(page, q, 'legally authorized to work in Canada')).toBe('Yes');
  expect(await checkedIn(page, q, 'require future sponsorship')).toBe('No');
  expect(await checkedIn(page, q, 'Gender Identity')).toBe('Prefer not to disclose');
  expect(await checkedIn(page, q, 'Veteran Status')).toBe('Prefer not to disclose');
  expect(await checkedIn(page, q, 'Disability')).toBe('I Don’t Wish To Answer');
  expect(await page.locator(q).filter({ hasText: 'strongest programming language' }).locator('textarea').inputValue()).toBe('TypeScript');
  expect(await page.locator(q).filter({ hasText: 'MLOps technologies' }).locator('textarea').inputValue()).toBe('');
  expect(await val(page, 'textarea[name="comments"]')).toContain('synthetic test letter');
  expect(await attr(page, 'input[name="resume"]', 'data-mock-file')).toMatch(/\.pdf$/);
  expect(await page.locator('input[name="pronouns"]:checked').count()).toBe(0);
  await expectNotSubmitted(page);

  await page.click('#btn-submit');
  await page.waitForURL(/\/thanks$/);
  await expect.poll(() => h.applied.at(-1)).toBe(ctx.application.id);
  await page.close();
});

test('Lever (Fullscript): selects and links; closing the tab without submitting asks "Did you submit?"', async () => {
  const ctx = preparedContext(h.dir, POSTINGS.leverFullscript, { atsType: 'lever' });
  h.setContext(ctx);
  const result = await h.service.fill(ctx.application.jobId);
  expect(result.outcome).toBe('browser_filled');
  const page = h.lastPage();
  expect(await val(page, 'input[name="urls[GitHub]"]')).toBe('https://github.com/jordan-testperson-example');
  expect(await val(page, 'input[name="urls[Twitter]"]')).toBe('');
  expect(await val(page, 'select[name="eeo[gender]"]')).toBe('Decline to self-identify');
  expect(await val(page, 'select[name="eeo[race]"]')).toBe('Decline to self-identify');
  expect(await val(page, 'select[name="eeo[veteran]"]')).toBe('Decline to self-identify');
  // "…without sponsorship?" is answered as work authorization, not as the sponsorship question.
  expect(await checkedIn(page, 'li.application-question', 'legally eligible to work')).toMatch(/^Yes, I'm legally eligible/);
  await expectNotSubmitted(page);

  await page.close();
  await expect.poll(() => h.unconfirmed.at(-1)).toEqual({ id: ctx.application.id, reason: 'page_closed' });
  expect(h.applied).not.toContain(ctx.application.id);
});

test('Ashby (Wealthsimple): Yes/No toggle, location autocomplete, answer; in-page confirmation', async () => {
  const ctx = preparedContext(h.dir, POSTINGS.ashbyWealthsimple, {
    atsType: 'ashby',
    answers: [{ question: 'Why Wealthsimple?', answer: 'A synthetic reason for the test.' }],
  });
  h.setContext(ctx);
  const result = await h.service.fill(ctx.application.jobId);
  expect(result.outcome).toBe('browser_filled');
  const page = h.lastPage();
  expect(page.url()).toBe(`${POSTINGS.ashbyWealthsimple}/application`);
  expect(await val(page, '#_systemfield_name')).toBe('Jordan Testperson');
  expect(await val(page, '#_systemfield_email')).toBe('jordan.testperson@example.com');
  expect(await val(page, 'input[type="tel"]')).toBe('+1 416 555 0100');
  expect(await val(page, 'input[type="url"]')).toBe('https://www.linkedin.com/in/jordan-testperson-example');
  expect(await page.locator('textarea').first().inputValue()).toBe('A synthetic reason for the test.');
  expect(await attr(page, '.ashby-application-form-input-yesno', 'data-mock-value')).toBe('yes');
  expect(await val(page, 'input.ashby-application-form-input-autocomplete')).toBe('Toronto, ON, Canada');
  expect(await page.locator('input[type="radio"]:checked').count()).toBe(0); // recording consent: user's call
  expect(await attr(page, '#_systemfield_resume', 'data-mock-file')).toMatch(/\.pdf$/);
  await expectNotSubmitted(page);

  await page.click('.ashby-application-form-submit-button');
  await page.locator('.ashby-application-form-success-container').waitFor();
  await expect.poll(() => h.applied.at(-1)).toBe(ctx.application.id);
  await page.close();
});

test('Ashby (Cohere): sponsorship and authorization from Profile', async () => {
  const ctx = preparedContext(h.dir, POSTINGS.ashbyCohere, { atsType: 'ashby' });
  h.setContext(ctx);
  const result = await h.service.fill(ctx.application.jobId);
  expect(result.outcome).toBe('browser_filled');
  const page = h.lastPage();
  const radio = (text: string) =>
    page.locator('fieldset').filter({ hasText: text }).locator('input[type="radio"]:checked');
  const checkedLabel = async (text: string) => {
    const id = await radio(text).getAttribute('id');
    return page.locator(`label[for="${id}"]`).innerText();
  };
  expect(await checkedLabel('authorized to work')).toBe('Yes');
  const sponsorship = page.locator('.ashby-application-form-field-entry').filter({ hasText: 'require sponorship' });
  expect(await sponsorship.locator('.ashby-application-form-input-yesno').getAttribute('data-mock-value')).toBe('no');
  expect(await sponsorship.locator('button[aria-pressed="true"]').innerText()).toBe('No');
  await expectNotSubmitted(page);
  await page.close();
});

test('selector health: a changed form is reported and nothing is filled', async () => {
  const gh = h.server.pages;
  const key = 'job-boards.greenhouse.io/hootsuite/jobs/9999991';
  const key2 = 'job-boards.greenhouse.io/hootsuite/jobs/9999992';
  const base = (await import('node:fs')).readFileSync(join(import.meta.dirname, '..', 'fixtures', 'ats', 'greenhouse-hootsuite.html'), 'utf8');
  gh[key] = () => base.replaceAll('id="email"', 'id="candidate_email"').replaceAll('for="email"', 'for="candidate_email"');
  // Labels swapped: the anchors exist, but "first_name" is now labelled "Last Name".
  gh[key2] = () => base.replace('>First Name<', '>__TMP__<').replace('>Last Name<', '>First Name<').replace('>__TMP__<', '>Last Name<');

  for (const [k, problem] of [
    [key, /email not found/],
    [key2, /first name has an unexpected label/],
  ] as const) {
    const ctx = preparedContext(h.dir, `https://${k}`);
    h.setContext(ctx);
    const result = await h.service.fill(ctx.application.jobId);
    expect(result.outcome).toBe('prepare_only');
    expect(result.application.status).toBe('prepared');
    expect(result.detail).toMatch(problem);
    expect(result.detail).toMatch(/Nothing was filled/);
    const page = h.lastPage();
    expect(await val(page, '#first_name')).toBe('');
    expect(await val(page, '#last_name')).toBe('');
    expect(await attr(page, '#resume', 'data-mock-file')).toBeNull();
    await expectNotSubmitted(page);
    await page.close();
  }
});

test('prepare-only hosts open in the system browser; nothing is filled or launched', async () => {
  const launchesBefore = h.launches.length;
  const pagesBefore = h.pages.length;
  for (const url of [
    'https://acme.wd3.myworkdayjobs.com/en-US/careers/job/Toronto/Developer_R123',
    'https://www.linkedin.com/jobs/view/1234567890',
    'https://job-boards.greenhouse.io/hootsuite', // a board, not a posting
    'https://careers.example.com/jobs/42?gh_jid=42', // Greenhouse embedded on a company site
  ]) {
    const ctx = preparedContext(h.dir, url, { atsType: 'workday' });
    h.setContext(ctx);
    const result = await h.service.fill(ctx.application.jobId);
    expect(result.outcome).toBe('prepare_only');
    expect(h.opened.at(-1)).toBe(url);
  }
  expect(h.pages.length).toBe(pagesBefore);
  expect(h.launches.length).toBe(launchesBefore);
});

test('the browser runs with the production launch options in a Rozgar-owned profile', () => {
  expect(h.launches.length).toBeGreaterThan(0);
  const o = h.launches[0]!;
  expect(o.channel).toBe('chrome');
  expect(o.headless).toBe(false); // the harness overrides this to run headless in CI-like runs
  expect(o.chromiumSandbox).toBe(true);
  expect(o.acceptDownloads).toBe(false);
  expect(o.ignoreHTTPSErrors).toBe(false);
  expect(o.permissions).toEqual([]);
  expect(existsSync(applyProfileDir(join(h.dir, 'userData')))).toBe(true);
  expect(h.server.blocked.filter((u) => !u.startsWith('https://job-boards.greenhouse.io'))).toEqual([]);
});

test('a real headed window: fills a form with the unmodified production options', async () => {
  const headed = await createHarness({ headed: true, browserArgs: await guardedBrowserArgs() });
  try {
    const ctx = preparedContext(headed.dir, POSTINGS.ashbyCohere, { atsType: 'ashby', profile: syntheticProfile() });
    headed.setContext(ctx);
    const result = await headed.service.fill(ctx.application.jobId);
    expect(result.outcome).toBe('browser_filled');
    const page = headed.lastPage();
    expect(await page.evaluate(() => (globalThis as unknown as { outerWidth: number }).outerWidth)).toBeGreaterThan(0);
    expect(await val(page, '#_systemfield_name')).toBe('Jordan Testperson');
    await page.waitForTimeout(300);
    expect(headed.server.submitClicks()).toEqual([]);
    expect(headed.server.posts).toEqual([]);
  } finally {
    await headed.dispose();
  }
});
