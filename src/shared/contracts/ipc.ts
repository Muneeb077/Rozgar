import { z } from 'zod';
import {
  APPLICATION_STATUSES,
  ApplicationListItemSchema,
  ApplicationSchema,
  ApplicationStatusSchema,
  FillResultSchema,
  PreparedApplicationSchema,
  ProfilePatchSchema,
  ProfileSchema,
  SaveDraftInputSchema,
} from './application';
import { HttpsUrlSchema, IdSchema, IsoDateTimeSchema } from './common';
import {
  ContentItemCreateSchema,
  ContentItemIdSchema,
  ContentItemPatchSchema,
  ContentItemSchema,
  ImportResultSchema,
} from './content';
import type { IpcChannelName } from './ipc-channels';
import { DiscoverySourceIdSchema, JobFilterSchema, JobListResultSchema } from './job';
import {
  AiPreviewRequestInputSchema,
  AiRequestPreviewSchema,
  AiUsageRangeSchema,
  AiUsageReportSchema,
} from './llm';
import { SecretNameSchema, SettingsPatchSchema, SettingsSchema, SettingsViewSchema } from './settings';

export * from './ipc-channels';

/** Input of a channel that takes no argument. */
const NoInput = z.undefined();

/**
 * Output of a channel whose work starts with a native dialog in main (B0-02 / B0-A09: the renderer
 * never supplies a filesystem path). `null` when the user cancels the dialog.
 */
const DialogResult = <T extends z.ZodType>(schema: T) => schema.nullable();

const OkSchema = z.object({ ok: z.literal(true) });

const CountSchema = z.number().int().min(0);

/**
 * A failure during a run (user-facing text, no secrets). `component` is any module, not only a
 * source (B0-A03): a source id, `tracker`, `scoring`, `llm`, `companies`, ...
 */
export const DiscoveryErrorSchema = z.object({
  component: z.string().min(1).max(100),
  message: z.string().max(1000),
});
export type DiscoveryError = z.infer<typeof DiscoveryErrorSchema>;

export const DiscoveryStatusSchema = z.object({
  state: z.enum(['idle', 'running', 'error']),
  runId: z.string().max(100).nullable(),
  startedAt: IsoDateTimeSchema.nullable(),
  finishedAt: IsoDateTimeSchema.nullable(),
  progress: z.object({
    sourcesDone: z.number().int().min(0),
    sourcesTotal: z.number().int().min(0),
    jobsFound: z.number().int().min(0),
    jobsNew: z.number().int().min(0),
  }),
  /** Failures from the current or last run. */
  errors: z.array(DiscoveryErrorSchema).max(200),
  nextRunAt: IsoDateTimeSchema.nullable(),
});
export type DiscoveryStatus = z.infer<typeof DiscoveryStatusSchema>;

/** Per-source counters of one run (SYSTEM_DESIGN §6 "Run history"). */
export const DiscoverySourceRunSchema = z.object({
  source: DiscoverySourceIdSchema,
  /** Postings (or employers, for company sources) fetched. */
  fetched: CountSchema,
  new: CountSchema,
  errors: CountSchema,
  /** Remaining API quota reported by the source (e.g. Adzuna headers); null when unknown. */
  quotaRemaining: CountSchema.nullable(),
});
export type DiscoverySourceRun = z.infer<typeof DiscoverySourceRunSchema>;

export const DiscoveryRunSummarySchema = z.object({
  runId: z.string().max(100),
  trigger: z.enum(['schedule', 'manual', 'catch_up']),
  state: z.enum(['running', 'succeeded', 'failed']),
  startedAt: IsoDateTimeSchema,
  finishedAt: IsoDateTimeSchema.nullable(),
  jobsFound: CountSchema,
  jobsNew: CountSchema,
  perSource: z.array(DiscoverySourceRunSchema).max(50),
  errors: z.array(DiscoveryErrorSchema).max(200),
});
export type DiscoveryRunSummary = z.infer<typeof DiscoveryRunSummarySchema>;

/** `secrets.test` result (M2-4). `message` is user-facing and never contains the secret. */
export const SecretTestResultSchema = z.object({
  ok: z.boolean(),
  message: z.string().max(500),
  checkedAt: IsoDateTimeSchema,
});
export type SecretTestResult = z.infer<typeof SecretTestResultSchema>;

/** OAuth scopes Rozgar may hold for Gmail (SECURITY §4.7: `gmail.compose` only). */
export const GMAIL_COMPOSE_SCOPE = 'https://www.googleapis.com/auth/gmail.compose';

/**
 * `gmail.status` (M2-4). `reconnectNeeded`: the refresh token was rejected or is older than the
 * 7-day limit Google applies to apps in "Testing" status; the user must connect again.
 */
export const GmailStatusSchema = z.object({
  connected: z.boolean(),
  email: z.string().max(320).optional(),
  connectedAt: IsoDateTimeSchema.optional(),
  scopes: z.array(z.string().max(200)).max(20),
  reconnectNeeded: z.boolean(),
});
export type GmailStatus = z.infer<typeof GmailStatusSchema>;

export interface ChannelDef {
  input: z.ZodType;
  output: z.ZodType;
}

/**
 * Every IPC channel with its zod input and output schema. This object is the allowlist: the router
 * registers exactly these names and the preload exposes exactly these functions.
 *
 * `secrets.*` is write-only by design: there is deliberately no channel that returns a secret value.
 */
export const channels = {
  'app.ping': { input: NoInput, output: z.literal('pong') },
  /**
   * Open a link in the system browser (B0-B01). Main checks https without credentials, rate-limits,
   * and asks the user to confirm hosts outside the job/ATS allowlist. `opened: false` = user declined.
   */
  'app.openExternal': {
    input: z.object({ url: z.string().min(1).max(2048) }).strict(),
    output: z.object({ opened: z.boolean() }),
  },

  'jobs.list': { input: JobFilterSchema, output: JobListResultSchema },
  'jobs.skip': { input: z.object({ id: IdSchema }).strict(), output: OkSchema },

  'discovery.runNow': {
    input: NoInput,
    output: z.object({ started: z.boolean(), runId: z.string().max(100).nullable() }),
  },
  'discovery.status': { input: NoInput, output: DiscoveryStatusSchema },
  /** Most recent runs first (SYSTEM_DESIGN §6 "Run history"). */
  'discovery.history': {
    input: z
      .object({ limit: z.number().int().min(1).max(100).default(20) })
      .strict()
      .prefault({}),
    output: z.array(DiscoveryRunSummarySchema).max(100),
  },

  'applications.prepare': {
    input: z.object({ jobId: IdSchema }).strict(),
    output: PreparedApplicationSchema,
  },
  /**
   * Re-open a stored application (B0-RA01): the persisted draft (tailored resume, grounding issues,
   * missing skills, cover letter, answers, artifacts) without re-tailoring or any LLM call.
   */
  'applications.get': {
    input: z.object({ applicationId: IdSchema }).strict(),
    output: PreparedApplicationSchema,
  },
  /** Persist the user's edits before `fill` (B0-A02); returns the re-verified, re-rendered result. */
  'applications.saveDraft': { input: SaveDraftInputSchema, output: PreparedApplicationSchema },
  'applications.fill': { input: z.object({ jobId: IdSchema }).strict(), output: FillResultSchema },
  'applications.markApplied': {
    input: z.object({ id: IdSchema }).strict(),
    output: ApplicationSchema,
  },
  'applications.list': {
    input: z
      .object({ statuses: z.array(ApplicationStatusSchema).max(APPLICATION_STATUSES.length).optional() })
      .strict()
      .optional(),
    output: z.array(ApplicationListItemSchema),
  },
  /**
   * "Did you submit?" (B2-07, approved M2 round 2): fills that ended without a detected ATS
   * confirmation (tab closed, timeout, user left the ATS) and are still `filled`. Polled by the
   * renderer (no push events). "Yes" = `applications.markApplied`; "no" = `dismissConfirmation`.
   */
  'applications.pendingConfirmations': {
    input: NoInput,
    output: z
      .array(
        z
          .object({
            applicationId: IdSchema,
            reason: z.enum(['page_closed', 'timeout', 'left_ats']),
            at: IsoDateTimeSchema,
          })
          .strict(),
      )
      .max(500),
  },
  /** "No, I did not submit": removes the pending entry; the application stays `filled` (B2-07). */
  'applications.dismissConfirmation': {
    input: z.object({ applicationId: IdSchema }).strict(),
    output: z.object({ ok: z.literal(true) }).strict(),
  },

  'content.list': { input: NoInput, output: z.array(ContentItemSchema) },
  'content.update': { input: ContentItemPatchSchema, output: ContentItemSchema },
  /** Add a manual item (B0-01); main assigns the id and sets `source` to `{ kind: 'manual' }`. */
  'content.create': { input: ContentItemCreateSchema, output: ContentItemSchema },
  /** Delete an item; a heading's bullets are deleted with it. */
  'content.remove': { input: z.object({ id: ContentItemIdSchema }).strict(), output: OkSchema },
  /** Main shows a native open dialog for a `.tex` file (B0-02); null when cancelled. */
  'content.importTex': { input: NoInput, output: DialogResult(ImportResultSchema) },

  'ingest.github': {
    input: z
      .object({
        user: z
          .string()
          .regex(/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/, 'invalid GitHub username'),
      })
      .strict(),
    output: ImportResultSchema,
  },
  'ingest.portfolio': { input: z.object({ url: HttpsUrlSchema }).strict(), output: ImportResultSchema },
  /** Main shows a native open dialog for a `.txt` / `.md` file (B0-02); null when cancelled. */
  'ingest.textFile': { input: NoInput, output: DialogResult(ImportResultSchema) },

  'profile.get': { input: NoInput, output: ProfileSchema },
  'profile.set': { input: ProfilePatchSchema, output: ProfileSchema },

  'settings.get': { input: NoInput, output: SettingsViewSchema },
  'settings.set': { input: SettingsPatchSchema, output: SettingsSchema },
  /** Main shows a native folder dialog and stores `tracker.folder` (B0-A09); null when cancelled. */
  'settings.chooseTrackerFolder': {
    input: NoInput,
    output: DialogResult(z.object({ folder: z.string().min(1).max(1000) })),
  },

  'secrets.set': {
    input: z.object({ name: SecretNameSchema, value: z.string().min(1).max(4096) }).strict(),
    output: z.object({ name: SecretNameSchema, configured: z.boolean() }),
  },
  'secrets.clear': {
    input: z.object({ name: SecretNameSchema }).strict(),
    output: z.object({ name: SecretNameSchema, configured: z.boolean() }),
  },
  /**
   * "Test connection" (M2-4): one cheap, read-only call to the service the secret belongs to, made in
   * main. The result never contains the secret. At most one test per service every 10 s.
   */
  'secrets.test': {
    input: z.object({ name: SecretNameSchema }).strict(),
    output: SecretTestResultSchema,
  },

  /** Daily token usage and estimated cost (SYSTEM_DESIGN §6 "AI usage"). */
  'ai.usage': { input: AiUsageRangeSchema, output: AiUsageReportSchema },
  /** The redacted request that would be sent for this application and task (SECURITY §4.5). */
  'ai.previewRequest': { input: AiPreviewRequestInputSchema, output: AiRequestPreviewSchema },

  'gmail.connect': {
    input: NoInput,
    output: z.object({ connected: z.boolean(), email: z.string().max(320).nullable() }),
  },
  /**
   * The local token is always deleted. `revoked` is false when Google did not confirm the revoke
   * (offline, error): the user must remove Rozgar's access in their Google Account (B2-B07).
   */
  'gmail.disconnect': { input: NoInput, output: z.object({ connected: z.literal(false), revoked: z.boolean() }) },
  /** Connection status (M2-4); the Gmail test is part of connect/status. */
  'gmail.status': { input: NoInput, output: GmailStatusSchema },

  'data.export': {
    input: NoInput,
    /** Null when the user cancels the save dialog. */
    output: z.object({ path: z.string().max(1000) }).nullable(),
  },
  'data.wipe': {
    /** The renderer must send the literal confirmation; protects against accidental calls. */
    input: z.object({ confirm: z.literal('WIPE') }).strict(),
    /**
     * B2-R08: `gmailRevoked` is false when Google did not confirm revoking the Gmail token (the local
     * copy is deleted anyway; the user should remove access in Google Account, Security, Third-party
     * access). True also when Gmail was never connected.
     */
    output: z.object({ ok: z.literal(true), gmailRevoked: z.boolean() }),
  },
} as const satisfies Record<IpcChannelName, ChannelDef>;

export type Channels = typeof channels;

/** What the renderer passes (before zod defaults/transforms). */
export type IpcInput<K extends IpcChannelName> = z.input<Channels[K]['input']>;
/** What a main-process handler receives (after validation). */
export type IpcParsedInput<K extends IpcChannelName> = z.output<Channels[K]['input']>;
/** What a handler returns (before output validation). */
export type IpcHandlerOutput<K extends IpcChannelName> = z.input<Channels[K]['output']>;
/** What the renderer receives. */
export type IpcOutput<K extends IpcChannelName> = z.output<Channels[K]['output']>;

type ChannelFn<K extends IpcChannelName> = undefined extends IpcInput<K>
  ? (input?: IpcInput<K>) => Promise<IpcOutput<K>>
  : (input: IpcInput<K>) => Promise<IpcOutput<K>>;

type Namespace<K extends string> = K extends `${infer NS}.${string}` ? NS : never;
export type IpcNamespace = Namespace<IpcChannelName>;

/** The shape of `window.rozgar`, derived from the channel map: `rozgar.jobs.list(filter)` etc. */
export type RozgarApi = {
  readonly [NS in IpcNamespace]: {
    readonly [K in IpcChannelName as K extends `${NS}.${infer M}` ? M : never]: ChannelFn<K>;
  };
};
