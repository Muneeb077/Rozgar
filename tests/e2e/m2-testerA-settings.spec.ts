/**
 * Tester A (M2 round 1): Settings / key test / re-auth plumbing through the wired app.
 *
 * - `secrets.test`: answered by the fixture HTTP seam (Adzuna fixture → ok; Anthropic unknown → 404
 *   → failure), never echoes the key, ≤ 1 per service per 10 s, fixed message for Gmail client keys.
 * - Re-auth (Touch ID **stubbed** in main, counted): first save not gated, replace gated, 60 s grace
 *   per action kind, a different kind prompts again, a cancelled prompt changes nothing (settings
 *   cloud AI, Gmail disconnect).
 * - Settings / settings.get never carry a secret value.
 *
 * Runs under the B2-08 net guard; no request leaves the machine (fixture seams for HTTP).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from './net-guard';
import { build } from 'vite';
import { appRoot, guardActive, guardAttempts, launchGuarded } from './m2-testerA-launch';

test.describe.configure({ mode: 'serial' });

let dir: string;
let app: ElectronApplication;
let page: Page;

const ADZUNA_KEY = 'e2e-adzuna-key-' + 'k'.repeat(16);
const ANTHROPIC_KEY = 'sk-ant-e2e-' + 'a'.repeat(40);

test.beforeAll(async () => {
  test.setTimeout(120_000);
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-testerA-set-'));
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
  ({ app, page } = await launchGuarded({
    userData: join(dir, 'userData'),
    env: {
      ROZGAR_E2E_SEAMS: join(dir, 'seams', 'seams.mjs'),
      ROZGAR_E2E_FIXTURES: join(appRoot, 'tests', 'fixtures'),
      // No Rozgar browser is used here; any loopback origin will do.
      ROZGAR_E2E_ATS_ORIGIN: 'http://127.0.0.1:9',
    },
  }));
  expect(await guardActive(app)).toBe(true);
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const touches = () => app.evaluate(() => (globalThis as Record<string, unknown>)['__touch'] as number);
const setTouchFail = (v: boolean) =>
  app.evaluate((x) => {
    (globalThis as Record<string, unknown>)['__touchFail'] = x;
  }, v);
const err = (p: Promise<unknown>) => p.then(() => 'resolved', (e: Error) => e.message);

test('key test: works through the seam, never echoes the key, rate-limited per service', async () => {
  expect(await touches()).toBe(0);
  await r(() => window.rozgar.secrets.set({ name: 'adzuna_app_id', value: 'e2e-app-id' }));
  await page.evaluate((v) => window.rozgar.secrets.set({ name: 'adzuna_app_key', value: v }), ADZUNA_KEY);
  await page.evaluate((v) => window.rozgar.secrets.set({ name: 'anthropic_api_key', value: v }), ANTHROPIC_KEY);
  // First-time saves are not gated.
  expect(await touches()).toBe(0);

  const az = await r(() => window.rozgar.secrets.test({ name: 'adzuna_app_key' }));
  expect(az.ok).toBe(true);
  expect(JSON.stringify(az)).not.toContain(ADZUNA_KEY);
  // Same service (Adzuna) within 10 s: refused, no second request.
  expect(await err(r(() => window.rozgar.secrets.test({ name: 'adzuna_app_id' })))).toMatch(/RozgarIpcError:FAILED:.*\d+ s/);

  const an = await r(() => window.rozgar.secrets.test({ name: 'anthropic_api_key' }));
  expect(an.ok).toBe(false);
  expect(JSON.stringify(an)).not.toContain(ANTHROPIC_KEY);
  expect(JSON.stringify(an)).not.toContain('sk-ant');

  const gm = await r(() => window.rozgar.secrets.test({ name: 'gmail_client_id' }));
  expect(gm.ok).toBe(false);
  expect(gm.message).toMatch(/Connect Gmail/i);

  const view = JSON.stringify(await r(() => window.rozgar.settings.get()));
  expect(view).not.toContain(ADZUNA_KEY);
  expect(view).not.toContain(ANTHROPIC_KEY);
  expect(guardAttempts()).toEqual([]);
});

const r = <T>(fn: () => Promise<T>) => page.evaluate(fn);

test('re-auth: replace prompts once, then a 60 s grace for that kind only; clear prompts again', async () => {
  const t0 = await touches();
  await page.evaluate((v) => window.rozgar.secrets.set({ name: 'anthropic_api_key', value: v }), ANTHROPIC_KEY + 'b');
  expect(await touches()).toBe(t0 + 1);
  await page.evaluate((v) => window.rozgar.secrets.set({ name: 'anthropic_api_key', value: v }), ANTHROPIC_KEY + 'c');
  expect(await touches()).toBe(t0 + 1); // grace
  await r(() => window.rozgar.secrets.clear({ name: 'adzuna_app_id' }));
  expect(await touches()).toBe(t0 + 2); // another action kind
});

test('re-auth cancelled: turning cloud AI on and disconnecting Gmail are refused and change nothing', async () => {
  await setTouchFail(true);
  try {
    // Turning local-only ON is not sensitive (no prompt); turning it OFF again is.
    const t1 = await touches();
    const cur0 = (await r(() => window.rozgar.settings.get())).settings;
    await page.evaluate((cur) => window.rozgar.settings.set({ ai: { ...cur.ai, localOnly: true, providerByTask: { score: 'ollama', tailor: 'ollama', cover_letter: 'ollama', answer: 'ollama' } } }), cur0);
    expect(await touches()).toBe(t1);
    const before = (await r(() => window.rozgar.settings.get())).settings;
    expect(before.ai.localOnly).toBe(true);
    const res = await err(page.evaluate((cur) => window.rozgar.settings.set({ ai: { ...cur.ai, localOnly: false } }), before));
    expect(res).toContain('Rozgar could not confirm it is you');
    expect((await r(() => window.rozgar.settings.get())).settings.ai.localOnly).toBe(true);
    expect(await err(r(() => window.rozgar.gmail.disconnect()))).toContain('Rozgar could not confirm it is you');
    // A non-sensitive settings change still works without a prompt.
    const t = await touches();
    await page.evaluate((cur) => window.rozgar.settings.set({ discovery: { ...cur.discovery, dailySoftCap: 15 } }), before);
    expect((await r(() => window.rozgar.settings.get())).settings.discovery.dailySoftCap).toBe(15);
    expect(await touches()).toBe(t);
  } finally {
    await setTouchFail(false);
  }
  expect(guardAttempts()).toEqual([]);
});
