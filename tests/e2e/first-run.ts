/**
 * M3-5: a fresh profile opens on the first-run setup. Specs that test other screens mark the setup
 * finished (the renderer's `localStorage`, `screens/onboarding/model.ts`) and reload, so the app opens
 * on the review queue as it did before M3-5. Call it right after the first window has loaded, before
 * the spec installs its listeners in the page.
 */
import type { Page } from './net-guard';

export const SETUP_STORAGE_KEY = 'rozgar.onboarding.v1';

export async function skipFirstRunSetup(page: Page): Promise<void> {
  await page.evaluate((key) => localStorage.setItem(key, JSON.stringify({ current: 'discovery', skipped: [], completed: [], finished: true })), SETUP_STORAGE_KEY);
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await page.getByRole('heading', { level: 2, name: 'Review queue' }).waitFor();
}
