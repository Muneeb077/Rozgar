/**
 * M3-4 acceptance through the real (unpackaged) app and its Settings screen:
 *
 *   keys: set → test → replace (one OS prompt per action kind, cancel = nothing changed) → remove,
 *   with canary values that must never appear in the DOM or the accessibility tree;
 *   Gmail: connect at the fake Google, disconnect whose revoke Google does not confirm (B3-01);
 *   cloud AI: turning it on shows the data terms and needs the OS prompt (cancel, then confirm);
 *   sources, tracker folder, export; keyboard; axe light + dark; screenshots; no CSP violations;
 *   wipe last: typed WIPE + OS prompt + native confirm, the "Google didn't confirm" result, and the
 *   Gmail notice after the restart.
 *
 * Nothing reaches the internet: the M2 flow seams answer Adzuna and Google from fakes; the net guard
 * records anything else. Touch ID, every dialog, `shell.openExternal`, `app.relaunch` and `app.exit`
 * are stubbed in main; `--use-mock-keychain` keeps the login keychain untouched.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import { skipFirstRunSetup } from './first-run';
import { defaultPages, startAtsMockServer, type AtsMockServer } from '../helpers/ats-mock-server';
import { FAKE_CLIENT } from '../helpers/fake-google';
import { MOCK_KEYCHAIN } from './launch-args';

test.describe.configure({ mode: 'serial' });

const appRoot = join(import.meta.dirname, '..', '..');
const SCREENS_DIR = join(appRoot, 'docs', 'loop', 'M3', 'screens');
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const DENIED = 'Rozgar could not confirm it is you. Nothing was changed.';

/** Canary values: none may ever be found in the renderer's DOM or accessibility tree. */
const SECRETS = {
  joobleOld: 'e2e-CANARY-jooble-0000-old',
  joobleNew: 'e2e-CANARY-jooble-1111-new',
  adzunaId: 'e2e-CANARY-adzuna-id-2222',
  adzunaKey: 'e2e-CANARY-adzuna-key-3333',
  adzunaId2: 'e2e-CANARY-adzuna-id-4444',
  adzunaKey2: 'e2e-CANARY-adzuna-key-5555',
  gmailId: FAKE_CLIENT.clientId,
  gmailSecret: FAKE_CLIENT.clientSecret,
};

let dir: string;
let userData: string;
let server: AtsMockServer;
let app: ElectronApplication;
let page: Page;
const consoleProblems: string[] = [];

function launchEnv(): Record<string, string> {
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  env['ROZGAR_E2E_SEAMS'] = join(dir, 'seams', 'seams.mjs');
  env['ROZGAR_E2E_FIXTURES'] = join(appRoot, 'tests', 'fixtures');
  env['ROZGAR_E2E_ATS_ORIGIN'] = server.origin;
  return env;
}

async function launch(): Promise<void> {
  app = await electron.launch({ args: [appRoot, `--user-data-dir=${userData}`, MOCK_KEYCHAIN], cwd: appRoot, env: launchEnv() });
  page = await app.firstWindow();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') consoleProblems.push(m.text());
  });
  await page.waitForLoadState('domcontentloaded');
  await skipFirstRunSetup(page);
  await page.evaluate(() => {
    const g = window as unknown as { __csp: string[] };
    g.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => g.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await app.evaluate(
    ({ app: electronApp, dialog, shell, systemPreferences, BrowserWindow }, paths) => {
      const g = globalThis as Record<string, unknown>;
      g['__opened'] = [];
      g['__touch'] = [];
      g['__touchMode'] = 'ok';
      g['__dialog'] = 0;
      g['__messages'] = [];
      g['__exits'] = 0;
      const sp = systemPreferences as unknown as Record<string, unknown>;
      sp['canPromptTouchID'] = () => true;
      // Never a real Touch ID / password prompt: record the reason, answer as the test says.
      sp['promptTouchID'] = (reason: string) => {
        (g['__touch'] as string[]).push(reason);
        return g['__touchMode'] === 'cancel' ? Promise.reject(new Error('User cancelled')) : Promise.resolve();
      };
      dialog.showOpenDialog = (() => Promise.resolve({ canceled: false, filePaths: [paths.tracker] }));
      dialog.showSaveDialog = (() => Promise.resolve({ canceled: false, filePath: paths.export }));
      dialog.showMessageBox = ((...args: unknown[]) => {
        const opts = (args.length > 1 ? args[1] : args[0]) as Electron.MessageBoxOptions;
        (g['__messages'] as string[]).push(String(opts.message));
        return Promise.resolve({ response: g['__dialog'] as number, checkboxChecked: false });
      });
      shell.openExternal = (url: string) => {
        const flow = g['__flow'] as { google: { browser(u: string): Promise<unknown> } };
        // The user consents at the fake Google, which redirects to Rozgar's loopback receiver.
        if (url.startsWith('https://accounts.google.com/')) setTimeout(() => void flow.google.browser(url), 20);
        else (g['__opened'] as string[]).push(url);
        return Promise.resolve();
      };
      // The wipe restarts the app: keep this process up so the renderer can show the result.
      electronApp.relaunch = () => undefined;
      electronApp.exit = () => {
        g['__exits'] = (g['__exits'] as number) + 1;
      };
      BrowserWindow.getAllWindows()[0]?.setContentSize(1024, 700);
    },
    { tracker: join(dir, 'tracker'), export: join(dir, 'export', 'Rozgar export.zip') },
  );
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-m3-4-'));
  userData = join(dir, 'userData');
  mkdirSync(join(dir, 'tracker'));
  mkdirSync(join(dir, 'export'));
  await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      outDir: join(dir, 'seams'),
      emptyOutDir: false,
      minify: false,
      target: 'node22',
      ssr: join(appRoot, 'tests', 'integration', 'm2', 'e2e-seams.ts'),
      rollupOptions: { output: { entryFileNames: 'seams.mjs', format: 'es' } },
    },
    ssr: { noExternal: true, external: ['electron'] },
  });
  server = await startAtsMockServer(defaultPages());
  await launch();
  // No background searches during the run; start in local-only mode (not gated: more private).
  const view = await page.evaluate(() => window.rozgar.settings.get());
  await page.evaluate(
    (cur) =>
      window.rozgar.settings.set({
        discovery: { ...cur.discovery, scheduleTimes: [] },
        ai: { ...cur.ai, localOnly: true, providerByTask: { score: 'ollama', tailor: 'ollama', cover_letter: 'ollama', answer: 'ollama' } },
      }),
    view.settings,
  );
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await server?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const touches = () => app.evaluate(() => (globalThis as Record<string, unknown>)['__touch'] as string[]);
const setTouch = (mode: 'ok' | 'cancel') => app.evaluate((_e, m) => void ((globalThis as Record<string, unknown>)['__touchMode'] = m), mode);
const setDialog = (response: number) => app.evaluate((_e, r) => void ((globalThis as Record<string, unknown>)['__dialog'] = r), response);
const opened = () => app.evaluate(() => (globalThis as Record<string, unknown>)['__opened'] as string[]);

/**
 * Makes the fake Google's revoke endpoint unreachable (or reachable again). The seams transport looks
 * up `google.transport` per request, so replacing it in main takes effect at once.
 */
async function googleRevoke(state: 'unreachable' | 'ok'): Promise<void> {
  await app.evaluate((_e, s) => {
    type Tr = (req: { url: URL }) => Promise<unknown>;
    const google = (globalThis as unknown as { __flow: { google: { transport: Tr; __orig?: Tr } } }).__flow.google;
    google.__orig ??= google.transport;
    const orig = google.__orig;
    google.transport =
      s === 'ok'
        ? orig
        : (req) => (req.url.pathname === '/revoke' ? Promise.reject(new Error('e2e: Google unreachable')) : orig(req));
  }, state);
}

/** No secret value in the markup, attributes, input values, or the accessibility tree. */
async function expectNoSecretsInDom(context: string): Promise<void> {
  const dom = await page.evaluate(
    () => document.documentElement.outerHTML + '\n' + [...document.querySelectorAll('input, textarea')].map((e) => (e as HTMLInputElement).value).join('\n'),
  );
  const tree = await page.locator('body').ariaSnapshot();
  for (const [name, value] of Object.entries(SECRETS)) {
    expect(dom.includes(value), `${name} in the DOM (${context})`).toBe(false);
    expect(tree.includes(value), `${name} in the accessibility tree (${context})`).toBe(false);
  }
  expect(dom).not.toContain('CANARY');
}

/** Waits until no CSS transition runs (colour transitions on buttons would skew the contrast check). */
async function settle(): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(async () => {
        // Two frames: the style change has been applied and any transition it started is visible.
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return document.getAnimations().filter((a) => a.playState === 'running').length;
      }),
    )
    .toBe(0);
}

async function axe(context: string): Promise<void> {
  await settle();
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
  await settle();
}

async function shot(name: string) {
  // M4-4: doc screenshots only on request (ROZGAR_DOC_SCREENS=1), so a normal run leaves the repo clean.
  if (process.env['ROZGAR_DOC_SCREENS'] !== '1') return;
  mkdirSync(SCREENS_DIR, { recursive: true });
  // Close toasts (some expire on their own meanwhile) so the picture shows the screen.
  const dismiss = page.getByRole('button', { name: 'Dismiss message' });
  for (let i = 0; i < 10 && (await dismiss.count()) > 0; i++) await dismiss.first().click({ timeout: 2_000 }).catch(() => undefined);
  await expect(dismiss).toHaveCount(0);
  await page.screenshot({ path: join(SCREENS_DIR, `${name}.png`), animations: 'disabled' });
}

const section = (name: string) => page.getByRole('tab', { name: new RegExp(`^${name.replace(/[&]/g, '\\$&')}(\\s*\\(not saved\\))?$`) });
const card = (id: string) => page.getByTestId(`key-card-${id}`);

async function openSettings(tab: string) {
  await page.keyboard.press('ControlOrMeta+5');
  await expect(page.getByRole('heading', { level: 2, name: 'Settings' })).toBeFocused();
  await section(tab).click();
}

async function addKey(scope: ReturnType<typeof card>, label: string, value: string, replace = false) {
  await scope.getByRole('button', { name: `${replace ? 'Replace' : 'Add'} ${label}` }).click();
  const input = scope.getByLabel(replace ? `New ${label}` : label, { exact: true });
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute('type', 'password');
  await input.fill(value);
  await scope.getByRole('button', { name: replace ? 'Replace key' : 'Save key' }).click();
}

test('keys: set → test → replace (one OS prompt per action kind; cancel changes nothing) → remove', async () => {
  test.setTimeout(90_000);
  await openSettings('Keys & connections');
  const jooble = card('jooble');
  const adzuna = card('adzuna');

  // First-time save: not gated.
  await addKey(jooble, 'Jooble API key', SECRETS.joobleOld);
  await expect(jooble.getByTestId('secret-jooble_api_key')).toContainText('Saved');
  expect(await touches()).toEqual([]);
  await expectNoSecretsInDom('after the first save');

  // Replace with the OS prompt cancelled: main refuses, nothing changes, the field is emptied.
  await setTouch('cancel');
  await addKey(jooble, 'Jooble API key', SECRETS.joobleNew, true);
  await expect(jooble.getByText(DENIED)).toBeVisible();
  await expect(jooble.getByLabel('New Jooble API key', { exact: true })).toHaveValue('');
  expect(await touches()).toEqual(['replace a saved API key']);
  await expectNoSecretsInDom('after a cancelled replace');
  await jooble.getByRole('button', { name: 'Cancel' }).click();
  await expect(jooble.getByRole('button', { name: 'Replace Jooble API key' })).toBeFocused();
  await setTouch('ok');

  // Adzuna: set both, test the connection at the fake Adzuna.
  await expect(adzuna.getByRole('button', { name: 'Test connection' })).toBeDisabled();
  await addKey(adzuna, 'Adzuna App ID', SECRETS.adzunaId);
  await addKey(adzuna, 'Adzuna App key', SECRETS.adzunaKey);
  await expect(adzuna.getByTestId('secret-adzuna_app_key')).toContainText('Saved');
  await adzuna.getByRole('button', { name: 'Test connection' }).click();
  await expect(adzuna.getByText('Connected to Adzuna. The key works.')).toBeVisible({ timeout: 20_000 });
  expect(await touches()).toEqual(['replace a saved API key']);

  // Replace both: one prompt for the action kind (grace window), not one per key.
  await addKey(adzuna, 'Adzuna App ID', SECRETS.adzunaId2, true);
  await expect(page.getByText('Adzuna App ID replaced.')).toBeVisible();
  await addKey(adzuna, 'Adzuna App key', SECRETS.adzunaKey2, true);
  await expect(page.getByText('Adzuna App key replaced.')).toBeVisible();
  expect(await touches()).toEqual(['replace a saved API key', 'replace a saved API key']);
  await expectNoSecretsInDom('after replacing');

  // Remove: its own action kind, one prompt for two removals.
  await adzuna.getByRole('button', { name: 'Remove Adzuna App key' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Remove the Adzuna App key?' });
  await expect(confirm).toContainText('macOS will ask for Touch ID or your password.');
  await confirm.getByRole('button', { name: 'Remove key' }).click();
  await expect(adzuna.getByTestId('secret-adzuna_app_key')).toContainText('Not set');
  await jooble.getByRole('button', { name: 'Remove Jooble API key' }).click();
  await page.getByRole('alertdialog', { name: 'Remove the Jooble API key?' }).getByRole('button', { name: 'Remove key' }).click();
  await expect(jooble.getByTestId('secret-jooble_api_key')).toContainText('Not set');
  expect(await touches()).toEqual(['replace a saved API key', 'replace a saved API key', 'remove a saved API key']);

  const status = (await page.evaluate(() => window.rozgar.settings.get())).status.secretsConfigured;
  expect(status).toMatchObject({ adzuna_app_id: true, adzuna_app_key: false, jooble_api_key: false });
  await expectNoSecretsInDom('after removing');
});

test('Gmail: connect at the fake Google; a disconnect Google does not confirm shows the warning (B3-01)', async () => {
  test.setTimeout(60_000);
  await openSettings('Keys & connections');
  const gmail = page.getByTestId('gmail-card');
  await expect(gmail.getByRole('button', { name: 'Connect Gmail' })).toBeDisabled();
  await addKey(gmail, 'Google OAuth client ID', SECRETS.gmailId);
  await addKey(gmail, 'Google OAuth client secret', SECRETS.gmailSecret);
  await expect(gmail.getByTestId('secret-gmail_client_secret')).toContainText('Saved');
  const before = (await touches()).length;

  await gmail.getByRole('button', { name: 'Connect Gmail' }).click();
  await expect(gmail.getByTestId('gmail-status')).toContainText('Connected', { timeout: 20_000 });
  await expect(gmail.getByTestId('gmail-status')).toContainText('jordan.testperson@example.com');
  expect((await touches()).slice(before)).toEqual(['connect your Gmail account']);
  await expectNoSecretsInDom('after connecting Gmail');

  // Google cannot be reached for the revoke: it is not confirmed.
  await googleRevoke('unreachable');
  await gmail.getByRole('button', { name: 'Disconnect Gmail' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Disconnect Gmail?' });
  await expect(confirm).toContainText('macOS will ask for Touch ID or your password.');
  await confirm.getByRole('button', { name: 'Disconnect' }).click();
  const warning = page.getByTestId('gmail-not-revoked');
  await expect(warning).toContainText("Google didn't confirm revoking Rozgar's access");
  expect((await touches()).slice(before)).toEqual(['connect your Gmail account', 'disconnect your Gmail account']);
  await expect(gmail.getByTestId('gmail-status')).toContainText('Not connected');
  await warning.getByRole('button', { name: 'Open Google account access' }).click();
  await expect.poll(opened).toContain('https://myaccount.google.com/connections');
  await shot('m3-4-gmail-not-revoked-light');
  await warning.getByRole('button', { name: 'Done' }).click();
  expect((await page.evaluate(() => window.rozgar.gmail.status())).connected).toBe(false);
});

test('cloud AI: the data terms come first; the OS prompt decides (cancel, then confirm)', async () => {
  test.setTimeout(60_000);
  await openSettings('AI');
  await expect(page.getByTestId('ai-mode')).toContainText('Nothing leaves this computer');
  await page.getByLabel('Local only: keep everything on this computer').uncheck();
  await page.getByLabel('Provider for resume tailoring').selectOption('claude');
  await page.getByLabel('Claude model for resume tailoring').selectOption('claude-haiku-5-5');
  await expect(page.getByTestId('ai-mode')).toContainText('Some tasks use cloud AI');
  await expect(section('AI')).toHaveText(/not saved/);

  const before = (await touches()).length;
  await setTouch('cancel');
  await page.getByRole('button', { name: 'Save changes' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Turn on cloud AI?' });
  await expect(dialog).toContainText('not used to train its models');
  await expect(dialog).toContainText('macOS will ask for Touch ID or your password.');
  await setTheme('dark');
  await axe('cloud AI dialog (dark)');
  await shot('m3-4-cloud-ai-dark');
  await setTheme('light');
  await dialog.getByRole('button', { name: 'Turn on cloud AI' }).click();
  await expect(page.getByTestId('save-bar')).toContainText(DENIED);
  expect((await page.evaluate(() => window.rozgar.settings.get())).settings.ai.localOnly).toBe(true);
  expect((await touches()).slice(before)).toEqual(['send your resume and job text to a cloud AI']);

  await setTouch('ok');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByRole('alertdialog', { name: 'Turn on cloud AI?' }).getByRole('button', { name: 'Turn on cloud AI' }).click();
  await expect(page.getByTestId('save-bar')).toContainText('All changes are saved.');
  const ai = (await page.evaluate(() => window.rozgar.settings.get())).settings.ai;
  expect(ai).toMatchObject({ localOnly: false, providerByTask: { tailor: 'claude', score: 'ollama' }, claudeModelByTask: { tailor: 'claude-haiku-5-5' } });
  expect((await touches()).slice(before)).toEqual(['send your resume and job text to a cloud AI', 'send your resume and job text to a cloud AI']);

  // The terms link goes to the system browser through main.
  await page.getByTestId('cloud-terms').getByRole('button', { name: "Anthropic's commercial terms" }).click();
  await expect.poll(opened).toContain('https://www.anthropic.com/legal/commercial-terms');
});

test('sources, tracker folder, AI usage and export', async () => {
  await openSettings('Sources & filters');
  await page.getByLabel('Jooble').check();
  await expect(page.getByText('Jooble is skipped until its key is saved.')).toBeVisible();
  await page.getByLabel('Daily limit').fill('15');
  await page.getByLabel('Junior', { exact: true }).check();
  await page.getByLabel('Cities').fill('Toronto, Ottawa');
  await page.getByRole('button', { name: 'Add a search' }).click();
  const editor = page.getByTestId('search-editor');
  await editor.getByLabel('Name').fill('Junior developer');
  await editor.getByLabel(/^Keywords/).fill('junior, developer');
  await editor.getByLabel('Ontario').check();
  await editor.getByRole('button', { name: 'Add search' }).click();
  await expect(page.getByTestId('saved-searches')).toContainText('Keywords: junior developer. Tech jobs in ON, plus remote in Canada.');

  // Leaving with unsaved changes asks first.
  await page.keyboard.press('ControlOrMeta+1');
  await page.getByRole('button', { name: 'Stay on this screen' }).click();
  await expect(section('Sources & filters')).toHaveText(/not saved/);

  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByTestId('save-bar')).toContainText('All changes are saved.');
  const d = (await page.evaluate(() => window.rozgar.settings.get())).settings.discovery;
  expect(d).toMatchObject({ dailySoftCap: 15, sources: { jooble: { enabled: true } }, filters: { levels: ['junior'], cities: ['Toronto', 'Ottawa'] } });
  expect(d.searches).toEqual([{ label: 'Junior developer', keywords: ['junior', 'developer'], roleFamily: 'tech', provinces: ['ON'], remoteCanadaOk: true }]);
  await page.getByRole('heading', { level: 2, name: 'Settings' }).scrollIntoViewIfNeeded();
  await shot('m3-4-sources-light');

  await section('Tracker').click();
  await page.getByRole('button', { name: 'Choose folder…' }).click();
  await expect(page.getByTestId('tracker-folder')).toHaveText(join(dir, 'tracker'));

  await section('AI usage').click();
  await expect(page.getByText('No AI requests in this period.')).toBeVisible();

  await section('Your data').click();
  // B3-B05: the export asks for Touch ID / the password first (stubbed); a cancel exports nothing.
  await expect(page.getByTestId('export-reauth-hint')).toContainText('macOS will ask for Touch ID or your password.');
  const before = (await touches()).length;
  await setTouch('cancel');
  await page.getByRole('button', { name: 'Export…' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Nothing was exported' })).toContainText('Rozgar could not confirm it is you. Nothing was exported.');
  expect(existsSync(join(dir, 'export', 'Rozgar export.zip'))).toBe(false);
  await setTouch('ok');
  await page.getByRole('button', { name: 'Export…' }).click();
  await expect(page.getByTestId('export-path')).toContainText('Rozgar export.zip');
  expect((await touches()).slice(before)).toEqual([
    'export your data including encrypted profile fields',
    'export your data including encrypted profile fields',
  ]);
  expect(existsSync(join(dir, 'export', 'Rozgar export.zip'))).toBe(true);
  // The export never holds a key.
  const zip = readFileSync(join(dir, 'export', 'Rozgar export.zip'));
  for (const v of Object.values(SECRETS)) expect(zip.includes(v)).toBe(false);
});

test('keyboard: sections by arrow keys; add a key and cancel with Escape', async () => {
  await openSettings('Sources & filters');
  await section('Sources & filters').focus();
  await page.keyboard.press('ArrowRight');
  // M5-4: the Watchlist section follows Sources & filters.
  await expect(section('Watchlist')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(section('AI')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(section('Keys & connections')).toBeFocused();
  await expect(section('Keys & connections')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('tabpanel')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(card('anthropic').getByRole('button', { name: 'Add Anthropic API key' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(card('anthropic').getByLabel('Anthropic API key', { exact: true })).toBeFocused();
  await page.keyboard.type('e2e-CANARY-typed-then-cancelled');
  await page.keyboard.press('Escape');
  await expect(card('anthropic').getByRole('button', { name: 'Add Anthropic API key' })).toBeFocused();
  const dom = await page.evaluate(() => document.documentElement.outerHTML);
  expect(dom).not.toContain('CANARY');
  await section('Keys & connections').focus();
  await page.keyboard.press('End');
  await expect(section('Your data')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('tabpanel')).toBeFocused();
  // M4-1: "Keep generated files for" comes first (its Discard / Save stay disabled until a change).
  await page.keyboard.press('Tab');
  await expect(page.getByRole('spinbutton', { name: 'Keep generated files for' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Export…' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Type WIPE to confirm')).toBeFocused();
  await page.keyboard.press('Tab');
  // "Delete everything…" stays disabled (not focusable) until WIPE is typed.
  await expect(page.getByRole('button', { name: 'Delete everything…' })).toBeDisabled();
});

test('axe (labels, roles, contrast) on every section in light and dark at 1024×700; screenshots', async () => {
  test.setTimeout(90_000);
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme);
    await openSettings('Sources & filters');
    for (const name of ['Sources & filters', 'AI', 'Keys & connections', 'Tracker', 'AI usage', 'Your data']) {
      await section(name).click();
      await expect(page.getByRole('tabpanel')).toBeVisible();
      await axe(`${name} (${theme})`);
    }
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800));
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme);
    await section('Keys & connections').click();
    await expect(page.getByTestId('gmail-card')).toBeVisible();
    await shot(`m3-4-keys-${theme}`);
  }
  await setTheme('light');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1024, 700));
});

test('no CSP violations or renderer errors so far', async () => {
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
  expect(consoleProblems).toEqual([]);
});

test('wipe: typed WIPE + OS prompt + native confirm; cancel deletes nothing; the Gmail result and the next-start notice', async () => {
  test.setTimeout(120_000);
  // Connected Gmail whose revoke Google will not confirm.
  await openSettings('Keys & connections');
  const gmail = page.getByTestId('gmail-card');
  await gmail.getByRole('button', { name: 'Connect Gmail' }).click();
  await expect(gmail.getByTestId('gmail-status')).toContainText('Connected', { timeout: 20_000 });
  await googleRevoke('unreachable');

  await section('Your data').click();
  const typed = page.getByLabel('Type WIPE to confirm');
  await expect(typed).toHaveAccessibleDescription(/macOS will ask for Touch ID or your password\. Then Rozgar asks once more in a system dialog/);
  const wipe = page.getByRole('button', { name: 'Delete everything…' });
  await typed.fill('wipe');
  await expect(wipe).toBeDisabled();
  await typed.fill('WIPE');
  await expect(wipe).toBeEnabled();

  // Native confirmation answered "Cancel": nothing is deleted.
  const before = (await touches()).length;
  await setDialog(1);
  await wipe.click();
  await expect(page.getByTestId('wipe')).toContainText('Nothing was deleted');
  expect((await touches()).slice(before)).toEqual(['delete all Rozgar data on this computer']);
  expect(await page.evaluate(() => window.rozgar.app.ping())).toBe('pong');

  // Confirmed: within the grace window, no second OS prompt.
  await setDialog(0);
  await wipe.click();
  const done = page.getByTestId('wipe-done');
  await expect(done).toContainText('Rozgar deleted your data on this computer and is restarting', { timeout: 30_000 });
  await expect(page.getByTestId('wipe-gmail-not-revoked')).toContainText("Google didn't confirm revoking Rozgar's Gmail access");
  expect((await touches()).slice(before)).toEqual(['delete all Rozgar data on this computer']);
  const messages = await app.evaluate(() => (globalThis as Record<string, unknown>)['__messages'] as string[]);
  expect(messages.filter((m) => m === 'Delete all Rozgar data on this computer?')).toHaveLength(2);
  await expect.poll(() => app.evaluate(() => (globalThis as Record<string, unknown>)['__exits'] as number)).toBe(1);
  expect(existsSync(join(userData, 'secrets.enc.json'))).toBe(false);
  expect(existsSync(join(userData, 'pending-notices.json'))).toBe(true);

  // Next start: the reminder waits in the notice bar.
  await app.close();
  await launch();
  const bar = page.getByTestId('notice-bar');
  await expect(bar).toContainText('Gmail access', { timeout: 30_000 });
  await expect(bar.getByRole('button', { name: 'Open Google account access' })).toBeVisible();
  const view = await page.evaluate(() => window.rozgar.settings.get());
  expect(Object.values(view.status.secretsConfigured).every((v) => !v)).toBe(true);
  await app.close();
});
