/**
 * Settings persisted in the `app_setting` table, one row per top-level section (`discovery`, `ai`,
 * `tracker`, `latex`, `apply`, `data`, `onboarding`). Secrets never live here (SECURITY §4.2).
 *
 * Patch semantics follow `SettingsPatchSchema`: each given section replaces the stored section whole;
 * omitted sections are untouched. `tracker` cannot be patched (only `setTrackerFolder`, which main
 * calls after a native dialog), nor can `onboarding` (only `setOnboardingFinished`, B4-01).
 */
import { eq, inArray } from 'drizzle-orm';
import {
  SettingsSchema,
  defaultSettings,
  type Settings,
  type SettingsPatch,
} from '../../shared/contracts/settings';
import type { RozgarOrm } from '../db/client';
import { appSetting } from '../db/schema';
import type { Logger } from '../log/logger';

const SECTIONS = ['discovery', 'ai', 'tracker', 'latex', 'apply', 'data', 'onboarding'] as const satisfies readonly (keyof Settings)[];
type Section = (typeof SECTIONS)[number];
const rowKey = (section: Section) => `settings.${section}`;

export interface SettingsStore {
  get(): Settings;
  /** Applies a validated patch and returns the full settings. */
  set(patch: SettingsPatch): Settings;
  setTrackerFolder(folder: string | null): Settings;
  /** B4-01: records when the first-run setup was finished (`app.finishSetup`). */
  setOnboardingFinished(finishedAt: string): Settings;
  /** Called after every successful change (e.g. scheduler, HttpClient allowlist). */
  onChange(listener: (settings: Settings) => void): () => void;
}

export function createSettingsStore(orm: RozgarOrm, log?: Logger): SettingsStore {
  const listeners = new Set<(s: Settings) => void>();

  function get(): Settings {
    const rows = orm
      .select()
      .from(appSetting)
      .where(inArray(appSetting.key, SECTIONS.map(rowKey)))
      .all();
    const stored: Record<string, unknown> = {};
    for (const row of rows) stored[row.key.slice('settings.'.length)] = row.value;

    const defaults = defaultSettings();
    const out: Record<string, unknown> = {};
    for (const section of SECTIONS) {
      if (!(section in stored)) {
        out[section] = defaults[section];
        continue;
      }
      // Validate each section on its own so one bad row (old version, manual edit) only resets itself.
      const parsed = SettingsSchema.shape[section].safeParse(stored[section]);
      if (parsed.success) out[section] = parsed.data;
      else {
        log?.warn('stored settings section is invalid; using defaults', { section });
        out[section] = defaults[section];
      }
    }
    return SettingsSchema.parse(out);
  }

  function persist(next: Settings, sections: readonly Section[]): Settings {
    const validated = SettingsSchema.parse(next);
    const now = new Date().toISOString();
    orm.transaction((tx) => {
      for (const section of sections) {
        tx.insert(appSetting)
          .values({ key: rowKey(section), value: validated[section], updatedAt: now })
          .onConflictDoUpdate({ target: appSetting.key, set: { value: validated[section], updatedAt: now } })
          .run();
      }
    });
    for (const l of listeners) {
      try {
        l(validated);
      } catch (err) {
        log?.warn('settings listener failed', { error: err });
      }
    }
    return validated;
  }

  return {
    get,
    set(patch) {
      const current = get();
      const sections = (Object.keys(patch) as (keyof SettingsPatch)[]).filter(
        (k): k is Exclude<Section, 'tracker' | 'onboarding'> => k !== ('tracker' as string) && k !== ('onboarding' as string) && patch[k] !== undefined,
      );
      const next: Settings = { ...current };
      for (const s of sections) (next as Record<string, unknown>)[s] = patch[s];
      return persist(next, sections);
    },
    setTrackerFolder(folder) {
      return persist({ ...get(), tracker: { folder } }, ['tracker']);
    },
    setOnboardingFinished(finishedAt) {
      return persist({ ...get(), onboarding: { finishedAt } }, ['onboarding']);
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Removes stored settings (tests / wipe). */
export function deleteStoredSettings(orm: RozgarOrm): void {
  for (const s of SECTIONS) orm.delete(appSetting).where(eq(appSetting.key, rowKey(s))).run();
}
