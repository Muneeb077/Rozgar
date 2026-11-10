import { z } from 'zod';
import { JobFilterSchema, SOURCE_IDS, type SourceId } from './job';
import { LLM_TASKS, LlmProviderIdSchema, type LlmTask } from './llm';

/** Secrets the renderer may set or clear. They can never be read back over IPC. */
export const SECRET_NAMES = [
  'anthropic_api_key',
  'adzuna_app_id',
  'adzuna_app_key',
  'jooble_api_key',
  'github_token',
] as const;
export const SecretNameSchema = z.enum(SECRET_NAMES);
export type SecretName = z.infer<typeof SecretNameSchema>;

/** `HH:MM`, 24-hour local time. */
export const TimeOfDaySchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected HH:MM');

/** Ollama must stay on the local machine. */
export const OllamaBaseUrlSchema = z
  .url({ protocol: /^http$/, hostname: /^(127\.0\.0\.1|localhost|\[::1\])$/ })
  .max(100);

const sourceDefaults = Object.fromEntries(
  SOURCE_IDS.map((id) => [id, { enabled: id !== 'jooble' }]),
) as Record<SourceId, { enabled: boolean }>;

const providerDefaults = Object.fromEntries(LLM_TASKS.map((t) => [t, 'claude'])) as Record<
  LlmTask,
  'claude'
>;

export const DiscoverySettingsSchema = z.object({
  /** Up to two daily run times (R1: background search 2x/day). */
  scheduleTimes: z.array(TimeOfDaySchema).min(0).max(2).default(['09:00', '17:00']),
  runAtLogin: z.boolean().default(false),
  sources: z
    .record(z.enum(SOURCE_IDS), z.object({ enabled: z.boolean() }))
    .default(sourceDefaults),
  /** Soft cap on review-queue entries / applications per day (R4: 15-25). */
  dailySoftCap: z.number().int().min(1).max(100).default(20),
  minMatchScore: z.number().int().min(0).max(100).default(60),
  /** Skip a company for this many days after applying there. */
  companyCooldownDays: z.number().int().min(0).max(365).default(30),
  filters: JobFilterSchema.default({}),
});

export const AiSettingsSchema = z.object({
  /** When true no content leaves the machine: only Ollama/mock may be used. */
  localOnly: z.boolean().default(false),
  providerByTask: z.record(z.enum(LLM_TASKS), LlmProviderIdSchema).default(providerDefaults),
  ollama: z
    .object({
      baseUrl: OllamaBaseUrlSchema.default('http://127.0.0.1:11434'),
      model: z.string().max(100).default(''),
    })
    .prefault({}),
});

export const SettingsSchema = z.object({
  discovery: DiscoverySettingsSchema.prefault({}),
  ai: AiSettingsSchema.prefault({}),
  tracker: z
    .object({
      /** Folder holding Tracker.xlsx; null until the user picks one. */
      folder: z.string().max(1000).nullable().default(null),
    })
    .prefault({}),
  latex: z.object({ compiler: z.enum(['tectonic', 'pdflatex']).default('tectonic') }).prefault({}),
  apply: z.object({ browser: z.enum(['chrome', 'msedge']).default('chrome') }).prefault({}),
});
export type Settings = z.infer<typeof SettingsSchema>;
export type SettingsInput = z.input<typeof SettingsSchema>;

/** `settings.set` replaces the given top-level sections only. */
export const SettingsPatchSchema = z
  .object({
    discovery: DiscoverySettingsSchema,
    ai: AiSettingsSchema,
    tracker: SettingsSchema.shape.tracker.unwrap(),
    latex: SettingsSchema.shape.latex.unwrap(),
    apply: SettingsSchema.shape.apply.unwrap(),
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
  }),
});
export type SettingsView = z.infer<typeof SettingsViewSchema>;

export function defaultSettings(): Settings {
  return SettingsSchema.parse({});
}
