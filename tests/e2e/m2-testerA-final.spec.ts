/**
 * Tester A, M2 final retest, the wired (unpackaged) app end to end through `window.rozgar`:
 *
 * - B2-A03: SECURITY §4.6 daily soft cap under concurrency across the browser and email channels
 *   (one slot, a browser fill and a Gmail draft at once → exactly one acts); the slot is kept after a
 *   successful fill and released by a fill that acted on nothing (form structure check failed).
 * - B2-07: "Did you submit?" after a real Rozgar-browser fill: the page closed, the user left the ATS,
 *   the watch timed out → `applications.pendingConfirmations` lists it; dismiss keeps `filled`; a
 *   re-fill or a re-prepare clears it; `markApplied` clears it (DB `Applied` + Tracker.xlsx row).
 * - B2-A01: once Applied, re-prepare / fill / a late "Did you submit?" / tracker sync never move it back.
 * - B2-R08: `data.wipe` returns `{ ok: true, gmailRevoked }` for connected + revoked, connected +
 *   revoke refused by Google, never connected; every variant still deletes the Rozgar browser
 *   profile, the Gmail token file, the DB and the artifacts, and keeps the user's Tracker.xlsx.
 *
 * Fixture sources, fake Google and a scripted MockProvider only (`tests/integration/m2/testerA/
 * final-seams.ts`); every launch goes through the unified net guard (`launchGuarded`); mock keychain;
 * Touch ID, dialogs, `shell.openExternal` and relaunch stubbed in main before any call.
 */
import { readFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from './net-guard';
import { build } from 'vite';
import type { Page as BrowserPage } from 'playwright-core';
import type { ReviewItem } from '../../src/shared/contracts';
import { detectTexEngine } from '../../src/main/resume/compiler';
import { FAKE_CLIENT } from '../helpers/fake-google';
import { defaultPages, startAtsMockServer, type AtsMockServer } from '../helpers/ats-mock-server';
import { appRoot, guardAttempts, launchGuarded } from './m2-testerA-launch';

test.describe.configure({ mode: 'serial' });

const HOOTSUITE_DEV = 'https://job-boards.greenhouse.io/hootsuite/jobs/8359647';
const strip = (u: string) => u.replace(/^https:\/\//, '');
const GMAIL_CLIENT_ID = '123456789012-abcdefghij0123456789klmnopqrstuv.apps.googleusercontent.com';

/** Every Geotab / Ada posting of the recorded boards, served with the recorded Greenhouse form. */
function servedPostings(): string[] {
  const urls: string[] = [HOOTSUITE_DEV];
  for (const f of ['greenhouse-geotab.json', 'greenhouse-ada18.json']) {
    const j = JSON.parse(readFileSync(join(appRoot, 'tests', 'fixtures', 'sources', 'recorded', f), 'utf8')) as { jobs: { absolute_url: string }[] };
    urls.push(...j.jobs.map((x) => x.absolute_url));
  }
  return urls;
}

let dir: string;
let seamsFile: string;
let server: AtsMockServer;
let app: ElectronApplication;
let page: Page;
let hasTex = false;
let served: string[];

async function launch(userData: string, trackerDir: string): Promise<void> {
  ({ app, page } = await launchGuarded({
    userData,
    env: { ROZGAR_E2E_SEAMS: seamsFile, ROZGAR_E2E_FIXTURES: join(appRoot, 'tests', 'fixtures'), ROZGAR_E2E_ATS_ORIGIN: server.origin },
  }));
  closed = false;
  await app.evaluate(({ dialog, app: electronApp }, paths) => {
    const g = globalThis as Record<string, unknown>;
    dialog.showOpenDialog = ((_w: unknown, o: Electron.OpenDialogOptions) =>
      Promise.resolve({ canceled: false, filePaths: [o.properties?.includes('openDirectory') ? paths.tracker : paths.tex] })) as typeof dialog.showOpenDialog;
    // Wipe ends with relaunch + exit: keep the process up so the spec can read data.wipe's result.
    g['__exited'] = false;
    electronApp.exit = (() => {
      g['__exited'] = true;
    });
  }, { tex: join(appRoot, 'tests', 'fixtures', 'resume', 'master.tex'), tracker: trackerDir });
}

let closed = true;
async function closeApp(): Promise<void> {
  if (!app || closed) return;
  closed = true;
  const proc = app.process();
  await Promise.race([app.close().catch(() => undefined), new Promise((r) => setTimeout(r, 10_000))]);
  if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  hasTex = (await detectTexEngine()) !== null;
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-testerA-final-'));
  await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      outDir: join(dir, 'seams'),
      emptyOutDir: false,
      minify: false,
      target: 'node22',
      ssr: join(appRoot, 'tests', 'integration', 'm2', 'testerA', 'final-seams.ts'),
      rollupOptions: { output: { entryFileNames: 'seams.mjs', format: 'es' } },
    },
    ssr: { noExternal: true, external: ['electron'] },
  });
  seamsFile = join(dir, 'seams', 'seams.mjs');
  served = servedPostings();
  const pages = { ...defaultPages() } as Record<string, string>;
  for (const u of served) {
    pages[strip(u)] = 'greenhouse-hootsuite.html';
    pages[`${strip(u)}/confirmation`] = 'greenhouse-confirmation.html';
  }
  server = await startAtsMockServer(pages);
  mkdirSync(join(dir, 'tracker'));
  await launch(join(dir, 'userData'), join(dir, 'tracker'));
});

test.afterAll(async () => {
  await closeApp();
  await server?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const r = <T>(fn: () => Promise<T>) => page.evaluate(fn);
const err = (p: Promise<unknown>) => p.then((x) => (x as { outcome?: string }).outcome ?? 'resolved', (e: Error) => e.message);
async function queue(): Promise<ReviewItem[]> {
  return (await r(() => window.rozgar.jobs.list({ reviewStates: ['queued'], limit: 100 }))).items;
}
const pending = () => r(() => window.rozgar.applications.pendingConfirmations());
const statusOf = async (id: number) => (await page.evaluate((a) => window.rozgar.applications.get({ applicationId: a }), id)).application.status;
const fill = (jobId: number) => page.evaluate((id) => window.rozgar.applications.fill({ jobId: id }), jobId);
/** Prepare, then approve the new revision like the user (M3-0b gate; this M2 spec predates it). */
const prepare = (jobId: number) =>
  page.evaluate(async (id) => {
    const p = await window.rozgar.applications.prepare({ jobId: id });
    await window.rozgar.applications.approve({ applicationId: p.application.id, revision: p.application.revision });
    return p;
  }, jobId);
const pageCount = () => app.evaluate(() => (globalThis as unknown as { __flow: { pages: unknown[] } }).__flow.pages.length);
const closeLastPage = () =>
  app.evaluate(async () => {
    await (globalThis as unknown as { __flow: { pages: BrowserPage[] } }).__flow.pages.at(-1)!.close();
  });
async function setLimits(cap: number, cooldownDays: number): Promise<void> {
  const s = (await r(() => window.rozgar.settings.get())).settings;
  await page.evaluate(([cur, c, d]) => window.rozgar.settings.set({ discovery: { ...cur.discovery, dailySoftCap: c, companyCooldownDays: d } }), [s, cap, cooldownDays] as const);
}
async function connectGmail(): Promise<void> {
  await page.evaluate((id) => window.rozgar.secrets.set({ name: 'gmail_client_id', value: id }), GMAIL_CLIENT_ID);
  await page.evaluate((secret) => window.rozgar.secrets.set({ name: 'gmail_client_secret', value: secret }), FAKE_CLIENT.clientSecret);
  expect((await r(() => window.rozgar.gmail.connect())).connected).toBe(true);
}
/** Runs data.wipe from the renderer; returns its result (app.exit is stubbed, so the IPC reply arrives). */
async function wipe(): Promise<unknown> {
  const res = await page.evaluate(() => window.rozgar.data.wipe({ confirm: 'WIPE' }).then((x) => x, (e: Error) => `error: ${e.message}`));
  await expect.poll(() => app.evaluate(() => (globalThis as Record<string, unknown>)['__exited'])).toBe(true);
  return res;
}
function expectWiped(userData: string, trackerDir: string): void {
  for (const p of ['apply-browser', 'gmail.enc.json', 'artifacts', 'data', 'db.key.enc', 'secrets.enc.json']) expect(existsSync(join(userData, p)), p).toBe(false);
  expect(existsSync(join(trackerDir, 'Tracker.xlsx'))).toBe(true);
}

test('setup: profile, master resume, tracker folder, Gmail; discovery fills the queue from fixtures', async () => {
  test.setTimeout(120_000);
  const s = (await r(() => window.rozgar.settings.get())).settings;
  await page.evaluate(
    (cur) =>
      window.rozgar.settings.set({
        discovery: {
          ...cur.discovery,
          scheduleTimes: [],
          sources: { greenhouse: { enabled: true }, lever: { enabled: false }, ashby: { enabled: false }, adzuna: { enabled: true }, jooble: { enabled: false }, jobbank: { enabled: false }, smartrecruiters: { enabled: false }, workable: { enabled: false }, recruitee: { enabled: false }, workday: { enabled: false } },
          searches: [{ label: 'Dev', keywords: ['developer'], roleFamily: 'tech', provinces: ['ON'], remoteCanadaOk: false }],
        },
        ai: { ...cur.ai, localOnly: false, providerByTask: { score: 'mock', tailor: 'mock', cover_letter: 'mock', answer: 'mock' } },
      }),
    s,
  );
  await r(() => window.rozgar.secrets.set({ name: 'adzuna_app_id', value: 'e2e-app-id' }));
  await r(() => window.rozgar.secrets.set({ name: 'adzuna_app_key', value: 'e2e-app-key-000' }));
  await r(() =>
    window.rozgar.profile.set({
      contact: { firstName: 'Jordan', lastName: 'Testperson', email: 'jordan.testperson@example.com', phone: '+1 416 555 0100', city: 'Toronto', province: 'ON' },
      workAuthorization: 'citizen',
      requiresSponsorship: false,
      links: { linkedin: 'https://www.linkedin.com/in/jordan-testperson-example', github: null, portfolio: null, other: [] },
    }),
  );
  expect(await r(() => window.rozgar.content.importTex())).not.toBeNull();
  expect(await r(() => window.rozgar.settings.chooseTrackerFolder())).toEqual({ folder: join(dir, 'tracker') });
  await connectGmail();
  expect((await r(() => window.rozgar.discovery.runNow())).started).toBe(true);
  await expect.poll(async () => (await r(() => window.rozgar.discovery.status())).state, { timeout: 60_000 }).toBe('idle');
  const q = await queue();
  expect(q.map((i) => i.job.url)).toContain(HOOTSUITE_DEV);
  expect(q.filter((i) => served.includes(i.job.url)).length).toBeGreaterThanOrEqual(3);
  expect(guardAttempts()).toEqual([]);
});

let winnerJob = 0;
let loserJob = 0;
let browserJob2 = 0;

test('B2-A03: one slot, a browser fill and a Gmail draft at once → exactly one acts; slot kept on success, released by a fill that acted on nothing', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(240_000);
  const q = await queue();
  const ats = q.filter((i) => served.includes(i.job.url) && i.job.url !== HOOTSUITE_DEV).map((i) => i.job);
  const unserved = q.find((i) => i.job.atsType === 'greenhouse' && !served.includes(i.job.url))?.job;
  const mail = q.find((i) => i.job.applyEmail === 'hiring@northwind.example.ca')!.job;
  expect(ats.length).toBeGreaterThanOrEqual(2);
  expect(unserved, 'a Greenhouse posting without a served form').toBeDefined();
  const [g1, g2] = ats as [ReviewItem['job'], ReviewItem['job']];
  for (const j of [g1, g2, mail, ...(unserved ? [unserved] : [])]) expect((await prepare(j.id)).application.status).toBe('prepared');

  await setLimits(1, 0);
  const [a, b] = await page.evaluate(
    ([x, y]) =>
      Promise.all([x, y].map((id) => window.rozgar.applications.fill({ jobId: id }).then((res) => res.outcome as string, (e: Error) => e.message))),
    [g1.id, mail.id] as const,
  );
  const acted: (string | undefined)[] = [a, b].filter((o) => o === 'browser_filled' || o === 'gmail_draft_created');
  expect(acted, `${a} | ${b}`).toHaveLength(1);
  expect([a, b].find((o) => !acted.includes(o))).toMatch(/today’s limit of 1/);
  winnerJob = a === 'browser_filled' ? g1.id : mail.id;
  loserJob = winnerJob === g1.id ? mail.id : g1.id;
  const drafts = await app.evaluate(() => (globalThis as unknown as { __flow: { google: { drafts: unknown[] } } }).__flow.google.drafts.length);
  expect(drafts).toBe(b === 'gmail_draft_created' ? 1 : 0);
  // Kept on success: the next automated fill (either channel) is refused.
  expect(await err(fill(g2.id))).toMatch(/today’s limit of 1/);
  expect(await err(fill(loserJob))).toMatch(/today’s limit of 1/);

  await setLimits(2, 0);
  if (unserved) {
    // The posting's page is not a form Rozgar knows: nothing is filled and the slot is released.
    const res = await fill(unserved.id);
    expect(res.outcome).toBe('prepare_only');
    expect(res.detail).toMatch(/Nothing was filled/);
    expect(res.application.status).toBe('prepared');
  }
  const second = await fill(g2.id);
  expect(second.outcome).toBe('browser_filled');
  browserJob2 = g2.id;
  // Now two automated actions today: the cap holds.
  expect(await err(fill(loserJob))).toMatch(/today’s limit of 2/);
  expect(server.submitClicks()).toEqual([]);
  expect(server.posts).toEqual([]);
});

test('B2-07: page closed / left the ATS / timeout are listed; dismiss keeps filled; re-fill and re-prepare clear; markApplied clears', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(240_000);
  await setLimits(50, 0);
  const jobId = browserJob2;
  const appId = (await r(() => window.rozgar.applications.list())).find((i) => i.application.jobId === jobId)!.application.id;
  expect(await pending()).toEqual([]);

  // 1. The user closes the filled tab without submitting.
  await closeLastPage();
  await expect.poll(pending).toEqual([expect.objectContaining({ applicationId: appId, reason: 'page_closed' })]);
  expect(await statusOf(appId)).toBe('filled');
  // "No, I did not submit."
  expect(await page.evaluate((id) => window.rozgar.applications.dismissConfirmation({ applicationId: id }), appId)).toEqual({ ok: true });
  expect(await pending()).toEqual([]);
  expect(await statusOf(appId)).toBe('filled');

  // 2. Re-fill, close again → listed; a further re-fill replaces the unanswered entry.
  const before = await pageCount();
  expect((await fill(jobId)).outcome).toBe('browser_filled');
  expect(await pageCount()).toBe(before + 1);
  await closeLastPage();
  await expect.poll(pending).toEqual([expect.objectContaining({ applicationId: appId, reason: 'page_closed' })]);
  expect((await fill(jobId)).outcome).toBe('browser_filled');
  expect(await pending()).toEqual([]);

  // 3. The user follows a link off the ATS (company careers site) → left_ats.
  await app.evaluate(async () => {
    const p = (globalThis as unknown as { __flow: { pages: BrowserPage[] } }).__flow.pages.at(-1)!;
    await p.route('https://careers.example.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>Company careers</body></html>' }));
    await p.goto('https://careers.example.com/jobs');
  });
  await expect.poll(pending).toEqual([expect.objectContaining({ applicationId: appId, reason: 'left_ats' })]);
  expect(await statusOf(appId)).toBe('filled');

  // 4. A re-prepare clears it (new files: the form must be filled again).
  const re = await prepare(jobId);
  expect(re.application.status).toBe('prepared');
  expect(await pending()).toEqual([]);

  // 5. Fill with a short watch → timeout → listed; "Yes, I submitted" → Applied + tracker row; cleared.
  await app.evaluate(() => {
    ((globalThis as Record<string, unknown>)['__confirmation'] as { timeoutMs: number }).timeoutMs = 1_500;
  });
  try {
    expect((await fill(jobId)).outcome).toBe('browser_filled');
    await expect.poll(pending, { timeout: 10_000 }).toEqual([expect.objectContaining({ applicationId: appId, reason: 'timeout' })]);
  } finally {
    await app.evaluate(() => {
      ((globalThis as Record<string, unknown>)['__confirmation'] as { timeoutMs: number }).timeoutMs = 4 * 60 * 60 * 1000;
    });
  }
  const applied = await page.evaluate((id) => window.rozgar.applications.markApplied({ id }), appId);
  expect(applied).toMatchObject({ status: 'Applied', trackerRowId: `RZ-${appId}` });
  expect(await pending()).toEqual([]);
  expect(server.submitClicks()).toEqual([]);
  expect(server.posts).toEqual([]);
});

test('B2-A01: once Applied, re-prepare, fill, a late "did you submit?", markApplied again and a tracker sync never move it back', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(120_000);
  const item = (await r(() => window.rozgar.applications.list({ statuses: ['Applied'] }))).find((i) => i.application.jobId === browserJob2)!;
  const id = item.application.id;
  expect(await err(prepare(browserJob2))).toMatch(/already applied/);
  expect(await err(fill(browserJob2))).toMatch(/already submitted/);
  // A late unconfirmed signal for an applied application is ignored.
  await app.evaluate((_e, a) => {
    (globalThis as unknown as { __flow: { services: { applications: { onUnconfirmed(i: number, r: string): void } } } }).__flow.services.applications.onUnconfirmed(a, 'page_closed');
  }, id);
  expect(await pending()).toEqual([]);
  expect((await page.evaluate((a) => window.rozgar.applications.markApplied({ id: a }), id)).status).toBe('Applied');
  await r(() => window.rozgar.discovery.runNow());
  await expect.poll(async () => (await r(() => window.rozgar.discovery.status())).state, { timeout: 60_000 }).toBe('idle');
  expect(await statusOf(id)).toBe('Applied');
  expect(guardAttempts()).toEqual([]);
});

test('B2-R08: wipe with Gmail connected and Google refusing the revoke → { ok: true, gmailRevoked: false }; everything deleted, Tracker.xlsx kept', async () => {
  test.setTimeout(120_000);
  const userData = join(dir, 'userData');
  const present = hasTex ? ['apply-browser', 'gmail.enc.json', 'artifacts', join('data', 'rozgar.db')] : ['gmail.enc.json', join('data', 'rozgar.db')];
  for (const p of present) expect(existsSync(join(userData, p)), p).toBe(true);
  // Google's revoke endpoint is unreachable. (An `invalid_token` answer counts as revoked: the token
  // is already dead, so that is not a failure.)
  await app.evaluate(() => {
    type T = (req: { url: URL }) => Promise<unknown>;
    const g = (globalThis as unknown as { __flow: { google: { transport: T } } }).__flow.google;
    const orig = g.transport;
    g.transport = (req) => (req.url.pathname === '/revoke' ? Promise.reject(new Error('getaddrinfo ENOTFOUND oauth2.googleapis.com')) : orig(req));
  });
  expect(await wipe()).toEqual({ ok: true, gmailRevoked: false });
  expectWiped(userData, join(dir, 'tracker'));
  await closeApp();
});

for (const variant of ['never connected', 'connected and revoked'] as const) {
  test(`B2-R08: wipe, Gmail ${variant} → { ok: true, gmailRevoked: true }; everything deleted, Tracker.xlsx kept`, async () => {
    test.setTimeout(120_000);
    const userData = join(dir, `userData-${variant.replace(/ /g, '-')}`);
    const trackerDir = join(dir, `tracker-${variant.replace(/ /g, '-')}`);
    mkdirSync(trackerDir);
    await launch(userData, trackerDir);
    expect(await r(() => window.rozgar.settings.chooseTrackerFolder())).toEqual({ folder: trackerDir });
    // The Rozgar browser profile exists (a form page opened once).
    await app.evaluate(async (_e, u) => {
      const s = (globalThis as unknown as { __flow: { services: { browser: { openPage(x: string): Promise<unknown> } } } }).__flow.services;
      await s.browser.openPage(u);
    }, HOOTSUITE_DEV);
    expect(existsSync(join(userData, 'apply-browser'))).toBe(true);
    let token = '';
    if (variant === 'connected and revoked') {
      await connectGmail();
      expect(existsSync(join(userData, 'gmail.enc.json'))).toBe(true);
      token = await app.evaluate(() => [...(globalThis as unknown as { __flow: { google: { refreshTokens: Map<string, unknown> } } }).__flow.google.refreshTokens.keys()][0]!);
    }
    expect(await wipe()).toEqual({ ok: true, gmailRevoked: true });
    if (token) {
      expect(await app.evaluate(() => (globalThis as unknown as { __flow: { google: { revoked: string[] } } }).__flow.google.revoked)).toContain(token);
    }
    expectWiped(userData, trackerDir);
    expect(guardAttempts()).toEqual([]);
    await closeApp();
  });
}
