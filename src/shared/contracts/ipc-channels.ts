/**
 * The IPC channel allowlist (SYSTEM_DESIGN §5.1 + `app.ping`). Kept free of runtime dependencies so the
 * sandboxed preload can import it without bundling zod. `ipc.ts` must define a schema for each name
 * (enforced at compile time).
 */
export const IPC_CHANNEL_NAMES = [
  'app.ping',
  'jobs.list',
  'jobs.skip',
  'discovery.runNow',
  'discovery.status',
  'discovery.history',
  'applications.prepare',
  'applications.saveDraft',
  'applications.fill',
  'applications.markApplied',
  'applications.list',
  'content.list',
  'content.update',
  'content.create',
  'content.remove',
  'content.importTex',
  'ingest.github',
  'ingest.portfolio',
  'ingest.textFile',
  'profile.get',
  'profile.set',
  'settings.get',
  'settings.set',
  'settings.chooseTrackerFolder',
  'secrets.set',
  'secrets.clear',
  'ai.usage',
  'ai.previewRequest',
  'gmail.connect',
  'gmail.disconnect',
  'data.export',
  'data.wipe',
] as const;

export type IpcChannelName = (typeof IPC_CHANNEL_NAMES)[number];

export const IPC_ERROR_CODES = [
  /** Channel is not in the allowlist. */
  'UNKNOWN_CHANNEL',
  /** Message came from a frame other than the app's own top-level renderer. */
  'FORBIDDEN_SENDER',
  /** Payload failed zod validation. */
  'INVALID_INPUT',
  /** Handler returned data that failed the output schema (a main-process bug). */
  'INVALID_OUTPUT',
  /** Channel exists but no handler is registered yet (later milestone). */
  'NOT_IMPLEMENTED',
  /** A handler-reported, user-facing failure (e.g. "tracker file is locked"). */
  'FAILED',
  /** Unexpected exception; details are logged in main, never sent to the renderer. */
  'INTERNAL',
] as const;
export type IpcErrorCode = (typeof IPC_ERROR_CODES)[number];

export interface IpcIssue {
  path: string;
  message: string;
}

export interface IpcError {
  code: IpcErrorCode;
  message: string;
  /** Validation issues for INVALID_INPUT (paths + messages only, never the rejected values). */
  issues?: IpcIssue[];
}

/** What `ipcMain.handle` returns for every channel. The router never throws across IPC. */
export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError };

/**
 * The preload unwraps `IpcResult` and rejects with an `Error` whose message is
 * `RozgarIpcError:<CODE>:<message>` (contextBridge only preserves the message of errors).
 */
export const IPC_ERROR_PREFIX = 'RozgarIpcError';

export function formatIpcErrorMessage(error: IpcError): string {
  return `${IPC_ERROR_PREFIX}:${error.code}:${error.message}`;
}

/** Parse an error thrown by a `window.rozgar.*` call back into its code. */
export function parseIpcError(err: unknown): IpcError | null {
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const idx = message.indexOf(`${IPC_ERROR_PREFIX}:`);
  if (idx === -1) return null;
  const rest = message.slice(idx + IPC_ERROR_PREFIX.length + 1);
  const sep = rest.indexOf(':');
  const code = (sep === -1 ? rest : rest.slice(0, sep)) as IpcErrorCode;
  if (!(IPC_ERROR_CODES as readonly string[]).includes(code)) return null;
  return { code, message: sep === -1 ? '' : rest.slice(sep + 1) };
}
