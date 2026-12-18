/**
 * M4-3, SECURITY §5 "Manual: open DB file without key, inspect logs, inspect Tracker.xlsx", end to end
 * in the real (unpackaged) app: a full mocked session — fixture sources → discovery → prepare
 * (MockProvider, real pdflatex) → approve → fill a mock Greenhouse form in the Rozgar browser (never
 * submits) → the scripted "user" submits → Applied + Tracker.xlsx row; Gmail connect at the fake Google
 * → draft (never sent) → Applied; export through the real `data.export` handler — then the app quits
 * and the profile it left on disk is inspected byte by byte:
 *
 *   - no fixture PII, secret or OAuth token in any file of userData outside the generated documents
 *     (database + WAL, wrapped keys, secrets, Gmail token, logs, Chromium storage of the app window,
 *     the Rozgar browser profile); B4-04 (fixed): the Rozgar browser's profile keeps only its
 *     preference files after the session (no session-restore, autofill, storage, cache or cookies);
 *   - the database is not a plain SQLite file;
 *   - Tracker.xlsx: exactly the allowed columns, none of the PII;
 *   - the export: 0600, only at the chosen path; the chosen folder keeps its mode (B4-02, fixed).
 *
 * Nothing reaches the internet (net guard + the M2 flow seams). Touch ID, dialogs and
 * `shell.openExternal` are stubbed in main; `--use-mock-keychain` keeps the login keychain untouched.
 * Needs a TeX engine for the documents; skipped without one.
 */
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { gunzipSync, inflateRawSync } from 'node:zlib';
import { build } from 'vite';
import type { Page as BrowserPage } from 'playwright-core';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import { detectTexEngine } from '../../src/main/resume/compiler';
import { FAKE_CLIENT } from '../helpers/fake-google';
import { defaultPages, startAtsMockServer, type AtsMockServer } from '../helpers/ats-mock-server';
import { MOCK_KEYCHAIN } from './launch-args';

test.describe.configure({ mode: 'serial' });

const appRoot = join(import.meta.dirname, '..', '..');
const HOOTSUITE_DEV = 'https://job-boards.greenhouse.io/hootsuite/jobs/8359647';
const strip = (u: string) => u.replace(/^https:\/\//, '');

const P = {
  firstName: 'Jordan',
  lastName: 'Testperson',
  email: 'jordan.testperson@example.com',
  phone: '+1 416 555 0137',
  salaryMin: 98765,
  salaryMax: 123457,
  notice: 'NOTICE-e2e-four-weeks-31c7',
  selfDescribe: 'SELFID-e2e-describe-7d40aa',
  saved: 'SAVED-e2e-answer-2b9f1c',
  adzunaId: 'e2e-CANARY-adzuna-id-m43',
  adzunaKey: 'e2e-CANARY-adzuna-key-m43',
};

let dir: string;
let userData: string;
let trackerDir: string;
let exportDir: string;
let server: AtsMockServer;
let app: ElectronApplication;
let page: Page;
let hasTex = false;
let refreshTokens: string[] = [];

const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.isFile() ? [join(d, e.name)] : []));
const needles = () => [
  `${P.firstName} ${P.lastName}`,
  P.lastName,
  P.email,
  P.phone,
  '4165550137',
  '416 555 0137',
  String(P.salaryMin),
  String(P.salaryMax),
  P.notice,
  P.selfDescribe,
  P.saved,
  P.adzunaId,
  P.adzunaKey,
  FAKE_CLIENT.clientSecret,
  ...refreshTokens,
];
const find = (bytes: Buffer, list: readonly string[]) => list.filter((n) => bytes.includes(Buffer.from(n, 'utf8')) || bytes.includes(Buffer.from(n, 'utf16le')));
const r = <T>(fn: () => Promise<T>) => page.evaluate(fn);

test.beforeAll(async () => {
  test.setTimeout(180_000);
  hasTex = (await detectTexEngine()) !== null;
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-m4-3-'));
  userData = join(dir, 'userData');
  trackerDir = join(dir, 'tracker');
  exportDir = join(dir, 'Shared');
  mkdirSync(trackerDir);
  mkdirSync(exportDir);
  chmodSync(exportDir, 0o755);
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
  server = await startAtsMockServer({
    ...defaultPages(),
    [strip(HOOTSUITE_DEV)]: 'greenhouse-hootsuite.html',
    [`${strip(HOOTSUITE_DEV)}/confirmation`]: 'greenhouse-confirmation.html',
  });
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  env['ROZGAR_E2E_SEAMS'] = join(dir, 'seams', 'seams.mjs');
  env['ROZGAR_E2E_FIXTURES'] = join(appRoot, 'tests', 'fixtures');
  env['ROZGAR_E2E_ATS_ORIGIN'] = server.origin;
  app = await electron.launch({ args: [appRoot, `--user-data-dir=${userData}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await app.evaluate(
    ({ dialog, shell, systemPreferences }, paths) => {
      const g = globalThis as Record<string, unknown>;
      g['__opened'] = [];
      const sp = systemPreferences as unknown as Record<string, unknown>;
      sp['canPromptTouchID'] = () => true;
      // Never a real Touch ID / password prompt.
      sp['promptTouchID'] = () => Promise.resolve();
      dialog.showOpenDialog = ((_w: unknown, o: Electron.OpenDialogOptions) =>
        Promise.resolve({ canceled: false, filePaths: [o.properties?.includes('openDirectory') ? paths.tracker : paths.tex] })) as typeof dialog.showOpenDialog;
      dialog.showSaveDialog = (() => Promise.resolve({ canceled: false, filePath: paths.exportFile }));
      dialog.showMessageBox = () => Promise.resolve({ response: 0, checkboxChecked: false });
      shell.openExternal = (url: string) => {
        const flow = g['__flow'] as { google: { browser(u: string): Promise<unknown> } };
        if (url.startsWith('https://accounts.google.com/')) setTimeout(() => void flow.google.browser(url), 20);
        else (g['__opened'] as string[]).push(url);
        return Promise.resolve();
      };
    },
    { tex: join(appRoot, 'tests', 'fixtures', 'resume', 'master.tex'), tracker: trackerDir, exportFile: join(exportDir, 'Rozgar export') },
  );
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await server?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test('a full mocked session: discovery → prepare → approve → fill → submit → Applied; Gmail draft; export', async () => {
  test.skip(!hasTex, 'needs a TeX engine (pdflatex or tectonic) to build the documents');
  test.setTimeout(300_000);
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
  await page.evaluate((v) => window.rozgar.secrets.set({ name: 'adzuna_app_id', value: v }), P.adzunaId);
  await page.evaluate((v) => window.rozgar.secrets.set({ name: 'adzuna_app_key', value: v }), P.adzunaKey);
  await page.evaluate(
    (p) =>
      window.rozgar.profile.set({
        contact: { firstName: p.firstName, lastName: p.lastName, email: p.email, phone: p.phone, city: 'Toronto', province: 'ON' },
        workAuthorization: 'citizen',
        requiresSponsorship: false,
        salary: { min: p.salaryMin, max: p.salaryMax, currency: 'CAD', period: 'year' },
        noticePeriod: p.notice,
        selfId: { gender: 'self_describe', genderSelfDescribe: p.selfDescribe, indigenous: 'no', visibleMinority: 'prefer_not', disability: 'prefer_not', veteran: 'no' },
        savedAnswers: [{ question: 'Anything else we should know?', answer: p.saved }],
        links: { linkedin: 'https://www.linkedin.com/in/jordan-testperson-example', github: null, portfolio: null, other: [] },
      }),
    P,
  );
  expect(await r(() => window.rozgar.content.importTex())).not.toBeNull();
  expect(await r(() => window.rozgar.settings.chooseTrackerFolder())).toEqual({ folder: trackerDir });

  expect((await r(() => window.rozgar.discovery.runNow())).started).toBe(true);
  await expect.poll(async () => (await r(() => window.rozgar.discovery.status())).state, { timeout: 60_000 }).toBe('idle');
  const queue = (await r(() => window.rozgar.jobs.list({ reviewStates: ['queued'], limit: 100 }))).items;

  // ATS form.
  const ats = queue.find((i) => i.job.url === HOOTSUITE_DEV)!.job;
  const prepared = await page.evaluate((id) => window.rozgar.applications.prepare({ jobId: id }), ats.id);
  await page.evaluate((a) => window.rozgar.applications.approve({ applicationId: a.id, revision: a.revision }), prepared.application);
  expect((await page.evaluate((id) => window.rozgar.applications.fill({ jobId: id }), ats.id)).outcome).toBe('browser_filled');
  await app.evaluate(async () => {
    const p = (globalThis as unknown as { __flow: { pages: BrowserPage[] } }).__flow.pages.at(-1)!;
    await p.click('#application-form button[type="submit"]');
  });
  await expect
    .poll(async () => (await r(() => window.rozgar.applications.list({ statuses: ['Applied'] }))).map((i) => i.application.id), { timeout: 30_000 })
    .toContain(prepared.application.id);

  // Email: Gmail connect at the fake Google, draft (never sent), user confirms.
  await r(() => window.rozgar.secrets.set({ name: 'gmail_client_id', value: '123456789012-abcdefghij0123456789klmnopqrstuv.apps.googleusercontent.com' }));
  await page.evaluate((secret) => window.rozgar.secrets.set({ name: 'gmail_client_secret', value: secret }), FAKE_CLIENT.clientSecret);
  expect(await r(() => window.rozgar.gmail.connect())).toMatchObject({ connected: true });
  const mail = queue.find((i) => i.job.applyEmail === 'hiring@northwind.example.ca')!.job;
  const mp = await page.evaluate((id) => window.rozgar.applications.prepare({ jobId: id }), mail.id);
  await page.evaluate((a) => window.rozgar.applications.approve({ applicationId: a.id, revision: a.revision }), mp.application);
  expect((await page.evaluate((id) => window.rozgar.applications.fill({ jobId: id }), mail.id)).outcome).toBe('gmail_draft_created');
  expect((await page.evaluate((id) => window.rozgar.applications.markApplied({ id }), mp.application.id)).status).toBe('Applied');
  refreshTokens = await app.evaluate(() => [...(globalThis as unknown as { __flow: { google: { refreshTokens: Map<string, unknown> } } }).__flow.google.refreshTokens.keys()]);
  expect(refreshTokens.length).toBeGreaterThan(0);

  // Export through the real handler (re-auth stubbed): only the chosen path, owner-only.
  expect(await r(() => window.rozgar.data.export())).toEqual({ path: join(exportDir, 'Rozgar export.zip') });
  expect(readdirSync(exportDir)).toEqual(['Rozgar export.zip']);
  expect((statSync(join(exportDir, 'Rozgar export.zip')).mode & 0o777).toString(8)).toBe('600');

  // Quit: SQLite checkpoints, logs flush, the Rozgar browser and the tracker process exit.
  await app.close();
});

/** Chrome's session-restore files of the Rozgar browser profile (B4-04). */
const sessionsDir = () => join(userData, 'apply-browser', 'Default', 'Sessions');

test('the profile left on disk holds no plaintext PII, secret or token outside the generated documents', () => {
  test.skip(!hasTex, 'needs a TeX engine');
  const artifacts = join(userData, 'artifacts');
  // B4-04 is checked on its own below.
  const files = walk(userData).filter((f) => !f.startsWith(artifacts) && !f.startsWith(sessionsDir()));
  expect(files.length).toBeGreaterThan(10);
  const leaks = files.flatMap((f) => find(readFileSync(f), needles()).map((n) => `${relative(userData, f)}: ${n}`));
  expect(leaks).toEqual([]);
  // The positive control: the generated documents do carry the user's name (by design, §4.1).
  expect(walk(artifacts).some((f) => find(readFileSync(f), [`${P.firstName} ${P.lastName}`]).length > 0)).toBe(true);
});

// B4-04 (fixed): the Rozgar browser (system Chrome, dedicated profile) kept the filled form — the
// user's name and email — in plaintext in its session-restore files (`Sessions/Session_*`, `Tabs_*`)
// after it quit. Now the site data is cleared through CDP before the browser closes and, after it
// exited, the profile keeps only its preference files (src/main/apply/browser.ts scrubBrowserProfile).
test('B4-04: the Rozgar browser profile keeps no filled form data or site data after the session', () => {
  test.skip(!hasTex, 'needs a TeX engine');
  const browserDir = join(userData, 'apply-browser');
  // The browser ran (the fill above happened in it) ...
  expect(readdirSync(browserDir)).toContain('Local State');
  // ... and left no session-restore (Sessions/, Current/Last Session|Tabs), autofill (Web Data),
  // History, Local/Session Storage, IndexedDB (Snappy LevelDB), cache or cookie (Network/) files:
  // its profile folder holds only the preference files.
  const left = readdirSync(join(browserDir, 'Default'));
  expect(left.filter((f) => f !== 'Preferences' && f !== 'Secure Preferences'), left.join(', ')).toEqual([]);
  // No fixture PII in any file of the Rozgar browser's folder, raw or gzip-inflated.
  const leaks = walk(browserDir).flatMap((f) => {
    const raw = readFileSync(f);
    const hits = new Set(find(raw, needles()));
    for (let i = raw.indexOf(Buffer.from([0x1f, 0x8b])); i !== -1 && i < raw.length; i = raw.indexOf(Buffer.from([0x1f, 0x8b]), i + 2)) {
      try {
        for (const n of find(gunzipSync(raw.subarray(i)), needles())) hits.add(n);
      } catch {
        // Not a gzip member.
      }
    }
    return [...hits].map((n) => `${relative(userData, f)}: ${n}`);
  });
  expect(leaks).toEqual([]);
});

test('the database is not a plain SQLite file; the logs were written and hold none of the PII', () => {
  test.skip(!hasTex, 'needs a TeX engine');
  const db = readFileSync(join(userData, 'data', 'rozgar.db'));
  expect(db.length).toBeGreaterThan(4096);
  expect(db.subarray(0, 16).toString('latin1')).not.toBe('SQLite format 3\0');
  const logs = walk(join(userData, 'logs'));
  const text = logs.map((f) => readFileSync(f, 'utf8')).join('\n');
  expect(text).toMatch(/services started/);
  expect(text.split('\n').filter(Boolean).length).toBeGreaterThan(20);
  expect(logs.flatMap((f) => find(readFileSync(f), needles()))).toEqual([]);
});

/** The cells of the first sheet of an xlsx (stored or deflated entries), with shared strings resolved. */
function xlsxParts(file: string): Record<string, string> {
  const buf = readFileSync(file);
  const parts: Record<string, string> = {};
  let off = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(off + 10);
  off = buf.readUInt32LE(off + 16);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(off + 10);
    const size = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extra = buf.readUInt16LE(off + 30);
    const comment = buf.readUInt16LE(off + 32);
    const local = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    parts[name] = (method === 8 ? inflateRawSync(data) : data).toString('utf8');
    off += 46 + nameLen + extra + comment;
  }
  return parts;
}

test('Tracker.xlsx has exactly the allowed columns and none of the PII', () => {
  test.skip(!hasTex, 'needs a TeX engine');
  const file = join(trackerDir, 'Tracker.xlsx');
  const parts = xlsxParts(file);
  const shared = [...(parts['xl/sharedStrings.xml'] ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => [...m[1]!.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(''));
  const sheet = Object.entries(parts).find(([n]) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))![1];
  const firstRow = /<row[^>]*>([\s\S]*?)<\/row>/.exec(sheet)![1]!;
  const header = [...firstRow.matchAll(/<c r="([A-Z]+)1"([^>]*?)>([\s\S]*?)<\/c>/g)].map((c) => {
    const v = /<v>([\s\S]*?)<\/v>/.exec(c[3]!)?.[1] ?? /<t[^>]*>([\s\S]*?)<\/t>/.exec(c[3]!)?.[1] ?? '';
    return /t="s"/.test(c[2]!) ? shared[Number(v)] : v;
  });
  expect(header).toEqual(['Date', 'Company', 'Position', 'Job Link', 'Job Description', 'Status', 'Rozgar ID']);
  const columns = new Set([...sheet.matchAll(/<c r="([A-Z]+)\d+"/g)].map((m) => m[1]!));
  expect([...columns].every((c) => c.length === 1 && c <= 'G'), [...columns].join(',')).toBe(true);
  expect(shared.filter((x) => /^RZ-\d+$/.test(x ?? ''))).toHaveLength(2);
  const leaks = Object.entries(parts).flatMap(([n, xml]) => find(Buffer.from(xml, 'utf8'), needles()).map((x) => `${n}: ${x}`));
  expect(leaks).toEqual([]);
});

// B4-02 (fixed): data.export writes with writeExportFile, which makes only the file 0600.
test('B4-02: the export leaves the permissions of the chosen folder unchanged', () => {
  test.skip(!hasTex, 'needs a TeX engine');
  expect((statSync(exportDir).mode & 0o777).toString(8)).toBe('755');
});
