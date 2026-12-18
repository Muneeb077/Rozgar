/**
 * The IPC channel allowlist (SYSTEM_DESIGN §5.1 + `app.ping`). Kept free of runtime dependencies so the
 * sandboxed preload can import it without bundling zod. `ipc.ts` must define a schema for each name
 * (enforced at compile time).
 */
export const IPC_CHANNEL_NAMES = [
  'app.ping',
  'app.openExternal',
  'app.notices',
  'app.dismissNotice',
  'app.finishSetup',
  'jobs.list',
  'jobs.skip',
  'jobs.remove',
  'jobs.removeSkipped',
  'discovery.runNow',
  'discovery.status',
  'discovery.history',
  'applications.prepare',
  'applications.get',
  'applications.saveDraft',
  'applications.approve',
  'applications.fill',
  'applications.markApplied',
  'applications.list',
  'applications.pendingConfirmations',
  'applications.dismissConfirmation',
  'applications.prepareStatus',
  'applications.cancelPrepare',
  'applications.openArtifact',
  'applications.delete',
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
  'secrets.test',
  'ai.usage',
  'ai.previewRequest',
  'ai.ollamaStatus',
  'gmail.connect',
  'gmail.disconnect',
  'gmail.status',
  // M5 (card names `watchlist.import.pick` etc.): one dot only, since the preload and `RozgarApi` map
  // `<namespace>.<method>` and a second dot would make `import.pick` and `import.commit` collide.
  'watchlist.importPick',
  'watchlist.importCommit',
  'watchlist.list',
  'watchlist.update',
  'watchlist.acceptSuggestion',
  'watchlist.remove',
  'watchlist.alertsList',
  'watchlist.alertsDismiss',
  'watchlist.checkNow',
  'watchlist.openPage',
  'watchlist.summary',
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
 * `RozgarIpcError:<CODE>:<message>` (contextBridge only preserves the message of errors). When the
 * error carries validation issues they follow on a separate trailer line:
 * `\nRozgarIpcIssues:<JSON array of {path, message}>` (at most `IPC_MAX_ISSUES`, strings truncated).
 */
export const IPC_ERROR_PREFIX = 'RozgarIpcError';
export const IPC_ISSUES_PREFIX = 'RozgarIpcIssues';
/** Upper bounds for `IpcError.issues` (enforced by the router and again by the envelope). */
export const IPC_MAX_ISSUES = 20;
export const IPC_MAX_ISSUE_PATH = 200;
export const IPC_MAX_ISSUE_MESSAGE = 2000;

const ISSUES_TRAILER = `\n${IPC_ISSUES_PREFIX}:`;

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}\u2026` : value;
}

/** Keeps only well-formed issues, capped in count and length. */
export function sanitizeIpcIssues(raw: unknown): IpcIssue[] {
  if (!Array.isArray(raw)) return [];
  const out: IpcIssue[] = [];
  for (const item of raw.slice(0, IPC_MAX_ISSUES) as unknown[]) {
    if (typeof item !== 'object' || item === null) continue;
    const { path, message } = item as Record<string, unknown>;
    if (typeof path !== 'string' || typeof message !== 'string') continue;
    out.push({ path: clip(path, IPC_MAX_ISSUE_PATH), message: clip(message, IPC_MAX_ISSUE_MESSAGE) });
  }
  return out;
}

export function formatIpcErrorMessage(error: IpcError): string {
  const head = `${IPC_ERROR_PREFIX}:${error.code}:${error.message}`;
  const issues = sanitizeIpcIssues(error.issues);
  return issues.length > 0 ? `${head}${ISSUES_TRAILER}${JSON.stringify(issues)}` : head;
}

/** Parse an error thrown by a `window.rozgar.*` call back into its code, message and issues. */
export function parseIpcError(err: unknown): IpcError | null {
  const full = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const idx = full.indexOf(`${IPC_ERROR_PREFIX}:`);
  if (idx === -1) return null;
  let rest = full.slice(idx + IPC_ERROR_PREFIX.length + 1);
  let issues: IpcIssue[] = [];
  const trailer = rest.lastIndexOf(ISSUES_TRAILER);
  if (trailer !== -1) {
    try {
      issues = sanitizeIpcIssues(JSON.parse(rest.slice(trailer + ISSUES_TRAILER.length)));
    } catch {
      issues = [];
    }
    rest = rest.slice(0, trailer);
  }
  const sep = rest.indexOf(':');
  const code = (sep === -1 ? rest : rest.slice(0, sep)) as IpcErrorCode;
  if (!(IPC_ERROR_CODES as readonly string[]).includes(code)) return null;
  const parsed: IpcError = { code, message: sep === -1 ? '' : rest.slice(sep + 1) };
  if (issues.length > 0) parsed.issues = issues;
  return parsed;
}
