/**
 * Tester A (M2 round 1), the wired app end to end, beyond the M2-5 flow spec:
 *
 * - B2-08 guard: the app runs with `tests/helpers/net-guard-preload.cjs` in main; every non-loopback
 *   DNS lookup / connection is refused and recorded, and the spec asserts none happened.
 * - Concurrent prepares from the renderer share one application.
 * - Crash-resume: the app is SIGKILLed while a prepare waits on the AI; after a relaunch on the same
 *   profile the application is still one `queued` row and the next prepare completes it.
 * - SECURITY §4.6 through IPC: a second automated fill past the daily soft cap is refused,
 *   prepare-only still opens; a concurrent second browser fill is refused as busy.
 * - Wipe: removes the Rozgar browser profile, Gmail token file, DB and artifacts; no Rozgar browser
 *   or tracker process survives; the user's Tracker.xlsx (outside userData) is left alone.
 *
 * Fixture sources and fake Google only (`tests/integration/m2/testerA/e2e-seams.ts`), mock keychain,
 * Touch ID / dialogs / openExternal / relaunch stubbed in main before any call.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from './net-guard';
import { build } from 'vite';
import type { ReviewItem } from '../../src/shared/contracts';
import { detectTexEngine } from '../../src/main/resume/compiler';
import { FAKE_CLIENT } from '../helpers/fake-google';
import { defaultPages, startAtsMockServer, type AtsMockServer } from '../helpers/ats-mock-server';
import { appRoot, clearGuardAttempts, guardActive, guardAttempts, guardSelfTest, launchGuarded } from './m2-testerA-launch';

test.describe.configure({ mode: 'serial' });

const HOOTSUITE_DEV = 'https://job-boards.greenhouse.io/hootsuite/jobs/8359647';
const strip = (u: string) => u.replace(/^https:\/\//, '');

let dir: string;
let userData: string;
let trackerDir: string;
let env: Record<string, string>;
let server: AtsMockServer;
let app: ElectronApplication;
let page: Page;
let hasTex = false;

async function launch(): Promise<void> {
  ({ app, page } = await launchGuarded({ userData, env }));
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = ((_w: unknown, o: Electron.OpenDialogOptions) =>
      Promise.resolve({ canceled: false, filePaths: [o.properties?.includes('openDirectory') ? paths.tracker : paths.tex] })) as typeof dialog.showOpenDialog;
  }, { tex: join(appRoot, 'tests', 'fixtures', 'resume', 'master.tex'), tracker: trackerDir });
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  hasTex = (await detectTexEngine()) !== null;
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-testerA-'));
  userData = join(dir, 'userData');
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
      ssr: join(appRoot, 'tests', 'integration', 'm2', 'testerA', 'e2e-seams.ts'),
      rollupOptions: { output: { entryFileNames: 'seams.mjs', format: 'es' } },
    },
    ssr: { noExternal: true, external: ['electron'] },
  });
  server = await startAtsMockServer({
    ...defaultPages(),
    [strip(HOOTSUITE_DEV)]: 'greenhouse-hootsuite.html',
    [`${strip(HOOTSUITE_DEV)}/confirmation`]: 'greenhouse-confirmation.html',
  });
  env = {
    ROZGAR_E2E_SEAMS: join(dir, 'seams', 'seams.mjs'),
    ROZGAR_E2E_FIXTURES: join(appRoot, 'tests', 'fixtures'),
    ROZGAR_E2E_ATS_ORIGIN: server.origin,
  };
  await launch();
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await server?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const r = <T>(fn: () => Promise<T>) => page.evaluate(fn);
const err = (p: Promise<unknown>) => p.then(() => 'resolved', (e: Error) => e.message);
async function queue(): Promise<ReviewItem[]> {
  return (await r(() => window.rozgar.jobs.list({ reviewStates: ['queued'], limit: 100 }))).items;
}
const browserProcs = () =>
  execFileSync('ps', ['-Ao', 'pid=,args='], { encoding: 'utf8' })
    .split('\n')
    .filter((l) => l.includes(join(userData, 'apply-browser')));

test('B2-08 guard is active in main and the setup + discovery make no non-loopback connection', async () => {
  test.setTimeout(120_000);
  expect(await guardActive(app)).toBe(true);
  expect(await guardSelfTest(app)).toBe('ECONNREFUSED:guard');
  expect(guardAttempts().map((a) => a.target)).toEqual(['192.0.2.1:9']);
  clearGuardAttempts();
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
  expect(await r(() => window.rozgar.settings.chooseTrackerFolder())).toEqual({ folder: trackerDir });
  expect((await r(() => window.rozgar.discovery.runNow())).started).toBe(true);
  await expect.poll(async () => (await r(() => window.rozgar.discovery.status())).state, { timeout: 60_000 }).toBe('idle');
  expect((await queue()).map((i) => i.job.url)).toContain(HOOTSUITE_DEV);
  expect(guardAttempts()).toEqual([]);
  expect(await app.evaluate(() => (globalThis as unknown as { __flow: { unknown: string[] } }).__flow.unknown)).toEqual([]);
});

test('concurrent prepares of one job from the renderer share one application', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(120_000);
  const job = (await queue()).find((i) => i.job.url === HOOTSUITE_DEV)!.job;
  const [a, b] = await page.evaluate((id) => Promise.all([window.rozgar.applications.prepare({ jobId: id }), window.rozgar.applications.prepare({ jobId: id })]), job.id);
  expect(a.application.id).toBe(b.application.id);
  expect(a.application.status).toBe('prepared');
  expect((await r(() => window.rozgar.applications.list())).filter((i) => i.application.jobId === job.id)).toHaveLength(1);
  expect(await app.evaluate(() => (globalThis as Record<string, unknown>)['__tailorCalls'])).toBe(1);
});

test('crash-resume: SIGKILL during a prepare, relaunch, one queued row, the next prepare completes it', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(150_000);
  const job = (await queue()).find((i) => i.job.atsType === 'greenhouse' && i.job.url !== HOOTSUITE_DEV)!.job;
  await app.evaluate(() => {
    (globalThis as Record<string, unknown>)['__hangTailor'] = true;
  });
  const before = (await app.evaluate(() => (globalThis as Record<string, unknown>)['__tailorCalls'])) as number;
  void page.evaluate((id) => window.rozgar.applications.prepare({ jobId: id }), job.id).catch(() => undefined);
  await expect.poll(() => app.evaluate(() => (globalThis as Record<string, unknown>)['__tailorCalls']), { timeout: 30_000 }).toBe(before + 1);
  const queued = (await r(() => window.rozgar.applications.list())).find((i) => i.application.jobId === job.id)!;
  expect(queued.application.status).toBe('queued');

  const proc = app.process();
  const exited = new Promise<void>((resolve) => proc.once('exit', () => resolve()));
  proc.kill('SIGKILL');
  await exited;
  await app.close().catch(() => undefined);

  await launch();
  const after = (await r(() => window.rozgar.applications.list())).filter((i) => i.application.jobId === job.id);
  expect(after).toHaveLength(1);
  expect(after[0]!.application).toMatchObject({ id: queued.application.id, status: 'queued' });
  const p = await page.evaluate((id) => window.rozgar.applications.prepare({ jobId: id }), job.id);
  expect(p.application).toMatchObject({ id: queued.application.id, status: 'prepared' });
  expect(p.atsReport.passed).toBe(true);
  // One revision directory left for that application.
  expect(readdirSync(join(userData, 'artifacts', String(p.application.id)))).toHaveLength(1);
  // The earlier prepared application survived the crash.
  const hoot = (await r(() => window.rozgar.applications.list())).find((i) => i.jobUrl === HOOTSUITE_DEV)!;
  expect(hoot.application.status).toBe('prepared');
  expect(guardAttempts()).toEqual([]);
});

test('§4.6 through IPC: busy second fill; past the daily cap the next automated fill is refused; prepare-only still opens', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(150_000);
  const s = (await r(() => window.rozgar.settings.get())).settings;
  await page.evaluate((cur) => window.rozgar.settings.set({ discovery: { ...cur.discovery, dailySoftCap: 1, companyCooldownDays: 0 } }), s);
  const items = await r(() => window.rozgar.applications.list({ statuses: ['prepared'] }));
  // The user approves the drafts (M3-0b gate; this M2 spec predates it).
  for (const i of items) await page.evaluate((a) => window.rozgar.applications.approve({ applicationId: a.id, revision: a.revision }), i.application);
  const hoot = items.find((i) => i.jobUrl === HOOTSUITE_DEV)!;
  const other = items.find((i) => i.jobUrl !== HOOTSUITE_DEV)!;
  const [first, second] = await page.evaluate(
    (id) =>
      Promise.all([
        window.rozgar.applications.fill({ jobId: id }).then((x) => x.outcome, (e: Error) => e.message),
        new Promise((res) => setTimeout(res, 50)).then(() => window.rozgar.applications.fill({ jobId: id }).then((x) => x.outcome, (e: Error) => e.message)),
      ]),
    hoot.application.jobId,
  );
  expect(first).toBe('browser_filled');
  expect(second).toMatch(/already filling a form/);
  expect(await err(page.evaluate((id) => window.rozgar.applications.fill({ jobId: id }), other.application.jobId))).toMatch(/today’s limit of 1 applications/);
  // Prepare-only (no ATS, no email) is never limited.
  const contoso = (await queue()).find((i) => i.job.companyName === 'Contoso Testing')!.job;
  await page.evaluate((id) => window.rozgar.applications.prepare({ jobId: id }), contoso.id);
  const po = await page.evaluate((id) => window.rozgar.applications.fill({ jobId: id }), contoso.id);
  expect(po.outcome).toBe('prepare_only');
  expect(await app.evaluate(() => (globalThis as Record<string, unknown>)['__opened'])).toEqual([contoso.applyUrl]);
  expect(server.submitClicks()).toEqual([]);
  expect(server.posts).toEqual([]);
});

test('wipe after browser + Gmail + artifacts: profile, token, DB and artifacts gone; no browser or tracker process left', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(120_000);
  await r(() => window.rozgar.secrets.set({ name: 'gmail_client_id', value: '123456789012-abcdefghij0123456789klmnopqrstuv.apps.googleusercontent.com' }));
  await page.evaluate((secret) => window.rozgar.secrets.set({ name: 'gmail_client_secret', value: secret }), FAKE_CLIENT.clientSecret);
  expect((await r(() => window.rozgar.gmail.connect())).connected).toBe(true);
  for (const p of ['apply-browser', 'gmail.enc.json', 'artifacts', join('data', 'rozgar.db')]) expect(existsSync(join(userData, p)), p).toBe(true);
  expect(browserProcs().length).toBeGreaterThan(0);
  const tracker = (await app.evaluate(({ app: a }) => a.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, name: `${m.name ?? ''}|${m.serviceName ?? ''}` })))).filter(
    (m) => m.type === 'Utility' && /Rozgar Tracker|node\.mojom\.NodeService/.test(m.name),
  );
  const touch = (await app.evaluate(() => (globalThis as Record<string, unknown>)['__touch'])) as number;

  const exited = new Promise<void>((resolve) => app.process().once('exit', () => resolve()));
  void page.evaluate(() => window.rozgar.data.wipe({ confirm: 'WIPE' })).catch(() => undefined);
  await exited;
  for (const p of ['apply-browser', 'gmail.enc.json', 'artifacts', 'data', 'db.key.enc', 'secrets.enc.json', 'logs']) expect(existsSync(join(userData, p)), p).toBe(false);
  await expect.poll(() => browserProcs().length, { timeout: 10_000 }).toBe(0);
  const alive = (p: number) => {
    try {
      process.kill(p, 0);
      return true;
    } catch {
      return false;
    }
  };
  for (const t of tracker) await expect.poll(() => alive(t.pid), { timeout: 10_000 }).toBe(false);
  // The user's own tracker file is not Rozgar's private data.
  expect(existsSync(join(trackerDir, 'Tracker.xlsx'))).toBe(true);
  expect(touch).toBeGreaterThan(0);
  expect(guardAttempts()).toEqual([]);
});
