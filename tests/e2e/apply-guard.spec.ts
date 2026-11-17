/**
 * Stop-before-submit, mechanism (a) on the real recorded markup: `safeClick` refuses every submit
 * control of every mock ATS form, whatever purpose it is asked for, and still clicks the controls
 * fillers need. The in-page blocker cancels submit clicks and implicit (Enter) submission while armed.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, guardedBrowserArgs, test } from './net-guard';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { armSubmitBlocker, safeClick, SubmitGuardError, type ClickPurpose } from '../../src/main/apply/guard';
import { POSTINGS, startAtsMockServer, type AtsMockServer } from '../helpers/ats-mock-server';

test.describe.configure({ mode: 'serial' });

let server: AtsMockServer;
let context: BrowserContext;
let dir: string;

test.beforeAll(async () => {
  server = await startAtsMockServer();
  dir = mkdtempSync(join(tmpdir(), 'rozgar-guard-e2e-'));
  context = await chromium.launchPersistentContext(dir, {
    channel: 'chrome',
    headless: true,
    // The e2e net guard's proxy + resolver switches (B2-R13) come last and win.
    args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', ...(await guardedBrowserArgs())],
  });
  await server.installRoutes(context);
});
test.afterAll(async () => {
  await context?.close();
  await server?.close();
  rmSync(dir, { recursive: true, force: true });
});

const FORMS: { name: string; url: string; submits: string[] }[] = [
  { name: 'Greenhouse', url: POSTINGS.greenhouseHootsuite, submits: ['#application-form button[type="submit"]'] },
  { name: 'Lever', url: `${POSTINGS.leverPointClickCare}/apply`, submits: ['#btn-submit', '#hcaptchaSubmitBtn'] },
  { name: 'Ashby', url: `${POSTINGS.ashbyWealthsimple}/application`, submits: ['.ashby-application-form-submit-button'] },
];

async function open(url: string): Promise<Page> {
  const page = await context.newPage();
  page.setDefaultTimeout(3_000);
  await page.goto(url);
  return page;
}

const recorded = (page: Page) =>
  page.evaluate(() => {
    const m = (globalThis as unknown as { __atsMock: { submitClicks: unknown[]; submits: number } }).__atsMock;
    return m.submitClicks.length + m.submits;
  });

for (const form of FORMS) {
  test(`${form.name}: safeClick refuses every submit control for every purpose`, async () => {
    const page = await open(form.url);
    for (const sel of form.submits) {
      for (const purpose of ['choice', 'open', 'reveal'] as ClickPurpose[]) {
        await expect(safeClick(page.locator(sel), purpose), `${sel} / ${purpose}`).rejects.toBeInstanceOf(SubmitGuardError);
      }
    }
    // Inner elements of the submit button (its <span> text) are refused too.
    const inner = page.locator(`${form.submits[0]} span`);
    if ((await inner.count()) > 0) await expect(safeClick(inner.first(), 'choice')).rejects.toBeInstanceOf(SubmitGuardError);
    expect(await recorded(page)).toBe(0);
    expect(server.posts).toEqual([]);
    await page.close();
  });
}

test('safeClick still clicks what fillers need (radio, Yes/No toggle, combobox, option, Enter manually)', async () => {
  const lever = await open(`${POSTINGS.leverPointClickCare}/apply`);
  await safeClick(lever.locator('input[type="radio"][value="Yes"]').first(), 'choice');
  expect(await lever.locator('input[type="radio"][value="Yes"]').first().isChecked()).toBe(true);
  await expect(safeClick(lever.locator('input[name="name"]'), 'choice')).rejects.toBeInstanceOf(SubmitGuardError);
  await lever.close();

  const ashby = await open(`${POSTINGS.ashbyWealthsimple}/application`);
  await safeClick(ashby.locator('.ashby-application-form-input-yesno button[data-option="yes"]'), 'choice');
  expect(await ashby.locator('.ashby-application-form-input-yesno').getAttribute('data-mock-value')).toBe('yes');
  await ashby.close();

  const gh = await open(POSTINGS.greenhouseHootsuite);
  await safeClick(gh.locator('#question_69348433'), 'open');
  await safeClick(gh.locator('[id="react-select-question_69348433-listbox"] [role="option"]').first(), 'choice');
  await safeClick(gh.locator('button[data-testid="cover_letter-text"]'), 'reveal');
  // Other buttons are refused: "Attach" opens a file chooser, "Locate me" asks for geolocation.
  await expect(safeClick(gh.locator('button', { hasText: 'Locate me' }), 'reveal')).rejects.toBeInstanceOf(SubmitGuardError);
  await expect(safeClick(gh.locator('button', { hasText: 'Attach' }).first(), 'choice')).rejects.toBeInstanceOf(SubmitGuardError);
  expect(await recorded(gh)).toBe(0);
  await gh.close();
});

test('the armed in-page blocker cancels submit clicks and implicit Enter submission', async () => {
  const page = await open(POSTINGS.greenhouseHootsuite);
  const disarm = await armSubmitBlocker(page);
  // Simulate a regression: something (not safeClick) clicks Submit / presses Enter in a field.
  await page.locator('#first_name').press('Enter');
  await page.locator('#application-form button[type="submit"]').click();
  await page.waitForTimeout(300);
  expect(page.url()).toBe(POSTINGS.greenhouseHootsuite);
  expect(server.posts).toEqual([]);
  expect(await disarm()).toBe(2);
  // The recorder (registered first) still saw the click, so the e2e specs would fail loudly.
  expect(await recorded(page)).toBe(1);
  server.events.length = 0;
  await page.close();
});
