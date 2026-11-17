/**
 * Tester A (M2 round 1), B2-08: a plain fresh-profile launch (no seams; what most older e2e specs do)
 * must not try to reach any non-loopback host — at startup, on window focus (tracker sync), when
 * Settings is read, or after a cancelled wipe. Runs under the net guard, which refuses and records
 * every attempt; the guard's own refusal is checked first so a silent guard cannot pass.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './net-guard';
import { clearGuardAttempts, guardActive, guardAttempts, guardSelfTest, launchGuarded } from './m2-testerA-launch';

test('fresh profile, no seams: startup, focus, settings, cancelled wipe — no non-loopback attempt', async () => {
  test.setTimeout(60_000);
  const dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-testerA-net-'));
  const { app, page } = await launchGuarded({ userData: join(dir, 'userData') });
  try {
    expect(await guardActive(app)).toBe(true);
    expect(await guardSelfTest(app)).toBe('ECONNREFUSED:guard');
    clearGuardAttempts();
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]!;
      w.blur();
      w.focus();
    });
    await page.evaluate(() => window.rozgar.settings.get());
    await page.evaluate(() => window.rozgar.discovery.status());
    await page.evaluate(() => window.rozgar.gmail.status());
    await app.evaluate(() => {
      (globalThis as Record<string, unknown>)['__dialogAnswer'] = 1; // Cancel
    });
    const wipe = await page.evaluate(() => window.rozgar.data.wipe({ confirm: 'WIPE' }).then(() => 'resolved', (e: Error) => e.message));
    expect(wipe).toContain('Wipe cancelled');
    // Give a scheduler catch-up or background sync time to show itself.
    await page.waitForTimeout(4_000);
    expect(guardAttempts()).toEqual([]);
    expect((await page.evaluate(() => window.rozgar.discovery.history({ limit: 5 }))).length).toBe(0);
  } finally {
    await app.close().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
});
