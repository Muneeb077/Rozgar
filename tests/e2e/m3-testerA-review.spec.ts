/**
 * Tester A (M3 round 1): the review queue, the application review screen and the applications list as
 * the user meets them, filling the gaps of the M3-1 / M3-2 / M3-5 specs:
 *
 * - B3-02 triage: with per-job AI skill extractions, real scoring gives different scores;
 * - queue filters, sort, search, More filters, closed postings (B2-04), skip, layout at 1024×700;
 * - prepare progress and cancel (nothing stored), re-prepare;
 * - the unsaved-changes guard, a choice question edited and saved (approval cleared), main's gate;
 * - fill → tab closed → "Did you submit?" → No (stays Filled) → mark applied from the screen;
 * - tracker read-back while the Applications list is open; the checklist's "the PDF opens".
 *
 * Isolation: see `m3-testerA-harness.ts`.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { expect, test } from './net-guard';
import { detectTexEngine } from '../../src/main/resume/compiler';
import {
  escapeRe,
  excel,
  finishSetup,
  flow,
  GEOTAB,
  HOOT_DEV,
  HOOT_OTHERS,
  nav,
  prepareInUi,
  queued,
  seedThroughIpc,
  mainGlobal,
  setMainGlobal,
  startHarness,
  discover,
  type Harness,
} from './m3-testerA-harness';

test.describe.configure({ mode: 'serial' });

let h: Harness;
let hasTex = false;
test.beforeAll(async () => {
  test.setTimeout(240_000);
  hasTex = (await detectTexEngine()) !== null;
  h = await startHarness('testerA-review');
  await finishSetup(h.page);
  await seedThroughIpc(h);
  await setMainGlobal(h.app, '__aiPerJob', true);
  await discover(h);
});
test.afterAll(async () => h?.close());

const approvalHeadline = () => h.page.getByTestId('approval-headline');
const allJobs = async () =>
  (await h.page.evaluate(() => window.rozgar.jobs.list({ reviewStates: ['queued', 'new', 'skipped', 'closed', 'applied'], limit: 200, languages: ['en', 'unknown', 'fr'] }))).items;

test('B3-02 triage: with different AI skill extractions per posting, real scoring gives different scores (88 everywhere is the seam)', async () => {
  const jobs = await allJobs();
  const bd = jobs.find((i) => /IT Support Analyst/.test(i.job.title))!;
  const dev = jobs.find((i) => i.job.url === HOOT_DEV)!;
  expect(bd.match).not.toBeNull();
  expect(dev.match!.score).toBe(88);
  expect(bd.match!.score).toBeLessThan(50);
  expect(bd.match!.matchedSkills).not.toContain('TypeScript');
  expect(bd.match!.missingSkills).toEqual(expect.arrayContaining(['ServiceNow']));
  // A low-scoring posting does not go to the queue; it is under "More matches (not queued)".
  expect(bd.job.reviewState).toBe('new');
  // Tech only: no sales/admin/business posting is stored.
  expect(jobs.every((i) => i.job.roleFamily === 'tech')).toBe(true);
  const scores = new Set(jobs.map((i) => i.match?.score));
  expect(scores.size).toBeGreaterThan(1);
});

test('queue: search, minimum match, sort by date, More filters (province), clear filters', async () => {
  const { page } = h;
  await nav(page, 'Review').click();
  const table = page.getByTestId('job-table');
  await expect(table).toBeVisible();
  const titles = () => table.locator('.cell-title').allTextContents();
  const all = await titles();
  expect(all.length).toBeGreaterThan(3);

  await page.getByLabel('Search', { exact: true }).fill('Hootsuite');
  const hootCount = (await queued(page)).filter((i) => i.job.companyName === 'Hootsuite').length;
  expect(hootCount).toBeGreaterThan(0);
  await expect.poll(async () => (await table.locator('tbody tr').allTextContents()).length).toBe(hootCount);
  expect((await table.locator('tbody tr').allTextContents()).every((r) => r.includes('Hootsuite'))).toBe(true);
  await page.getByLabel('Search', { exact: true }).fill('');
  await expect.poll(titles).toEqual(all);

  await page.getByLabel('Minimum match').selectOption('90');
  await expect(page.getByText('No jobs match these filters.')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).first().click();
  await expect.poll(titles).toEqual(all);

  await page.getByLabel('Sort').selectOption('date');
  const byDate = (await queued(page)).sort((a, b) => Date.parse(b.job.postedAt ?? b.job.discoveredAt) - Date.parse(a.job.postedAt ?? a.job.discoveredAt));
  await expect.poll(async () => (await titles())[0]).toBe(byDate[0]!.job.title);
  await page.getByLabel('Sort').selectOption('score');

  await page.getByRole('button', { name: 'More filters' }).click();
  await page.getByLabel('Province').selectOption('BC');
  await expect(page.getByRole('button', { name: /Fewer filters \(1 on\)/ })).toBeVisible();
  const bc = (await page.evaluate(() => window.rozgar.jobs.list({ reviewStates: ['queued'], provinces: ['BC'], limit: 100 }))).items;
  expect(bc.length).toBeGreaterThan(0);
  expect(bc.length).toBeLessThan(all.length);
  await expect.poll(async () => (await titles()).sort()).toEqual(bc.map((i) => i.job.title).sort());
  // Country-wide (remote in Canada) postings match every province, by design.
  expect(bc.every((i) => i.job.province === 'BC' || i.job.province === null), JSON.stringify(bc.map((i) => [i.job.title, i.job.province, i.job.location]))).toBe(true);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect.poll(titles).toEqual(all);
  await page.getByRole('button', { name: /Fewer filters/ }).click();
});

test('B3-A05: at 1024×700 the queue cuts job titles to a few letters with no way to read them in the list', async () => {
  const { page } = h;
  const cut = await page.getByTestId('job-table').locator('.cell-title').evaluateAll((els) =>
    els.map((e) => ({ text: e.textContent ?? '', truncated: e.scrollWidth > e.clientWidth + 1, title: e.closest('[title]')?.getAttribute('title') ?? null })),
  );
  expect(cut.length).toBeGreaterThan(0);
  // A title may be cut only if its full text is still offered (e.g. a title attribute); most should fit.
  const unreadable = cut.filter((c) => c.truncated && c.title !== c.text);
  expect(unreadable, JSON.stringify(cut)).toEqual([]);
});

test('closed postings (B2-04): they leave "To review", show under "Closed postings" with the badge, and can still be prepared', async () => {
  const { page } = h;
  const closedIds: number[] = await flow(h.app, (f) => {
    const jobs = (f['services'] as { jobs: { recordBoardListing(s: string, b: string, l: Set<string>, n: number): { closed: number[] } } }).jobs;
    return jobs.recordBoardListing('greenhouse', 'ada18', new Set(), 1).closed;
  });
  expect(closedIds.length).toBeGreaterThan(0);
  await nav(page, 'Applications').click();
  await nav(page, 'Review').click();
  await expect(page.getByTestId('job-table')).not.toContainText('Ada');
  await page.getByLabel('Show').selectOption('closed');
  await expect(page.getByTestId('job-table')).toContainText('Posting may be closed');
  await expect(page.getByTestId('job-detail')).toContainText('Posting may be closed');
  await expect(page.getByTestId('job-detail').getByRole('button', { name: 'Prepare application' })).toBeEnabled();
  await page.getByLabel('Show').selectOption('queued');
});

test('skip with the keyboard: the job leaves the queue and is listed under "Skipped"', async () => {
  const { page } = h;
  const table = page.getByTestId('job-table');
  const before = (await queued(page)).length;
  // Arrow keys to the job to skip (one no later test uses).
  const target = (await queued(page)).find((i) => /Head of Domain/.test(i.job.title))!.job;
  await table.locator('button.row-select[tabindex="0"]').focus();
  await page.keyboard.press('Home');
  for (let i = 0; i < 10 && !((await page.getByTestId('job-detail').locator('#job-detail-title').textContent()) ?? '').includes('Head of Domain'); i++) {
    await page.keyboard.press('ArrowDown');
  }
  const title = (await page.getByTestId('job-detail').locator('#job-detail-title').textContent())!.trim();
  expect(title).toBe(target.title);
  await page.getByTestId('job-detail').getByRole('button', { name: 'Skip' }).press('Enter');
  await expect(page.getByRole('status').or(page.locator('.toast')).filter({ hasText: `Skipped ${title}` }).first()).toBeVisible();
  await expect.poll(async () => (await queued(page)).length).toBe(before - 1);
  await page.getByLabel('Show').selectOption('skipped');
  await expect(table).toContainText(title);
  await expect(page.getByTestId('job-detail').getByRole('button', { name: 'Skip' })).toBeDisabled();
  await page.getByLabel('Show').selectOption('queued');
});

test('prepare progress shows the steps; Cancel stops it and stores nothing; preparing again works', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(240_000);
  const { page } = h;
  const job = (await queued(page)).find((i) => i.job.url === HOOT_OTHERS[0] || i.job.url === HOOT_OTHERS[1])!.job;
  await setMainGlobal(h.app, '__aiDelayMs', 1_500);
  await prepareInUi(page, job, false);
  await expect(page.getByRole('heading', { level: 2, name: 'Preparing application' })).toBeVisible();
  const steps = page.getByTestId('prepare-steps');
  await expect(steps.locator('[aria-current="step"]')).toContainText(/Choose and reword|Score the posting/, { timeout: 20_000 });
  await page.getByTestId('cancel-prepare').click();
  await expect(page.getByTestId('application-error')).toContainText('Preparing was cancelled', { timeout: 30_000 });
  await expect(page.getByTestId('application-error')).toContainText('Nothing changed');
  expect(await page.evaluate((jobId) => window.rozgar.applications.prepareStatus({ jobId }), job.id)).toMatchObject({ running: false });
  const list = await page.evaluate(() => window.rozgar.applications.list());
  expect(list.filter((i) => i.application.jobId === job.id && i.application.revision > 0)).toEqual([]);

  await setMainGlobal(h.app, '__aiDelayMs', 0);
  await page.getByTestId('application-error').getByRole('button', { name: 'Prepare again' }).click();
  await expect(page.getByTestId('resume-diff')).toBeVisible({ timeout: 120_000 });
  await expect(approvalHeadline()).toHaveText(/^Not approved yet \(version 1\)/);
});

test('unsaved edits: leaving asks first ("Stay" keeps them); a choice answer saved → new version, approval cleared; main refuses fill', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(240_000);
  const { page } = h;
  const job = (await queued(page)).find((i) => i.job.url === GEOTAB)!.job;
  await prepareInUi(page, job);
  await page.getByRole('tab', { name: /Answers/ }).click();
  // Acknowledge blanks and approve version 1.
  await page.getByLabel('I will answer the blank required questions on the form myself.').check();
  await page.getByTestId('approve').click();
  await expect(approvalHeadline()).toHaveText(/^Approved \(version 1\)/);

  // A select question with the form's own options: pick one.
  const row = page.locator('.answer-row').filter({ hasText: 'How did you hear about Geotab?' });
  const select = row.getByRole('combobox');
  const options = (await select.locator('option').allTextContents()).filter((o) => !/Leave blank/.test(o));
  expect(options.length).toBeGreaterThan(1);
  await select.selectOption({ label: options[0]! });
  await expect(page.getByTestId('unsaved')).toBeVisible();
  await expect(page.getByTestId('action-fill')).toBeDisabled();
  await expect(page.getByTestId('approve')).toHaveCount(0); // approved state: no approve button until saved

  // Leaving with unsaved edits asks; "Stay on this screen" keeps them.
  await nav(page, 'Review').click();
  const dlg = page.getByRole('alertdialog', { name: 'Leave without saving?' }).or(page.getByRole('dialog', { name: 'Leave without saving?' }));
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'Stay on this screen' }).click();
  await expect(select).toHaveValue(options[0]!);

  await page.getByTestId('save-draft').click();
  await expect(approvalHeadline()).toHaveText(/^Approval cleared: version 2/);
  const appl = (await page.evaluate(() => window.rozgar.applications.list())).find((i) => i.application.jobId === job.id)!.application;
  const stored = await page.evaluate((id) => window.rozgar.applications.get({ applicationId: id }), appl.id);
  expect(stored.application).toMatchObject({ revision: 2, approvedRevision: null });
  expect(stored.answers.find((a) => a.question === 'How did you hear about Geotab?')?.answer).toBe(options[0]);
  const refused = await page.evaluate((id) => window.rozgar.applications.fill({ jobId: id }).then(() => 'filled', (e: Error) => e.message), job.id);
  expect(refused).toMatch(/approve/i);

  // Reopened from the Applications list, the saved answer is there.
  await nav(page, 'Applications').click();
  await page.getByRole('button', { name: new RegExp(`^Open ${escapeRe(job.title)} at Geotab`) }).click();
  await page.getByRole('tab', { name: /Answers/ }).click();
  await expect(page.locator('.answer-row').filter({ hasText: 'How did you hear about Geotab?' }).getByRole('combobox')).toHaveValue(options[0]!);
});

test('B3-A10: at 1024×700, a form with many blank required questions pushes the approve button out of view (one long warning paragraph)', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  const { page } = h;
  await nav(page, 'Applications').click();
  await page.getByRole('button', { name: /^Open .* at Geotab/ }).first().click();
  await expect(page.getByTestId('approve')).toBeAttached();
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('*'))) if (el.scrollTop > 0) el.scrollTop = 0;
  });
  const where = await page.getByTestId('approve').evaluate((el) => ({ bottom: el.getBoundingClientRect().bottom, height: window.innerHeight }));
  expect(where.bottom, JSON.stringify(where)).toBeLessThanOrEqual(where.height);
});

test('fill → the tab is closed → "Did you submit?" → No keeps it Filled; later "I submitted it" from the screen → Applied + tracker row', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(240_000);
  const { page } = h;
  const job = (await queued(page)).find((i) => i.job.url === HOOT_DEV)!.job;
  await prepareInUi(page, job);
  await page.getByTestId('approve').click();
  await page.getByTestId('action-fill').click();
  await expect(page.getByTestId('fill-result')).toContainText('Form filled, not submitted', { timeout: 60_000 });
  await flow(h.app, async (f) => {
    await (f['pages'] as { close(): Promise<void> }[]).at(-1)!.close();
  });
  // The sidebar tells the user something waits for an answer.
  await expect(nav(page, 'Applications')).toContainText('waiting for your answer', { timeout: 30_000 });
  await nav(page, 'Applications').click();
  const prompt = page.getByTestId('pending-confirmations');
  await expect(prompt).toContainText(`Did you submit your application for ${job.title} at Hootsuite?`);
  await prompt.getByRole('button', { name: /^No, I did not submit/ }).click();
  await expect(prompt).toHaveCount(0);
  await expect(page.getByTestId('group-filled')).toContainText(job.title);
  await expect(nav(page, 'Applications')).not.toContainText('waiting for your answer');

  await page.getByRole('button', { name: new RegExp(`^Open ${escapeRe(job.title)} at Hootsuite`) }).click();
  await expect(page.getByTestId('action-fill')).toHaveText(/Fill the form again/);
  await page.getByTestId('action-mark_applied').click();
  await expect(page.locator('.review-badges')).toContainText('Applied');
  const appl = (await page.evaluate(() => window.rozgar.applications.list())).find((i) => i.application.jobId === job.id)!.application;
  await expect.poll(() => excel(h.trackerDir, 'read')[`RZ-${appl.id}`]?.status, { timeout: 30_000 }).toBe('Applied');
  // Submitted: nothing can change any more.
  await page.getByRole('tab', { name: /Cover letter/ }).click();
  await expect(page.getByTestId('edit-letter')).toHaveCount(0);
});

test('B3-A06: Interview set in Tracker.xlsx does not show in the open Applications list after a sync (stale until the user leaves and comes back)', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(120_000);
  const { page } = h;
  const applied = (await page.evaluate(() => window.rozgar.applications.list({ statuses: ['Applied'] })))[0]!;
  await nav(page, 'Applications').click();
  await expect(page.getByTestId('group-Applied')).toContainText(applied.jobTitle);
  excel(h.trackerDir, 'setStatus', { id: applied.application.trackerRowId!, status: 'Interview' });
  // What switching back to the window does in main (the 'focus' trigger), without the 30 s throttle.
  await flow(h.app, async (f) => (f['services'] as { sync: { sync(t: string): Promise<unknown> } }).sync.sync('manual'));
  await expect.poll(async () => (await page.evaluate(() => window.rozgar.applications.list({ statuses: ['Interview'] }))).length).toBe(1);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByTestId('group-Interview')).toContainText(applied.jobTitle, { timeout: 10_000 });
});

test('B3-A07 (fixed): the review screen opens the generated resume and cover-letter PDF (shell.openPath stubbed)', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  const { page, app } = h;
  // Never the real viewer: main's `shell.openPath` records the path it would open.
  await app.evaluate(({ shell }) => {
    const g = globalThis as Record<string, unknown>;
    g['__openedPaths'] = [];
    shell.openPath = (p: string) => {
      (g['__openedPaths'] as string[]).push(p);
      return Promise.resolve('');
    };
  });
  await nav(page, 'Applications').click();
  await page.getByRole('button', { name: /^Open .* at Geotab/ }).first().click();
  await expect(page.getByTestId('resume-diff')).toBeVisible();
  await page.getByRole('button', { name: 'Open resume PDF' }).click();
  await expect.poll(() => mainGlobal<string[]>(app, '__openedPaths')).toHaveLength(1);
  const artifactsDir = realpathSync(join(h.userData, 'artifacts'));
  const [resume] = await mainGlobal<string[]>(app, '__openedPaths');
  expect(resume!.startsWith(artifactsDir + sep)).toBe(true);
  expect(resume).toMatch(/\.pdf$/);
  expect(readFileSync(resume!).subarray(0, 5).toString('latin1')).toBe('%PDF-');
  await page.getByRole('tab', { name: /Cover letter/ }).click();
  const letterButton = page.getByRole('button', { name: 'Open cover-letter PDF' });
  // With a TeX engine and a master resume the letter PDF is built too.
  await letterButton.click();
  await expect.poll(() => mainGlobal<string[]>(app, '__openedPaths')).toHaveLength(2);
  const letter = (await mainGlobal<string[]>(app, '__openedPaths'))[1]!;
  expect(letter.startsWith(artifactsDir + sep)).toBe(true);
  expect(letter).toMatch(/\.pdf$/);
  expect(letter).not.toBe(resume);
  expect(readFileSync(letter).subarray(0, 5).toString('latin1')).toBe('%PDF-');
  // The renderer can name only an application and a kind, never a path.
  const bad = await page.evaluate(() =>
    (window.rozgar.applications as unknown as { openArtifact: (i: unknown) => Promise<unknown> })
      .openArtifact({ applicationId: 1, kind: 'resume_pdf', path: '/etc/hosts' })
      .then(
        () => 'opened',
        (e: Error) => e.message,
      ),
  );
  expect(bad).not.toBe('opened');
  expect((await mainGlobal<string[]>(app, '__openedPaths')).every((p) => p.startsWith(artifactsDir + sep))).toBe(true);
});

test('no renderer errors and no unexpected requests during the run', async () => {
  expect(h.consoleErrors.filter((e) => !/Download the React DevTools/.test(e))).toEqual([]);
  // Question-API misses for postings without fixtures are allowed (as in M3-5); nothing else.
  expect(await flow(h.app, (f) => (f['unknown'] as string[]).filter((u) => !/api\.(lever|ashbyhq)\.co/.test(u)))).toEqual([]);
});
