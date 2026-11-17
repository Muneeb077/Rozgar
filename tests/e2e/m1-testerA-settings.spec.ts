/**
 * M1 tester A — settings / secrets IPC end to end through the real preload bridge and router:
 * patch semantics, schema rejections, write-only secrets, clear, persistence of a patched section.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import { MOCK_KEYCHAIN } from './launch-args';

const appRoot = join(import.meta.dirname, '..', '..');
const CANARY = 'jooble-E2E-CANARY-0a1b2c3d4e5f';

let userDataDir: string;

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  const app = await electron.launch({ args: [appRoot, `--user-data-dir=${userDataDir}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  const page = await app.firstWindow();
  // M2-5 wired the re-auth gate: stub Touch ID in main so no real OS prompt ever appears (it passes).
  await app.evaluate(({ systemPreferences }) => {
    const sp = systemPreferences as unknown as Record<string, unknown>;
    sp['canPromptTouchID'] = () => true;
    sp['promptTouchID'] = () => Promise.resolve();
  });
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}

test.describe.serial('settings and secrets over the bridge (tester A)', () => {
  test.beforeAll(() => {
    userDataDir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-ta-settings-'));
  });
  test.afterAll(() => {
    if (userDataDir) rmSync(userDataDir, { recursive: true, force: true });
  });

  test('patch semantics, rejections and write-only secrets', async () => {
    const { app, page } = await launch();
    try {
      const before = await page.evaluate(() => window.rozgar.settings.get());

      // A patch replaces only the given top-level section; nested defaults are applied.
      const out = await page.evaluate(() =>
        window.rozgar.settings.set({ latex: { compiler: 'pdflatex' }, discovery: { scheduleTimes: ['08:30'], filters: { provinces: ['ON'] } } } as never),
      );
      expect(out.latex.compiler).toBe('pdflatex');
      expect(out.discovery.scheduleTimes).toEqual(['08:30']);
      expect(out.discovery.filters.languages).toEqual(['en', 'unknown']);
      expect(out.discovery.dailySoftCap).toBe(before.settings.discovery.dailySoftCap);
      expect(out.ai).toEqual(before.settings.ai);
      expect(out.apply).toEqual(before.settings.apply);

      // Contract violations are rejected in main and change nothing.
      const reject = (patch: unknown) =>
        page.evaluate((p) => window.rozgar.settings.set(p as never).then(() => 'ok', (e: Error) => `err:${e.message}`), patch);
      for (const bad of [
        { tracker: { folder: '/etc' } },
        { ai: { localOnly: true } },
        { ai: { ollama: { baseUrl: 'http://localhost:11434' } } },
        { discovery: { scheduleTimes: ['25:00'] } },
        { discovery: { filters: { languages: ['de'] } } },
        { unknown: 1 },
        null,
      ]) {
        expect(await reject(bad)).toMatch(/^err:/);
      }
      const mid = await page.evaluate(() => window.rozgar.settings.get());
      expect(mid.settings.latex.compiler).toBe('pdflatex');
      expect(mid.settings.tracker.folder).toBeNull();
      expect(mid.settings.ai.localOnly).toBe(false);

      // localOnly with only local providers is accepted.
      const local = await page.evaluate(() =>
        window.rozgar.settings.set({
          ai: { localOnly: true, providerByTask: { score: 'ollama', tailor: 'ollama', cover_letter: 'ollama', answer: 'ollama' } },
        } as never),
      );
      expect(local.ai.localOnly).toBe(true);

      // Secrets: set -> configured, never readable; clear -> not configured; bad names rejected.
      const set = await page.evaluate((v) => window.rozgar.secrets.set({ name: 'jooble_api_key', value: v }), CANARY);
      expect(set).toEqual({ name: 'jooble_api_key', configured: true });
      const view = await page.evaluate(() => window.rozgar.settings.get());
      expect(view.status.secretsConfigured.jooble_api_key).toBe(true);
      expect(JSON.stringify(view)).not.toContain(CANARY);
      const badName = await page.evaluate(() =>
        window.rozgar.secrets.set({ name: 'gmail_refresh_token', value: 'x' } as never).then(() => 'ok', (e: Error) => `err:${e.message}`),
      );
      expect(badName).toMatch(/^err:/);
      expect(badName).not.toContain(CANARY);
      const cleared = await page.evaluate(() => window.rozgar.secrets.clear({ name: 'jooble_api_key' }));
      expect(cleared).toEqual({ name: 'jooble_api_key', configured: false });
      // Clearing twice is fine.
      expect(await page.evaluate(() => window.rozgar.secrets.clear({ name: 'jooble_api_key' }))).toEqual({ name: 'jooble_api_key', configured: false });
    } finally {
      await app.close();
    }
  });

  test('patched sections persist across a restart', async () => {
    const { app, page } = await launch();
    try {
      const view = await page.evaluate(() => window.rozgar.settings.get());
      expect(view.settings.latex.compiler).toBe('pdflatex');
      expect(view.settings.discovery.scheduleTimes).toEqual(['08:30']);
      expect(view.settings.discovery.filters.provinces).toEqual(['ON']);
      expect(view.settings.ai.localOnly).toBe(true);
      expect(view.status.secretsConfigured.jooble_api_key).toBe(false);
    } finally {
      await app.close();
    }
  });
});
