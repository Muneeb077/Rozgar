/**
 * Tester A (M5, round 1):
 * - `classifyCareersUrl` on link shapes seen in the real-file dry run (examples rewritten with
 *   invented company names): Ashby boards whose name has a space, junk pages the rules miss.
 * - Settings saved before M5 survive the upgrade (`withNewSources`): stored toggles, schedule and
 *   searches are kept, the four new board sources default on, the watchlist section gets defaults.
 * Known bugs are `it.fails` with their ledger id.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classifyCareersUrl } from '../../../src/main/sources/board-slug';
import { appSetting } from '../../../src/main/db/schema';
import { createSettingsStore } from '../../../src/main/settings/store';
import { defaultSettings } from '../../../src/shared/contracts';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';

describe('classifyCareersUrl: shapes from the real-file dry run', () => {
  it('keeps the expected forms', () => {
    expect(classifyCareersUrl('https://jobs.ashbyhq.com/acmelabs')).toMatchObject({ mode: 'board', atsType: 'ashby', boardSlug: 'acmelabs' });
    expect(classifyCareersUrl('https://acme.wd3.myworkdayjobs.com/fr_CA/AcmeCareers/job/x')).toMatchObject({ mode: 'board', atsType: 'workday', boardRef: 'AcmeCareers' });
    expect(classifyCareersUrl('https://careers-content.vendor.example/js/v1/career-site.js')).toMatchObject({ mode: 'review' });
    expect(classifyCareersUrl('https://acme.example/wp-content/uploads/careers.png')).toMatchObject({ mode: 'review' });
  });

  // B5-A10: Ashby job boards whose name has a space (percent-encoded or raw) fall back to "page".
  it.fails('B5-A10: an Ashby board name with a space is still an Ashby board', () => {
    expect(classifyCareersUrl('https://jobs.ashbyhq.com/Acme%20Labs')).toMatchObject({ mode: 'board', atsType: 'ashby' });
    expect(classifyCareersUrl('https://jobs.ashbyhq.com/Acme Cyber/embed')).toMatchObject({ mode: 'board', atsType: 'ashby' });
  });

  // B5-A11: clear non-careers pages are classified as pages (watched silently) instead of review.
  it('B5-A11: contact / privacy / login / vendor pages go to review, not page', () => {
    for (const url of [
      'https://acme.example/en/html/contact.htm',
      'https://www.acme.example/contact-1',
      'https://www.icims.com/legal/privacy-notice-website/',
      'https://login.acme-contracts.example',
      'https://cloud.google.com/solutions/spot-vms',
    ]) {
      expect(classifyCareersUrl(url).mode, url).toBe('review');
    }
  });
});

describe('settings saved before M5', () => {
  let t: TestDb;
  beforeEach(async () => {
    t = await openTestDb('rozgar-m5-tA-settings-');
  });
  afterEach(() => t.cleanup());

  it('keep their discovery toggles, schedule and searches; new sources default on; watchlist defaults', () => {
    const d = defaultSettings().discovery;
    const oldSources = {
      greenhouse: { enabled: false },
      lever: { enabled: true },
      ashby: { enabled: false },
      adzuna: { enabled: true },
      jooble: { enabled: true },
      jobbank: { enabled: false },
    };
    const keep = Object.fromEntries(Object.entries(d.sources).filter(([k]) => !['smartrecruiters', 'workable', 'recruitee', 'workday'].includes(k)));
    const old = { ...d, sources: { ...keep, ...oldSources } };
    const schedule = (d as Record<string, unknown>)['schedule'];
    if (schedule && typeof schedule === 'object') (old as Record<string, unknown>)['schedule'] = { ...schedule };
    t.db.orm.insert(appSetting).values({ key: 'settings.discovery', value: old, updatedAt: '2026-11-01T00:00:00.000Z' }).run();
    const store = createSettingsStore(t.db.orm);
    const s = store.get();
    for (const [k, v] of Object.entries(oldSources)) expect(s.discovery.sources[k as keyof typeof s.discovery.sources], k).toEqual(v);
    for (const k of ['smartrecruiters', 'workable', 'recruitee', 'workday'] as const) expect(s.discovery.sources[k], k).toEqual({ enabled: true });
    expect({ ...s.discovery, sources: undefined }).toEqual({ ...old, sources: undefined });
    expect(s.watchlist).toEqual({ pageChecksEnabled: true, pageCheckIntervalHours: 24, extraKeywords: [] });
    // Saving another section keeps the upgraded discovery section as it is.
    store.set({ watchlist: { pageChecksEnabled: false, pageCheckIntervalHours: 168, extraKeywords: ['Kotlin'] } });
    expect(store.get().discovery.sources.greenhouse).toEqual({ enabled: false });
    expect(store.get().watchlist.pageCheckIntervalHours).toBe(168);
  });
});
