/**
 * M1-1 security core in the real (unpackaged) app: encrypted DB on disk, settings persistence across
 * restarts, write-only secrets, redacted logs, owner-only files. Uses Chromium's mock keychain.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import { MOCK_KEYCHAIN } from './launch-args';

const appRoot = join(import.meta.dirname, '..', '..');
const CANARY = 'sk-ant-E2E-CANARY-9f8e7d6c5b4a3210';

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

const allText = (dir: string): string =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => {
      try {
        return readFileSync(join(d.parentPath, d.name)).toString('latin1');
      } catch {
        return '';
      }
    })
    .join('\n');

test.describe.serial('security core', () => {
  test.beforeAll(() => {
    userDataDir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-core-'));
  });
  test.afterAll(() => {
    if (userDataDir) rmSync(userDataDir, { recursive: true, force: true });
  });

  test('first run: settings defaults, secrets are write-only, settings persist', async () => {
    const { app, page } = await launch();
    try {
      const view = await page.evaluate(() => window.rozgar.settings.get());
      expect(view.settings.latex.compiler).toBe('tectonic');
      expect(Object.values(view.status.secretsConfigured).every((v) => v === false)).toBe(true);

      const set = await page.evaluate((v) => window.rozgar.secrets.set({ name: 'anthropic_api_key', value: v }), CANARY);
      expect(set).toEqual({ name: 'anthropic_api_key', configured: true });
      const bridge = await page.evaluate(() => Object.keys(window.rozgar.secrets).sort());
      // `test` (M2-4) returns { ok, message, checkedAt } only, never a value.
      expect(bridge).toEqual(['clear', 'set', 'test']);

      const after = await page.evaluate(() => window.rozgar.settings.get());
      expect(after.status.secretsConfigured.anthropic_api_key).toBe(true);
      expect(JSON.stringify(after)).not.toContain(CANARY);

      const saved = await page.evaluate(() => window.rozgar.settings.set({ latex: { compiler: 'pdflatex' } }));
      expect(saved.latex.compiler).toBe('pdflatex');

      const bad = await page.evaluate(async () => {
        try {
          await window.rozgar.settings.set({ tracker: { folder: '/etc' } } as never);
          return 'resolved';
        } catch (e) {
          return (e as Error).message;
        }
      });
      expect(bad).toContain('RozgarIpcError:INVALID_INPUT');
    } finally {
      await app.close();
    }
  });

  test('on disk: encrypted DB, wrapped keys, owner-only files, canary nowhere', () => {
    const db = join(userDataDir, 'data', 'rozgar.db');
    expect(existsSync(db)).toBe(true);
    expect(readFileSync(db).subarray(0, 15).toString('latin1')).not.toBe('SQLite format 3');
    for (const f of ['db.key.enc', 'field.key.enc', 'secrets.enc.json']) expect(existsSync(join(userDataDir, f)), f).toBe(true);
    expect(allText(userDataDir)).not.toContain(CANARY);
    const log = readFileSync(join(userDataDir, 'logs', 'rozgar.log'), 'utf8');
    expect(log).toContain('database opened');
    expect(log).toContain('secret stored');
    if (process.platform !== 'win32') {
      for (const f of ['db.key.enc', 'field.key.enc', 'secrets.enc.json', 'data/rozgar.db', 'logs/rozgar.log']) {
        expect(statSync(join(userDataDir, f)).mode & 0o777, f).toBe(0o600);
      }
      for (const d of ['', 'data', 'logs']) expect(statSync(join(userDataDir, d)).mode & 0o777, d || 'userData').toBe(0o700);
    }
  });

  test('second run: the DB reopens with the wrapped key and settings/secrets persist', async () => {
    const { app, page } = await launch();
    try {
      const view = await page.evaluate(() => window.rozgar.settings.get());
      expect(view.settings.latex.compiler).toBe('pdflatex');
      expect(view.status.secretsConfigured.anthropic_api_key).toBe(true);
      const cleared = await page.evaluate(() => window.rozgar.secrets.clear({ name: 'anthropic_api_key' }));
      expect(cleared).toEqual({ name: 'anthropic_api_key', configured: false });
    } finally {
      await app.close();
    }
  });
});
