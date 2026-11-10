import { z } from 'zod';
import {
  ApplicationListItemSchema,
  ApplicationSchema,
  ApplicationStatusSchema,
  FillResultSchema,
  PreparedApplicationSchema,
  ProfilePatchSchema,
  ProfileSchema,
} from './application';
import { HttpsUrlSchema, IdSchema, IsoDateTimeSchema } from './common';
import { ContentItemPatchSchema, ContentItemSchema, ImportResultSchema } from './content';
import type { IpcChannelName } from './ipc-channels';
import { JobFilterSchema, JobListResultSchema, SourceIdSchema } from './job';
import { SecretNameSchema, SettingsPatchSchema, SettingsSchema, SettingsViewSchema } from './settings';

export * from './ipc-channels';

/** Input of a channel that takes no argument. */
const NoInput = z.undefined();

/** A local file path chosen by the user. When omitted, main shows a native open dialog instead. */
const LocalFileInput = (extensions: readonly string[]) =>
  z
    .object({
      path: z
        .string()
        .min(1)
        .max(1000)
        .refine((p) => extensions.some((ext) => p.toLowerCase().endsWith(ext)), {
          message: `file must end with ${extensions.join(' or ')}`,
        })
        .optional(),
    })
    .strict();

const OkSchema = z.object({ ok: z.literal(true) });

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
  /** Per-source failures from the last run (user-facing text, no secrets). */
  errors: z.array(z.object({ source: SourceIdSchema, message: z.string().max(1000) })),
  nextRunAt: IsoDateTimeSchema.nullable(),
});
export type DiscoveryStatus = z.infer<typeof DiscoveryStatusSchema>;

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

  'applications.prepare': {
    input: z.object({ jobId: IdSchema }).strict(),
    output: PreparedApplicationSchema,
  },
  'applications.fill': { input: z.object({ jobId: IdSchema }).strict(), output: FillResultSchema },
  'applications.markApplied': {
    input: z.object({ id: IdSchema }).strict(),
    output: ApplicationSchema,
  },
  'applications.list': {
    input: z
      .object({ statuses: z.array(ApplicationStatusSchema).max(9).optional() })
      .strict()
      .optional(),
    output: z.array(ApplicationListItemSchema),
  },

  'content.list': { input: NoInput, output: z.array(ContentItemSchema) },
  'content.update': { input: ContentItemPatchSchema, output: ContentItemSchema },
  'content.importTex': { input: LocalFileInput(['.tex']), output: ImportResultSchema },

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
  'ingest.textFile': { input: LocalFileInput(['.txt', '.md']), output: ImportResultSchema },

  'profile.get': { input: NoInput, output: ProfileSchema },
  'profile.set': { input: ProfilePatchSchema, output: ProfileSchema },

  'settings.get': { input: NoInput, output: SettingsViewSchema },
  'settings.set': { input: SettingsPatchSchema, output: SettingsSchema },

  'secrets.set': {
    input: z.object({ name: SecretNameSchema, value: z.string().min(1).max(4096) }).strict(),
    output: z.object({ name: SecretNameSchema, configured: z.boolean() }),
  },
  'secrets.clear': {
    input: z.object({ name: SecretNameSchema }).strict(),
    output: z.object({ name: SecretNameSchema, configured: z.boolean() }),
  },

  'gmail.connect': {
    input: NoInput,
    output: z.object({ connected: z.boolean(), email: z.string().max(320).nullable() }),
  },
  'gmail.disconnect': { input: NoInput, output: z.object({ connected: z.literal(false) }) },

  'data.export': {
    input: NoInput,
    /** Null when the user cancels the save dialog. */
    output: z.object({ path: z.string().max(1000) }).nullable(),
  },
  'data.wipe': {
    /** The renderer must send the literal confirmation; protects against accidental calls. */
    input: z.object({ confirm: z.literal('WIPE') }).strict(),
    output: OkSchema,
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
