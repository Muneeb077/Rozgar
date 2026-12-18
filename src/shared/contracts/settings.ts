import { z } from 'zod';
import { IsoDateTimeSchema, PROVINCES, ProvinceSchema } from './common';
import { DISCOVERY_SOURCE_IDS, JobFilterSchema, RoleFamilySchema, type DiscoverySourceId } from './job';
import { LLM_TASKS, LlmProviderIdSchema, type LlmProviderId, type LlmTask } from './llm';

/** Secrets the renderer may set or clear. They can never be read back over IPC. */
export const SECRET_NAMES = [
  'anthropic_api_key',
  'adzuna_app_id',
  'adzuna_app_key',
  'jooble_api_key',
  'github_token',
  /** The user's own Google Cloud Desktop OAuth client (docs/setup/GMAIL.md, M2-4). */
  'gmail_client_id',
  'gmail_client_secret',
] as const;
export const SecretNameSchema = z.enum(SECRET_NAMES);
export type SecretName = z.infer<typeof SecretNameSchema>;

/** `HH:MM`, 24-hour local time. */
export const TimeOfDaySchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected HH:MM');

/**
 * Ollama must stay on the local machine (SECURITY §4.9): exactly `http://127.0.0.1:<port>`, no
 * `localhost` (resolver-dependent), no path, query or credentials. A trailing `/` is allowed.
 */
export const OllamaBaseUrlSchema = z
  .string()
  .max(100)
  .regex(/^http:\/\/127\.0\.0\.1:(\d{1,5})\/?$/, 'expected http://127.0.0.1:<port>')
  .refine(
    (value) => {
      const port = Number(/:(\d+)\/?$/.exec(value)?.[1]);
      return Number.isInteger(port) && port >= 1 && port <= 65_535;
    },
    { message: 'invalid port' },
  );

const sourceDefaults = Object.fromEntries(
  DISCOVERY_SOURCE_IDS.map((id) => [id, { enabled: id !== 'jooble' }]),
) as Record<DiscoverySourceId, { enabled: boolean }>;

const providerDefaults = Object.fromEntries(LLM_TASKS.map((t) => [t, 'claude'])) as Record<
  LlmTask,
  'claude'
>;

/** Saved searches per user (M2, pre-approved): at most this many. */
export const MAX_SAVED_SEARCHES = 20;

/**
 * A saved aggregator search (Adzuna / Jooble, SYSTEM_DESIGN §3.1: role family x province). Board
 * sources (Greenhouse/Lever/Ashby) poll whole boards and do not use searches.
 */
export const SavedSearchSchema = z
  .object({
    label: z.string().trim().min(1).max(100),
    /** Search terms, joined with spaces for the provider, e.g. `['software', 'developer']`. */
    keywords: z.array(z.string().trim().min(1).max(100)).min(1).max(10),
    roleFamily: RoleFamilySchema,
    /** Provinces to search one by one; empty = all of Canada. */
    provinces: z.array(ProvinceSchema).max(PROVINCES.length),
    /** Also run a Canada-wide "remote" variant of the search. */
    remoteCanadaOk: z.boolean(),
  })
  .strict();
export type SavedSearch = z.infer<typeof SavedSearchSchema>;

export const DiscoverySettingsSchema = z.object({
  /** Up to two daily run times (R1: background search 2x/day). */
  scheduleTimes: z.array(TimeOfDaySchema).min(0).max(2).default(['09:00', '17:00']),
  runAtLogin: z.boolean().default(false),
  /**
   * Per-source toggles for job sources and company (employer discovery) sources; every source must be
   * listed. Stored settings from before a source existed are upgraded by the settings store (M5-0).
   */
  sources: z
    .record(z.enum(DISCOVERY_SOURCE_IDS), z.object({ enabled: z.boolean() }))
    .default(sourceDefaults),
  /** Soft cap on review-queue entries / applications per day (R4: 15-25). */
  dailySoftCap: z.number().int().min(1).max(100).default(20),
  minMatchScore: z.number().int().min(0).max(100).default(60),
  /** Skip a company for this many days after applying there. */
  companyCooldownDays: z.number().int().min(0).max(365).default(30),
  /** `prefault` (not `default`) so the filter's own defaults, e.g. `languages`, are applied. */
  filters: JobFilterSchema.prefault({}),
  /** Saved searches for Adzuna/Jooble (M2-1). */
  searches: z.array(SavedSearchSchema).max(MAX_SAVED_SEARCHES).default([]),
});

/**
 * Claude models the user may pick per task (B1-01). Every id has a price entry in
 * `src/main/llm/pricing.ts` (checked by a unit test); anything else is rejected.
 */
export const CLAUDE_MODEL_IDS = [
  'claude-haiku-5-5',
  'claude-sonnet-5-5',
  'claude-sonnet-5',
  'claude-opus-5-5',
  'claude-opus-5',
] as const;
export const ClaudeModelIdSchema = z.enum(CLAUDE_MODEL_IDS);
export type ClaudeModelId = z.infer<typeof ClaudeModelIdSchema>;

/** Providers that send content off the machine; forbidden while `localOnly` is on. */
export const REMOTE_LLM_PROVIDER_IDS = ['claude'] as const satisfies readonly LlmProviderId[];

export const AiSettingsSchema = z
  .object({
    /** When true no content leaves the machine: only Ollama/mock may be used. */
    localOnly: z.boolean().default(false),
    providerByTask: z.record(z.enum(LLM_TASKS), LlmProviderIdSchema).default(providerDefaults),
    /**
     * Claude model per task; a task left out uses the built-in default (Haiku for scoring, Sonnet for
     * writing). Only ids from `CLAUDE_MODEL_IDS`.
     */
    claudeModelByTask: z.partialRecord(z.enum(LLM_TASKS), ClaudeModelIdSchema).default({}),
    ollama: z
      .object({
        baseUrl: OllamaBaseUrlSchema.default('http://127.0.0.1:11434'),
        model: z.string().max(100).default(''),
      })
      .prefault({}),
  })
  .superRefine((ai, ctx) => {
    // Note (A): local-only mode and a remote provider are contradictory; reject instead of guessing.
    if (!ai.localOnly) return;
    for (const task of LLM_TASKS) {
      if ((REMOTE_LLM_PROVIDER_IDS as readonly string[]).includes(ai.providerByTask[task])) {
        ctx.addIssue({
          code: 'custom',
          path: ['providerByTask', task],
          message: 'local-only mode cannot use a remote provider',
        });
      }
    }
  });

/** Artifact retention bounds (M4-1, SECURITY §4.1). */
export const MIN_ARTIFACT_RETENTION_DAYS = 7;
export const MAX_ARTIFACT_RETENTION_DAYS = 3650;
export const DEFAULT_ARTIFACT_RETENTION_DAYS = 90;

/** M5: careers-page check interval bounds, in hours. */
export const MIN_PAGE_CHECK_INTERVAL_HOURS = 12;
export const MAX_PAGE_CHECK_INTERVAL_HOURS = 168;
export const DEFAULT_PAGE_CHECK_INTERVAL_HOURS = 24;
/** M5: extra tech keywords the user adds to the watcher's built-in list. */
export const MAX_WATCH_EXTRA_KEYWORDS = 50;

/** M5 company watchlist: the careers-page change watcher (M5-3). */
export const WatchlistSettingsSchema = z.object({
  pageChecksEnabled: z.boolean().default(true),
  pageCheckIntervalHours: z
    .number()
    .int()
    .min(MIN_PAGE_CHECK_INTERVAL_HOURS)
    .max(MAX_PAGE_CHECK_INTERVAL_HOURS)
    .default(DEFAULT_PAGE_CHECK_INTERVAL_HOURS),
  extraKeywords: z.array(z.string().trim().min(2).max(40)).max(MAX_WATCH_EXTRA_KEYWORDS).default([]),
});
export type WatchlistSettings = z.infer<typeof WatchlistSettingsSchema>;

export const SettingsSchema = z.object({
  discovery: DiscoverySettingsSchema.prefault({}),
  ai: AiSettingsSchema.prefault({}),
  tracker: z
    .object({
      /**
       * Folder holding Tracker.xlsx; null until the user picks one. Read-only over `settings.set`
       * (B0-A09): it is only changed by `settings.chooseTrackerFolder`, which shows a native dialog.
       */
      folder: z.string().max(1000).nullable().default(null),
    })
    .prefault({}),
  latex: z.object({ compiler: z.enum(['tectonic', 'pdflatex']).default('tectonic') }).prefault({}),
  apply: z.object({ browser: z.enum(['chrome', 'msedge']).default('chrome') }).prefault({}),
  /** M4-1 (SECURITY §4.1): generated artifacts (PDFs, `.tex`) older than this are deleted. */
  data: z
    .object({
      artifactRetentionDays: z.number().int().min(MIN_ARTIFACT_RETENTION_DAYS).max(MAX_ARTIFACT_RETENTION_DAYS).default(DEFAULT_ARTIFACT_RETENTION_DAYS),
    })
    .prefault({}),
  /**
   * M4-4 (B4-01): when the user finished the first-run setup ("Finish setup"); null until then.
   * Read-only over `settings.set`: only `app.finishSetup` sets it. Main's scheduler gate reads it.
   */
  onboarding: z.object({ finishedAt: IsoDateTimeSchema.nullable().default(null) }).prefault({}),
  /** M5: the company watchlist's careers-page checks. */
  watchlist: WatchlistSettingsSchema.prefault({}),
});
export type Settings = z.infer<typeof SettingsSchema>;
export type SettingsInput = z.input<typeof SettingsSchema>;

/**
 * `settings.set` replaces the given top-level sections only. `tracker` is deliberately absent: the
 * renderer never supplies a filesystem path (B0-A09, SECURITY §3). `onboarding` is absent too: only
 * `app.finishSetup` sets it (B4-01).
 */
export const SettingsPatchSchema = z
  .object({
    discovery: DiscoverySettingsSchema,
    ai: AiSettingsSchema,
    latex: SettingsSchema.shape.latex.unwrap(),
    apply: SettingsSchema.shape.apply.unwrap(),
    data: SettingsSchema.shape.data.unwrap(),
    watchlist: WatchlistSettingsSchema,
  })
  .partial()
  .strict();
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

/** `settings.get` output: settings plus read-only status. Secret values are never included. */
export const SettingsViewSchema = z.object({
  settings: SettingsSchema,
  status: z.object({
    /** Whether each secret is stored. Presence only, never the value. */
    secretsConfigured: z.record(SecretNameSchema, z.boolean()),
    gmail: z.object({ connected: z.boolean(), email: z.string().max(320).nullable() }),
    /**
     * M4-1 (B3-05): when each key was last decrypted for a request or passed `secrets.test`; null if
     * never (or since it was replaced). Nothing about the value itself.
     */
    secretsLastUsed: z.record(SecretNameSchema, IsoDateTimeSchema.nullable()),
    /** M4-1 (B3-06): the last tracker sync that read Tracker.xlsx successfully. */
    tracker: z.object({ lastSyncedAt: IsoDateTimeSchema.nullable() }),
  }),
});
export type SettingsView = z.infer<typeof SettingsViewSchema>;

export function defaultSettings(): Settings {
  return SettingsSchema.parse({});
}
