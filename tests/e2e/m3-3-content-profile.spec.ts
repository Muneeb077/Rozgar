/**
 * M3-3 acceptance through the real (unpackaged) app and its renderer:
 *
 *   import the fixture .tex (Content screen, stubbed native dialog) → the pool shows entries → edit a
 *   bullet → lock it → GitHub import (local fake) merges without overwriting locked items → portfolio
 *   and text-file imports show untrusted badges → profile saved and re-read.
 *
 * Plus the unsaved-changes guard on both screens, validation messages, keyboard use, axe (labels,
 * roles, contrast) in light and dark at 1024×700, screenshots for docs/loop/M3/screens/, and no CSP
 * violation or renderer error in the console.
 *
 * Nothing reaches the internet: the seams (tests/integration/m3/m3-3-seams.ts) answer GitHub and the
 * portfolio host from fixtures; the net guard records any other attempt. Dialogs and Touch ID are
 * stubbed in main before any call; `--use-mock-keychain` keeps the login keychain untouched.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import { skipFirstRunSetup } from './first-run';
import type { ContentItem } from '../../src/shared/contracts';
import { MOCK_KEYCHAIN } from './launch-args';

test.describe.configure({ mode: 'serial' });

const appRoot = join(import.meta.dirname, '..', '..');
const SCREENS_DIR = join(appRoot, 'docs', 'loop', 'M3', 'screens');
const FIXTURES = join(appRoot, 'tests', 'fixtures');
const TEX = join(FIXTURES, 'resume', 'master.tex');
const NOTES = join(FIXTURES, 'ingest', 'textfile', 'notes.md');
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const BULLET = 'exp-lighthouse-data-systems-2024.b2';
const EDITED = 'Integrated the Beacon tests into the **GitLab CI pipeline** so every merge request runs them (edited in Rozgar).';

let dir: string;
let app: ElectronApplication;
let page: Page;
const consoleProblems: string[] = [];

async function installCspProbe() {
  await page.evaluate(() => {
    const g = window as unknown as { __csp?: string[] };
    if (g.__csp) return;
    g.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => g.__csp!.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
}

/** The file the stubbed native open dialog returns next. */
async function nextDialogFile(path: string | null) {
  await app.evaluate((_e, p) => {
    (globalThis as Record<string, unknown>)['__dialogFile'] = p;
  }, path);
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-m3-3-'));
  await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      outDir: join(dir, 'seams'),
      emptyOutDir: false,
      minify: false,
      target: 'node22',
      ssr: join(appRoot, 'tests', 'integration', 'm3', 'm3-3-seams.ts'),
      rollupOptions: { output: { entryFileNames: 'seams.mjs', format: 'es' } },
    },
    ssr: { noExternal: true, external: ['electron'] },
  });
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  env['ROZGAR_E2E_SEAMS'] = join(dir, 'seams', 'seams.mjs');
  env['ROZGAR_E2E_FIXTURES'] = FIXTURES;
  app = await electron.launch({ args: [appRoot, `--user-data-dir=${join(dir, 'userData')}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  page = await app.firstWindow();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') consoleProblems.push(m.text());
  });
  await page.waitForLoadState('domcontentloaded');
  await skipFirstRunSetup(page);
  await installCspProbe();
  await app.evaluate(({ dialog, shell, systemPreferences, BrowserWindow }) => {
    const g = globalThis as Record<string, unknown>;
    g['__opened'] = [];
    g['__dialogs'] = [];
    const sp = systemPreferences as unknown as Record<string, unknown>;
    sp['canPromptTouchID'] = () => true;
    sp['promptTouchID'] = () => Promise.resolve();
    // Never a real dialog: the spec names the file beforehand (null = the user cancelled).
    dialog.showOpenDialog = ((_w: unknown, o: Electron.OpenDialogOptions) => {
      (g['__dialogs'] as unknown[]).push(o.filters ?? []);
      const file = g['__dialogFile'] as string | null | undefined;
      return Promise.resolve(file ? { canceled: false, filePaths: [file] } : { canceled: true, filePaths: [] });
    }) as typeof dialog.showOpenDialog;
    dialog.showMessageBox = () => Promise.resolve({ response: 0, checkboxChecked: false });
    shell.openExternal = (url: string) => {
      (g['__opened'] as string[]).push(url);
      return Promise.resolve();
    };
    BrowserWindow.getAllWindows()[0]?.setContentSize(1024, 700);
  });
  // No scheduled discovery during this run (it is not what this spec tests).
  const view = await page.evaluate(() => window.rozgar.settings.get());
  await page.evaluate((cur) => window.rozgar.settings.set({ discovery: { ...cur.discovery, scheduleTimes: [] } }), view.settings);
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const pool = (): Promise<ContentItem[]> => page.evaluate(() => window.rozgar.content.list());
const byId = async (id: string) => (await pool()).find((i) => i.id === id);

async function axe(context: string): Promise<void> {
  await page.evaluate(AXE_SOURCE);
  const violations = await page.evaluate(async () => {
    const a = (window as unknown as { axe: { run(c: Document, o: unknown): Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> } }).axe;
    const r = await a.run(document, { resultTypes: ['violations'] });
    return r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 5).join(' | ')}`);
  });
  expect(violations, `axe violations on ${context}`).toEqual([]);
}

async function setTheme(theme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: theme });
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark');
}

async function shot(name: string, fullPage = false) {
  // M4-4: doc screenshots only on request (ROZGAR_DOC_SCREENS=1), so a normal run leaves the repo clean.
  if (process.env['ROZGAR_DOC_SCREENS'] !== '1') return;
  mkdirSync(SCREENS_DIR, { recursive: true });
  await dismissToasts();
  await page.screenshot({ path: join(SCREENS_DIR, `${name}.png`), animations: 'disabled', fullPage });
}

async function dismissToasts() {
  const buttons = page.getByRole('button', { name: 'Dismiss message' });
  for (let i = 0; i < 20 && (await buttons.count()) > 0; i++) await buttons.first().click({ timeout: 2_000 }).catch(() => undefined);
}

test('content: import the fixture .tex through the native dialog; the pool shows entries', async () => {
  await page.keyboard.press('ControlOrMeta+3');
  await expect(page.getByRole('heading', { level: 2, name: 'Content' })).toBeFocused();
  await expect(page.getByText('Your content pool is empty.')).toBeVisible();

  // Cancelling the dialog changes nothing.
  await nextDialogFile(null);
  await page.getByRole('button', { name: 'Import master resume…' }).click();
  await expect(page.getByTestId('tex-result')).toHaveCount(0);

  await nextDialogFile(TEX);
  await page.getByRole('button', { name: 'Import master resume…' }).click();
  await expect(page.getByTestId('tex-result')).toContainText('Master resume: 31 added, 0 updated, 0 kept as they were.');
  const dialogs = await app.evaluate(() => (globalThis as Record<string, unknown>)['__dialogs'] as { extensions: string[] }[][]);
  expect(dialogs.at(-1)?.flatMap((f) => f.extensions)).toContain('tex');
  await expect(page.getByTestId('master-resume')).toContainText('31 items from master.tex');

  const tabs = page.getByRole('tablist', { name: 'Sections' });
  await expect(tabs.getByRole('tab', { name: /^Experience/ })).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.getByRole('tab', { name: /^Experience/ })).toContainText('2');
  await expect(page.getByTestId('entry-exp-lighthouse-data-systems-2024')).toContainText('Software Developer');
  await expect(page.getByTestId('entry-exp-lighthouse-data-systems-2024')).toContainText('Lighthouse Data Systems, Toronto, ON');
  await expect(page.getByTestId('entry-exp-lighthouse-data-systems-2024').locator('li.bullet')).toHaveCount(4);
  // **bold** is rendered by React as <strong>, never as markup from the source.
  await expect(page.getByTestId(`bullet-${BULLET}`).locator('strong')).toHaveText('GitLab CI pipeline');
  await expect(page.getByTestId('entry-exp-lighthouse-data-systems-2024').getByText('Master resume', { exact: true })).toBeVisible();
  await expect(page.getByTestId('content-pool').getByText('Untrusted source')).toHaveCount(0);

  // Arrow keys move between the section tabs.
  await tabs.getByRole('tab', { name: /^Experience/ }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.getByRole('tab', { name: /^Projects/ })).toBeFocused();
  await expect(page.getByTestId('entry-proj-chess-arena')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('entry-edu-atlantic-coast-university-2019')).toContainText('Faculty of Science Dean’s List');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('entry-skills-backend')).toContainText('Node.js, Express.js');
  await page.keyboard.press('Home');
  await expect(tabs.getByRole('tab', { name: /^Experience/ })).toBeFocused();
  await dismissToasts();
});

test('content: edit a bullet (keyboard, guard), then lock it', async () => {
  const bullet = page.getByTestId(`bullet-${BULLET}`);
  const edit = bullet.getByRole('button', { name: /^Edit bullet: Integrated the tests/ });
  await edit.focus();
  await page.keyboard.press('Enter');
  const editor = page.getByTestId('item-editor');
  const area = editor.getByLabel('Bullet');
  await expect(area).toBeFocused();
  // Escape cancels and returns focus to the Edit button.
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect(edit).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(area).toBeFocused();
  await area.fill('');
  // Validation: an empty bullet is refused with a message on the field.
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor.getByText('Write something in bullet before saving.')).toBeVisible();
  await expect(area).toHaveAttribute('aria-invalid', 'true');
  await area.fill(EDITED);

  // Unsaved-changes guard: leaving asks first; staying keeps the draft.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Profile' }).click();
  const guard = page.getByRole('alertdialog', { name: 'Leave without saving?' });
  await expect(guard).toBeVisible();
  await expect(guard).toContainText('The item you are editing has changes that are not saved yet.');
  await guard.getByRole('button', { name: 'Stay on this screen' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Content' })).toBeVisible();
  await expect(area).toHaveValue(EDITED);

  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor).toHaveCount(0);
  await expect(bullet.locator('.bullet-text')).toHaveText(EDITED.replace(/\*\*/g, ''));
  await expect(bullet.locator('strong')).toHaveText('GitLab CI pipeline');
  expect((await byId(BULLET))?.text).toBe(EDITED);

  await bullet.getByRole('button', { name: /^Lock bullet: Integrated the Beacon/ }).click();
  await expect(bullet.getByText('Locked', { exact: true })).toBeVisible();
  await expect(bullet.getByRole('button', { name: /^Unlock bullet/ })).toBeVisible();
  expect((await byId(BULLET))?.locked).toBe(true);

  // Re-importing the resume keeps the locked, edited bullet.
  await nextDialogFile(TEX);
  await page.getByRole('button', { name: 'Import master resume again…' }).click();
  await expect(page.getByTestId('tex-result')).toContainText('0 added');
  expect(await byId(BULLET)).toMatchObject({ text: EDITED, locked: true });
  await dismissToasts();
});

test('content: GitHub import (local fake) merges without overwriting locked items', async () => {
  const before = await pool();
  const supp = page.getByTestId('supplementary');
  // Client-side validation mirrors the contract regex.
  await supp.getByLabel('GitHub username').fill('-bad-');
  await supp.getByRole('button', { name: 'Import from GitHub' }).click();
  await expect(supp.getByText(/A GitHub username has letters, digits and single hyphens/)).toBeVisible();

  await supp.getByLabel('GitHub username').fill('octocat');
  await supp.getByRole('button', { name: 'Import from GitHub' }).click();
  await expect(page.getByTestId('ingest-result')).toContainText('GitHub user octocat:');
  const after = await pool();
  const gh = after.filter((i) => i.source.kind === 'github');
  expect(gh.length).toBeGreaterThan(0);
  // Every earlier item (resume + the locked, edited bullet) is untouched.
  for (const b of before) expect(after.find((i) => i.id === b.id)).toEqual(b);

  // "Show these items" filters the pool to GitHub; items carry the source and untrusted badges.
  await page.getByTestId('ingest-result').getByRole('button', { name: 'Show these items' }).click();
  await expect(page.getByLabel('Source', { exact: true })).toHaveValue('github');
  await expect(page.getByRole('tab', { name: /^Projects/ })).toHaveAttribute('aria-selected', 'true');
  const spoon = page.getByTestId('entry-gh-octocat-spoon-knife');
  await expect(spoon).toBeVisible();
  await expect(spoon.locator('.entry-head').getByText('GitHub', { exact: true })).toBeVisible();
  await expect(spoon.locator('.entry-head').getByText('Untrusted source')).toBeVisible();
  // Imported text renders as text: no markup from the source becomes elements.
  const tags = await page.getByTestId('content-pool').locator('.entries').evaluate((el) => [...el.querySelectorAll('img, script, iframe, a, style, object, embed')].length);
  expect(tags).toBe(0);

  // Edit and lock one GitHub bullet; edit another one without locking. A re-import keeps the locked
  // one and restores the unlocked one (same-source items update in place).
  const lockedId = 'gh-octocat-hello-world.b1';
  const freeId = 'gh-octocat-spoon-knife.b1';
  for (const [id, text] of [
    [lockedId, 'My first repository, kept as I wrote it.'],
    [freeId, 'A changed description that the next import replaces.'],
  ] as const) {
    const b = page.getByTestId(`bullet-${id}`);
    await b.getByRole('button', { name: /^Edit bullet/ }).click();
    await page.getByTestId('item-editor').getByLabel('Bullet').fill(text);
    await page.getByTestId('item-editor').getByRole('button', { name: 'Save' }).click();
    await expect(b.locator('.bullet-text')).toHaveText(text);
  }
  await page.getByTestId(`bullet-${lockedId}`).getByRole('button', { name: /^Lock bullet/ }).click();
  await expect(page.getByTestId(`bullet-${lockedId}`).getByText('Locked', { exact: true })).toBeVisible();
  const lockedBefore = await byId(lockedId);
  const original = gh.find((i) => i.id === freeId)!.text;

  await page.getByTestId('supplementary').getByRole('button', { name: 'Import from GitHub' }).click();
  await expect(page.getByTestId('ingest-result')).toContainText('0 added, 1 updated');
  expect(await byId(lockedId)).toEqual(lockedBefore);
  expect((await byId(freeId))?.text).toBe(original);
  await expect(page.getByTestId(`bullet-${freeId}`).locator('.bullet-text')).toHaveText(original);
  expect(await byId(BULLET)).toMatchObject({ text: EDITED, locked: true });
  await dismissToasts();
});

test('content: portfolio and text-file imports; add and remove an item', async () => {
  const supp = page.getByTestId('supplementary');
  await supp.getByLabel('Portfolio address').fill('http://portfolio.example.com/');
  await supp.getByRole('button', { name: 'Import portfolio' }).click();
  await expect(supp.getByText('The address must start with https://')).toBeVisible();
  await supp.getByLabel('Portfolio address').fill('https://portfolio.example.com/');
  await supp.getByRole('button', { name: 'Import portfolio' }).click();
  await expect(page.getByTestId('ingest-result')).toContainText('Portfolio: 6 added');

  await nextDialogFile(NOTES);
  await supp.getByRole('button', { name: 'Import a text file…' }).click();
  await expect(page.getByTestId('ingest-result')).toContainText(/Text file: \d+ added/);
  const dialogs = await app.evaluate(() => (globalThis as Record<string, unknown>)['__dialogs'] as { extensions: string[] }[][]);
  expect(dialogs.at(-1)?.flatMap((f) => f.extensions)).toEqual(expect.arrayContaining(['md', 'txt']));
  const items = await pool();
  expect(items.some((i) => i.source.kind === 'portfolio')).toBe(true);
  expect(items.some((i) => i.source.kind === 'textfile')).toBe(true);

  await page.getByTestId('ingest-result').getByRole('button', { name: 'Show these items' }).click();
  await expect(page.getByLabel('Source', { exact: true })).toHaveValue('textfile');
  await expect(page.getByTestId('content-pool').locator('.entries .entry').first().getByText('Text file', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show everything' }).click();

  // Add a skill group by hand, then remove it (confirmation dialog).
  await page.getByRole('tab', { name: /^Skills/ }).click();
  await page.getByRole('button', { name: 'Add skill group' }).click();
  const editor = page.getByTestId('item-editor');
  await expect(editor.getByLabel('Group name')).toBeFocused();
  await editor.getByLabel('Group name').fill('Cloud');
  await editor.getByLabel('Skills').fill('AWS Lambda, DynamoDB');
  await editor.getByRole('button', { name: 'Add' }).click();
  const manual = (await pool()).find((i) => i.fields.title === 'Cloud')!;
  expect(manual).toMatchObject({ section: 'skills', text: 'AWS Lambda, DynamoDB', source: { kind: 'manual' }, locked: false });
  const entry = page.getByTestId(`entry-${manual.id}`);
  await expect(entry.getByText('Added by you', { exact: true })).toBeVisible();
  await entry.getByRole('button', { name: /^Remove Cloud/ }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Remove Cloud?' });
  await expect(confirm).toContainText('This cannot be undone.');
  await confirm.getByRole('button', { name: 'Remove' }).click();
  await expect(entry).toHaveCount(0);
  expect((await pool()).some((i) => i.id === manual.id)).toBe(false);
  await dismissToasts();
});

test('profile: validation, unsaved-changes guard, save and re-read', async () => {
  await page.keyboard.press('ControlOrMeta+4');
  await expect(page.getByRole('heading', { level: 2, name: 'Profile' })).toBeFocused();
  const form = page.getByTestId('profile-form');
  await expect(form.getByLabel('Gender')).toHaveValue('prefer_not');
  await expect(form.getByLabel('Veteran')).toHaveValue('prefer_not');
  await expect(page.getByRole('button', { name: 'Save profile' })).toBeDisabled();

  await form.getByLabel('First name').fill('Jordan');
  await form.getByLabel('Last name').fill('Testperson');
  await form.getByLabel('Email').fill('jordan.testperson@');
  await form.getByLabel('Phone').fill('+1 416 555 0100');
  await form.getByLabel('City').fill('Toronto');
  await form.getByLabel('Province or territory').selectOption('ON');
  await form.getByLabel('GitHub').fill('https://github.com/octocat');
  await form.getByLabel('Status in Canada').selectOption('permanent_resident');
  await form.getByLabel('Do you need visa sponsorship?').selectOption('no');
  await form.getByLabel('Fill in a salary expectation when a form asks').check();
  await form.getByLabel('Minimum (CAD)').fill('90000');
  await form.getByLabel('Maximum (CAD)').fill('80000');
  await form.getByLabel('Willing to relocate?').selectOption('yes');
  await form.getByLabel('Places you would move to').fill('Vancouver, BC\nHalifax, NS');
  await form.getByRole('button', { name: 'Add a saved answer' }).click();
  await expect(form.getByLabel('Question 1', { exact: true })).toBeFocused();
  await form.getByLabel('Question 1', { exact: true }).fill('How did you hear about us?');
  await form.getByLabel('Answer 1', { exact: true }).fill('Through the company careers page.');
  const motivation = 'I want to build tools that people rely on every day, close to the users who depend on them.';
  await form.getByLabel('Cover letter motivation').fill(motivation);
  await expect(form.getByText(`${motivation.length} / 1500 characters`)).toBeVisible();
  await expect(page.getByTestId('profile-motivation')).toContainText('It is never sent to the AI');
  await expect(page.getByTestId('profile-selfid').getByText('Encrypted, never sent to the AI')).toBeVisible();
  await expect(form.getByLabel('Cover letter motivation')).toHaveAttribute('maxlength', '1500');

  // Client-side validation mirrors the contract: bad email, max < min.
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(form.getByText('Enter an email address like name@example.com.')).toBeVisible();
  await expect(form.getByText('The maximum must be at least the minimum.')).toBeVisible();
  await expect(form.getByLabel('Email')).toBeFocused();
  await expect(page.getByTestId('save-bar').getByRole('alert')).toHaveText('2 fields need a fix before you can save.');
  await form.getByLabel('Email').fill('jordan.testperson@example.com');
  await form.getByLabel('Maximum (CAD)').fill('110000');

  // Guard: leaving with unsaved changes asks; staying keeps them.
  await page.keyboard.press('ControlOrMeta+1');
  const guard = page.getByRole('alertdialog', { name: 'Leave without saving?' });
  await expect(guard).toContainText('Your profile has changes that are not saved yet.');
  await guard.getByRole('button', { name: 'Stay on this screen' }).click();
  await expect(form.getByLabel('Email')).toHaveValue('jordan.testperson@example.com');

  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByText('Profile saved.')).toBeVisible();
  await expect(page.getByTestId('save-bar')).toContainText('All changes saved.');

  const saved = await page.evaluate(() => window.rozgar.profile.get());
  expect(saved).toMatchObject({
    contact: { firstName: 'Jordan', lastName: 'Testperson', email: 'jordan.testperson@example.com', phone: '+1 416 555 0100', city: 'Toronto', province: 'ON' },
    links: { github: 'https://github.com/octocat', linkedin: null, portfolio: null, other: [] },
    workAuthorization: 'permanent_resident',
    requiresSponsorship: false,
    salary: { min: 90000, max: 110000, currency: 'CAD', period: 'year' },
    relocation: { willing: true, locations: ['Vancouver, BC', 'Halifax, NS'] },
    selfId: { gender: 'prefer_not', indigenous: 'prefer_not', visibleMinority: 'prefer_not', disability: 'prefer_not', veteran: 'prefer_not' },
    savedAnswers: [{ question: 'How did you hear about us?', answer: 'Through the company careers page.' }],
    letterMotivation: motivation,
  });

  // Re-read: leave (no guard now) and come back; the form shows the stored profile.
  await page.keyboard.press('ControlOrMeta+1');
  await expect(page.getByRole('heading', { level: 2, name: 'Review queue' })).toBeFocused();
  await page.keyboard.press('ControlOrMeta+4');
  await expect(form.getByLabel('Email')).toHaveValue('jordan.testperson@example.com');
  await expect(form.getByLabel('Minimum (CAD)')).toHaveValue('90000');
  await expect(form.getByLabel('Places you would move to')).toHaveValue('Vancouver, BC\nHalifax, NS');
  await expect(form.getByLabel('Question 1', { exact: true })).toHaveValue('How did you hear about us?');
  await expect(form.getByLabel('Cover letter motivation')).toHaveValue(motivation);
  await expect(page.getByRole('button', { name: 'Save profile' })).toBeDisabled();
  await dismissToasts();
});

test('axe (labels, roles, contrast) in light and dark at 1024×700; screenshots', async () => {
  test.setTimeout(90_000);
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme);
    await page.keyboard.press('ControlOrMeta+3');
    await expect(page.getByTestId('content-pool')).toBeVisible();
    await page.getByRole('tab', { name: /^Experience/ }).click();
    await axe(`content (${theme})`);
    await page.getByTestId(`bullet-${BULLET}`).getByRole('button', { name: /^Edit bullet/ }).click();
    await axe(`content with an editor open (${theme})`);
    await page.getByTestId('item-editor').getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('tab', { name: /^Projects/ }).click();
    await axe(`content projects with imports (${theme})`);
    await page.keyboard.press('ControlOrMeta+4');
    await expect(page.getByTestId('profile-form')).toBeVisible();
    await axe(`profile (${theme})`);
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800));
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme);
    await page.keyboard.press('ControlOrMeta+3');
    await page.getByRole('tab', { name: /^Experience/ }).click();
    await page.getByTestId('content-pool').scrollIntoViewIfNeeded();
    await page.locator('.content').evaluate((el) => el.scrollTo(0, 0));
    await shot(`m3-3-content-${theme}`);
    await page.getByRole('tab', { name: /^Projects/ }).click();
    await page.getByTestId('entry-gh-octocat-spoon-knife').scrollIntoViewIfNeeded();
    await shot(`m3-3-content-imports-${theme}`);
    await page.keyboard.press('ControlOrMeta+4');
    await expect(page.getByTestId('profile-form')).toBeVisible();
    await page.getByTestId('profile-work').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await shot(`m3-3-profile-${theme}`);
  }
  await setTheme('light');
});

test('no CSP violations, renderer errors or unexpected requests during the run', async () => {
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
  expect(consoleProblems).toEqual([]);
  expect(await app.evaluate(() => (globalThis as unknown as { __ingest: { unknown: string[] } }).__ingest.unknown)).toEqual([]);
});
