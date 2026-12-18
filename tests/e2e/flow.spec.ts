/**
 * M2 exit, end to end in the real (unpackaged) app through `window.rozgar` (M2-5):
 *
 *   fixture sources → discovery → review queue → prepare (MockProvider, real pdflatex + ATS check)
 *   → fill a mock Greenhouse form in the Rozgar browser (never submits) → the scripted "user" clicks
 *   Submit → confirmation detected → `Applied` in the DB and a row in Tracker.xlsx (written by the
 *   tracker utility process).
 *
 * Plus the email channel (Gmail draft through the fake Google, user confirms) and a prepare-only
 * posting (link opened in the "system browser", user confirms).
 *
 * Nothing reaches the internet: `ROZGAR_E2E_SEAMS` loads tests/integration/m2/e2e-seams.ts (unpackaged
 * builds only), which answers every HTTP request from fixtures / the fake Google, scripts the AI, and
 * routes the Rozgar browser to the local mock ATS server. Touch ID, dialogs and `shell.openExternal`
 * are stubbed in main before any call, so no OS prompt or real browser ever appears.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import { build } from 'vite';
import type { Page as BrowserPage } from 'playwright-core';
import type { ReviewItem } from '../../src/shared/contracts';
import { detectTexEngine } from '../../src/main/resume/compiler';
import { FAKE_CLIENT } from '../helpers/fake-google';
import { defaultPages, startAtsMockServer, type AtsMockServer } from '../helpers/ats-mock-server';
import { MOCK_KEYCHAIN } from './launch-args';

test.describe.configure({ mode: 'serial' });

const appRoot = join(import.meta.dirname, '..', '..');
const HOOTSUITE_DEV = 'https://job-boards.greenhouse.io/hootsuite/jobs/8359647';
const strip = (u: string) => u.replace(/^https:\/\//, '');

let dir: string;
let trackerDir: string;
let seamsFile: string;
let server: AtsMockServer;
let app: ElectronApplication;
let page: Page;
let hasTex = false;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  hasTex = (await detectTexEngine()) !== null;
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-flow-'));
  trackerDir = join(dir, 'tracker');
  mkdirSync(trackerDir);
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
  seamsFile = join(dir, 'seams', 'seams.mjs');
  // The Hootsuite developer posting found by discovery, served with the recorded Hootsuite form.
  server = await startAtsMockServer({
    ...defaultPages(),
    [strip(HOOTSUITE_DEV)]: 'greenhouse-hootsuite.html',
    [`${strip(HOOTSUITE_DEV)}/confirmation`]: 'greenhouse-confirmation.html',
  });
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  env['ROZGAR_E2E_SEAMS'] = seamsFile;
  env['ROZGAR_E2E_FIXTURES'] = join(appRoot, 'tests', 'fixtures');
  env['ROZGAR_E2E_ATS_ORIGIN'] = server.origin;
  app = await electron.launch({ args: [appRoot, `--user-data-dir=${join(dir, 'userData')}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  // Every OS-level surface is stubbed before the first call (no Touch ID, no dialogs, no browser).
  await app.evaluate(
    ({ dialog, shell, systemPreferences }, paths) => {
      const g = globalThis as Record<string, unknown>;
      g['__opened'] = [];
      g['__touch'] = 0;
      const sp = systemPreferences as unknown as Record<string, unknown>;
      sp['canPromptTouchID'] = () => true;
      sp['promptTouchID'] = () => {
        g['__touch'] = (g['__touch'] as number) + 1;
        return Promise.resolve();
      };
      dialog.showOpenDialog = ((_w: unknown, o: Electron.OpenDialogOptions) =>
        Promise.resolve({ canceled: false, filePaths: [o.properties?.includes('openDirectory') ? paths.tracker : paths.tex] })) as typeof dialog.showOpenDialog;
      // Link confirmation ("Open in browser") and any other message box: first button.
      dialog.showMessageBox = () => Promise.resolve({ response: 0, checkboxChecked: false });
      shell.openExternal = (url: string) => {
        const flow = g['__flow'] as { google: { browser(u: string): Promise<unknown> } };
        if (url.startsWith('https://accounts.google.com/')) {
          // The user consents at "Google"; the fake redirects to Rozgar's loopback receiver.
          setTimeout(() => void flow.google.browser(url), 20);
        } else {
          (g['__opened'] as string[]).push(url);
        }
        return Promise.resolve();
      };
    },
    { tex: join(appRoot, 'tests', 'fixtures', 'resume', 'master.tex'), tracker: trackerDir },
  );
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await server?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const r = <T>(fn: () => Promise<T>) => page.evaluate(fn);

/**
 * Tracker.xlsx read and edited with ExcelJS in a separate Node process (ExcelJS does not load under
 * Playwright's module loader), independently of the app's tracker code.
 */
type TrackerRow = { status: string; company: string; position: string };
function excel(op: 'read' | 'setStatus', arg: { id?: string; status?: string } = {}): Record<string, TrackerRow> {
  const script = `
const ExcelJS = require('exceljs');
const [file, op, id, status] = process.argv.slice(1);
(async () => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.worksheets[0];
  const header = ws.getRow(1).values.map((v) => String(v ?? ''));
  const col = (n) => header.indexOf(n);
  const out = {};
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const v = row.values;
    const rid = String(v[col('Rozgar ID')] ?? '');
    if (op === 'setStatus' && rid === id) row.getCell(col('Status')).value = status;
    if (rid) out[rid] = { status: String(row.getCell(col('Status')).value ?? ''), company: String(v[col('Company')] ?? ''), position: String(v[col('Position')] ?? '') };
  });
  if (op === 'setStatus') await wb.xlsx.writeFile(file);
  process.stdout.write(JSON.stringify(out));
})();`;
  const stdout = execFileSync(process.execPath, ['-e', script, join(trackerDir, 'Tracker.xlsx'), op, arg.id ?? '', arg.status ?? ''], { cwd: appRoot, encoding: 'utf8', timeout: 30_000 });
  return JSON.parse(stdout) as Record<string, TrackerRow>;
}
const trackerRows = (): Promise<Record<string, TrackerRow>> => Promise.resolve(excel('read'));

async function queue(): Promise<ReviewItem[]> {
  return (await r(() => window.rozgar.jobs.list({ reviewStates: ['queued'], limit: 100 }))).items;
}

test('setup: settings, profile, master resume, tracker folder; discovery fills the queue from fixtures', async () => {
  test.setTimeout(120_000);
  const view = await r(() => window.rozgar.settings.get());
  const s = view.settings;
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
  const imported = await r(() => window.rozgar.content.importTex());
  expect(imported).not.toBeNull();
  expect((await r(() => window.rozgar.content.list())).length).toBeGreaterThan(10);
  expect(await r(() => window.rozgar.settings.chooseTrackerFolder())).toEqual({ folder: trackerDir });
  expect(existsSync(join(trackerDir, 'Tracker.xlsx'))).toBe(true);

  const started = await r(() => window.rozgar.discovery.runNow());
  expect(started.started).toBe(true);
  await expect.poll(async () => (await r(() => window.rozgar.discovery.status())).state, { timeout: 60_000 }).toBe('idle');
  const [run] = await r(() => window.rozgar.discovery.history({ limit: 1 }));
  expect(run!.state).toBe('succeeded');
  const q = await queue();
  expect(q.map((i) => i.job.url)).toContain(HOOTSUITE_DEV);
  // Nothing tried to reach a host the fixtures do not cover.
  expect(await app.evaluate(() => (globalThis as unknown as { __flow: { unknown: string[] } }).__flow.unknown)).toEqual([]);
});

test('ATS form: prepare → fill (never submits) → user submits → Applied in DB + Tracker.xlsx', async () => {
  test.skip(!hasTex, 'needs a TeX engine (pdflatex or tectonic) to build the resume PDF');
  test.setTimeout(150_000);
  const job = (await queue()).find((i) => i.job.url === HOOTSUITE_DEV)!.job;
  const prepared = await page.evaluate((id) => window.rozgar.applications.prepare({ jobId: id }), job.id);
  expect(prepared.application).toMatchObject({ jobId: job.id, channel: 'ats_form', status: 'prepared' });
  expect(prepared.atsReport.passed).toBe(true);
  expect(prepared.artifacts.map((a) => a.kind)).toContain('resume_pdf');
  // Grounding: the mock's claims that the pool does not support were removed from the letter.
  expect(prepared.coverLetter).not.toMatch(/PhD|Kubernetes/);
  // Re-open without re-tailoring.
  const calls = await app.evaluate(() => (globalThis as unknown as { __flow: { mock: { calls: unknown[] } } }).__flow.mock.calls.length);
  expect(await page.evaluate((id) => window.rozgar.applications.get({ applicationId: id }), prepared.application.id)).toEqual(prepared);
  expect(await app.evaluate(() => (globalThis as unknown as { __flow: { mock: { calls: unknown[] } } }).__flow.mock.calls.length)).toBe(calls);

  // M3-0b: the cover-letter PDF passed the letter ATS check and is stored for upload.
  const letterPdf = prepared.artifacts.find((a) => a.kind === 'cover_letter_pdf');
  expect(letterPdf?.atsReport?.passed).toBe(true);
  // M3-0b approval gate: no fill before the user approves the current revision (enforced in main).
  const pagesBefore = await app.evaluate(() => (globalThis as unknown as { __flow: { pages: unknown[] } }).__flow.pages.length);
  const refused = await page.evaluate((id) => window.rozgar.applications.fill({ jobId: id }).then(() => 'filled', (e: Error) => e.message), job.id);
  expect(refused).toMatch(/Review and approve this application first/);
  expect(await app.evaluate(() => (globalThis as unknown as { __flow: { pages: unknown[] } }).__flow.pages.length)).toBe(pagesBefore);
  expect(prepared.application).toMatchObject({ revision: 1, approvedRevision: null });
  expect(await page.evaluate((a) => window.rozgar.applications.approve({ applicationId: a.id, revision: a.revision }), prepared.application)).toEqual({ ok: true, approvedRevision: 1 });

  const filled = await page.evaluate((id) => window.rozgar.applications.fill({ jobId: id }), job.id);
  expect(filled.outcome).toBe('browser_filled');
  expect(filled.application.status).toBe('filled');

  const form = await app.evaluate(async () => {
    const p = (globalThis as unknown as { __flow: { pages: BrowserPage[] } }).__flow.pages.at(-1)!;
    const m = await p.evaluate(() => (globalThis as unknown as { __atsMock?: { submitClicks: unknown[]; submits: number } }).__atsMock);
    return {
      url: p.url(),
      first: await p.locator('#first_name').inputValue(),
      email: await p.locator('#email').inputValue(),
      resume: await p.locator('#resume').getAttribute('data-mock-file'),
      coverLetter: await p.locator('#cover_letter').getAttribute('data-mock-file'),
      submits: m ? m.submitClicks.length + m.submits : -1,
    };
  });
  expect(form).toMatchObject({
    url: HOOTSUITE_DEV,
    first: 'Jordan',
    email: 'jordan.testperson@example.com',
    resume: 'Jordan Testperson Resume.pdf',
    coverLetter: 'Jordan Testperson Cover Letter.pdf',
    submits: 0,
  });
  expect(server.submitClicks()).toEqual([]);
  expect(server.posts).toEqual([]);
  // Still not applied: only the user submits.
  expect((await page.evaluate((id) => window.rozgar.applications.get({ applicationId: id }), prepared.application.id)).application.status).toBe('filled');

  // The user reviews the form and clicks Submit in the Rozgar browser.
  await app.evaluate(async () => {
    const p = (globalThis as unknown as { __flow: { pages: BrowserPage[] } }).__flow.pages.at(-1)!;
    await p.click('#application-form button[type="submit"]');
  });
  await expect
    .poll(async () => (await r(() => window.rozgar.applications.list({ statuses: ['Applied'] }))).map((i) => i.application.id), { timeout: 30_000 })
    .toContain(prepared.application.id);
  const [applied] = (await r(() => window.rozgar.applications.list({ statuses: ['Applied'] }))).filter((i) => i.application.id === prepared.application.id);
  expect(applied!.application.trackerRowId).toBe(`RZ-${prepared.application.id}`);
  expect(applied!.companyName).toBe('Hootsuite');
  expect(server.posts).toHaveLength(1);
  const rows = await trackerRows();
  expect(rows[`RZ-${prepared.application.id}`]).toEqual({ status: 'Applied', company: 'Hootsuite', position: job.title });
  // The job left the review queue.
  expect((await queue()).map((i) => i.job.id)).not.toContain(job.id);
});

test('email channel: Gmail draft (never sent) → user confirms → Applied + tracker row', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(120_000);
  await r(() => window.rozgar.secrets.set({ name: 'gmail_client_id', value: '123456789012-abcdefghij0123456789klmnopqrstuv.apps.googleusercontent.com' }));
  await page.evaluate((secret) => window.rozgar.secrets.set({ name: 'gmail_client_secret', value: secret }), FAKE_CLIENT.clientSecret);
  const touchBefore = await app.evaluate(() => (globalThis as Record<string, unknown>)['__touch'] as number);
  expect(await r(() => window.rozgar.gmail.connect())).toEqual({ connected: true, email: 'jordan.testperson@example.com' });
  expect(await app.evaluate(() => (globalThis as Record<string, unknown>)['__touch'] as number)).toBe(touchBefore + 1); // re-auth ran (stubbed)
  expect((await r(() => window.rozgar.settings.get())).status.gmail).toEqual({ connected: true, email: 'jordan.testperson@example.com' });

  const job = (await queue()).find((i) => i.job.applyEmail === 'hiring@northwind.example.ca')!.job;
  const prepared = await page.evaluate((id) => window.rozgar.applications.prepare({ jobId: id }), job.id);
  expect(prepared.application.channel).toBe('email');
  // M3-0b gate: approve, then an edit makes a new revision and the draft is refused again.
  const fillMsg = () => page.evaluate((id) => window.rozgar.applications.fill({ jobId: id }).then((x) => x.outcome as string, (e: Error) => e.message), job.id);
  expect(await fillMsg()).toMatch(/Review and approve this application first/);
  await page.evaluate((a) => window.rozgar.applications.approve({ applicationId: a.id, revision: a.revision }), prepared.application);
  const edited = await page.evaluate(
    (a) => window.rozgar.applications.saveDraft({ applicationId: a.id, edits: { coverLetter: `${a.letter}\n\nP.S. Edited by the user.` } }),
    { id: prepared.application.id, letter: prepared.coverLetter },
  );
  expect(edited.application).toMatchObject({ revision: 2, approvedRevision: null });
  expect(await fillMsg()).toMatch(/Review and approve this application first/);
  const stale = await page.evaluate((id) => window.rozgar.applications.approve({ applicationId: id, revision: 1 }).then(() => 'ok', (e: Error) => e.message), prepared.application.id);
  expect(stale).toMatch(/changed since you opened it/);
  await page.evaluate((id) => window.rozgar.applications.approve({ applicationId: id, revision: 2 }), prepared.application.id);
  expect((await app.evaluate(() => (globalThis as unknown as { __flow: { google: { drafts: unknown[] } } }).__flow.google.drafts.length))).toBe(0);
  const res = await page.evaluate((id) => window.rozgar.applications.fill({ jobId: id }), job.id);
  expect(res.outcome).toBe('gmail_draft_created');
  expect(res.application.status).toBe('filled');
  const drafts = await app.evaluate(() => (globalThis as unknown as { __flow: { google: { drafts: { mime: string }[]; requests: { url: URL }[] } } }).__flow.google.drafts.map((d) => d.mime));
  expect(drafts).toHaveLength(1);
  expect(drafts[0]).toMatch(/^To: hiring@northwind\.example\.ca\r?$/m);
  expect(drafts[0]).toMatch(/Content-Type: application\/pdf; name="Jordan Testperson Resume\.pdf"/);
  // The letter is the body (with the approved edit), the resume the only attachment.
  expect(drafts[0]).not.toMatch(/Cover Letter\.pdf/);
  // Only drafts.create (and the profile check) were called on Gmail; nothing was sent.
  const gmailCalls = await app.evaluate(() =>
    (globalThis as unknown as { __flow: { google: { requests: { url: URL; method: string }[] } } }).__flow.google.requests
      .filter((q) => q.url.hostname === 'gmail.googleapis.com')
      .map((q) => `${q.method} ${q.url.pathname}`),
  );
  expect(gmailCalls.every((c) => /\/users\/me\/(drafts|profile)$/.test(c))).toBe(true);
  expect(gmailCalls).toContain('POST /gmail/v1/users/me/drafts');

  const applied = await page.evaluate((id) => window.rozgar.applications.markApplied({ id }), prepared.application.id);
  expect(applied).toMatchObject({ status: 'Applied', trackerRowId: `RZ-${prepared.application.id}` });
  expect((await trackerRows())[`RZ-${prepared.application.id}`]).toMatchObject({ status: 'Applied', company: 'Northwind Analytics' });
});

test('prepare-only: the posting opens in the user’s browser; nothing is filled; user confirms → Applied', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(120_000);
  const job = (await queue()).find((i) => i.job.companyName === 'Contoso Testing')!.job;
  const prepared = await page.evaluate((id) => window.rozgar.applications.prepare({ jobId: id }), job.id);
  expect(prepared.application.channel).toBe('prepare_only');
  const pagesBefore = await app.evaluate(() => (globalThis as unknown as { __flow: { pages: unknown[] } }).__flow.pages.length);
  const res = await page.evaluate((id) => window.rozgar.applications.fill({ jobId: id }), job.id);
  expect(res.outcome).toBe('prepare_only');
  expect(res.application.status).toBe('prepared');
  expect(await app.evaluate(() => (globalThis as Record<string, unknown>)['__opened'])).toEqual([job.applyUrl]);
  expect(await app.evaluate(() => (globalThis as unknown as { __flow: { pages: unknown[] } }).__flow.pages.length)).toBe(pagesBefore);
  const applied = await page.evaluate((id) => window.rozgar.applications.markApplied({ id }), prepared.application.id);
  expect(applied.status).toBe('Applied');
  const rows = await trackerRows();
  expect(Object.keys(rows).sort()).toHaveLength(3);
  expect(rows[`RZ-${prepared.application.id}`]).toMatchObject({ status: 'Applied', company: 'Contoso Testing' });
});

test('tracker read-back: a status the user sets in Tracker.xlsx reaches the app on focus / discovery', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  const [first] = (await r(() => window.rozgar.applications.list({ statuses: ['Applied'] }))).filter((i) => i.companyName === 'Hootsuite');
  excel('setStatus', { id: first!.application.trackerRowId!, status: 'Interview' });
  // A discovery run reads the tracker back (SYSTEM_DESIGN §3.4).
  await r(() => window.rozgar.discovery.runNow());
  await expect
    .poll(async () => (await r(() => window.rozgar.applications.list({ statuses: ['Interview'] }))).map((i) => i.application.id), { timeout: 30_000 })
    .toEqual([first!.application.id]);
  await expect.poll(async () => (await r(() => window.rozgar.discovery.status())).state, { timeout: 60_000 }).toBe('idle');
});

test('B2-02: a workbook bomb that reaches ExcelJS kills only the tracker utility process; main keeps working', async () => {
  test.setTimeout(120_000);
  const res = await app.evaluate(() => (globalThis as unknown as { __flow: { bombs(): Promise<Record<string, unknown>> } }).__flow.bombs());
  expect(res).toMatchObject({ bomb: 'too_large', after: true });
  expect(await r(() => window.rozgar.app.ping())).toBe('pong');
});

test('M3-0b: data.export through the save dialog (no secrets or tokens); app.notices / dismissNotice', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  const target = join(dir, 'export', 'Rozgar export');
  mkdirSync(join(dir, 'export'));
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: file });
  }, target);
  const res = await r(() => window.rozgar.data.export());
  expect(res).toEqual({ path: `${target}.zip` });
  const raw = readFileSync(`${target}.zip`);
  expect(raw.subarray(0, 4).toString('latin1')).toBe('PK\u0003\u0004');
  const text = raw.toString('latin1');
  expect(text).toContain('"format": "rozgar-export"');
  expect(text).toContain('Jordan');
  expect(text).toContain('Tracker.xlsx');
  // The Gmail client secret set in the email test and the fake refresh token never leave the app.
  expect(text).not.toContain(FAKE_CLIENT.clientSecret);
  expect(text).not.toMatch(/refresh_token|refreshToken|1\/\/fake-refresh/);
  // Cancel → null.
  await app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: true, filePath: '' });
  });
  expect(await r(() => window.rozgar.data.export())).toBeNull();

  // Notices: the tracker folder is local (no notice); a re-save as Numbers raises one.
  expect((await r(() => window.rozgar.app.notices())).filter((n) => n.kind.startsWith('tracker'))).toEqual([]);
  const numbers = join(trackerDir, 'Tracker.numbers');
  writeFileSync(numbers, 'numbers');
  const s = (await r(() => window.rozgar.settings.get())).settings;
  await page.evaluate((cur) => window.rozgar.settings.set({ discovery: cur.discovery }), s); // settings change → re-check
  const shown = await r(() => window.rozgar.app.notices());
  const n = shown.find((x) => x.kind === 'tracker_numbers');
  expect(n?.message).toMatch(/Numbers/);
  expect(await page.evaluate((id) => window.rozgar.app.dismissNotice({ id }), n!.id)).toEqual({ ok: true });
  expect((await r(() => window.rozgar.app.notices())).find((x) => x.kind === 'tracker_numbers')).toBeUndefined();
  rmSync(numbers);
});

test('quit: services stop cleanly (tracker utility process and browser gone, app exits)', async () => {
  // The tracker ran in an Electron utility process (B2-02), not in main.
  const before = await app.evaluate(({ app: electronApp }) =>
    electronApp.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, name: `${m.name ?? ''}|${m.serviceName ?? ''}` })),
  );
  // Electron reports the utility process by its display name (`serviceName`) and/or the Node service id.
  const tracker = before.filter((m) => m.type === 'Utility' && /Rozgar Tracker|node\.mojom\.NodeService/.test(m.name));
  expect(tracker.length).toBeGreaterThan(0);
  // The Rozgar browser runs with the profile in userData/apply-browser.
  const profile = join(dir, 'userData', 'apply-browser');
  const browserProcs = () =>
    process.platform === 'win32' ? [] : execFileSync('ps', ['-Ao', 'pid=,args='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(profile));
  // The browser is normally still open from the ATS test. On a GitHub macOS runner it had already
  // exited by this point (CI run after M4); quitting must still leave none behind, so record what
  // `ps` showed instead of failing on the precondition.
  const runningBefore = browserProcs();
  if (runningBefore.length === 0) {
    test.info().annotations.push({ type: 'note', description: `no Rozgar browser process before quit (profile ${profile})` });
  }
  const pid = await app.evaluate(() => process.pid);
  await app.close();
  const alive = (p: number) => {
    try {
      process.kill(p, 0);
      return true;
    } catch {
      return false;
    }
  };
  expect(alive(pid)).toBe(false);
  for (const t of tracker) await expect.poll(() => alive(t.pid), { timeout: 10_000 }).toBe(false);
  await expect.poll(() => browserProcs().length, { timeout: 10_000 }).toBe(0);
});
