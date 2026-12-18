import type { IpcMainInvokeEvent } from 'electron';
import type { z } from 'zod';
import {
  IPC_CHANNEL_NAMES,
  IPC_MAX_ISSUES,
  channels,
  type IpcChannelName,
  type IpcError,
  type IpcHandlerOutput,
  type IpcIssue,
  type IpcParsedInput,
  type IpcResult,
} from '../../shared/contracts/ipc';

/**
 * Error a handler may throw to send a user-facing message (code FAILED). Any other exception is
 * reported to the renderer as INTERNAL with a generic message.
 */
export class IpcHandlerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IpcHandlerError';
  }
}

/**
 * Thrown by a registered placeholder for a channel whose behaviour a later card adds (M5-0 stubs).
 * Reported as NOT_IMPLEMENTED, exactly like a channel without a handler.
 */
export class IpcNotImplementedError extends Error {
  constructor(readonly channel: string) {
    super(`${channel} is not implemented yet`);
    this.name = 'IpcNotImplementedError';
  }
}

/** The subset of an invoke event the router relies on (lets tests pass plain objects). */
export type IpcSenderEvent = Pick<IpcMainInvokeEvent, 'senderFrame' | 'sender'>;

export interface HandlerContext {
  event: IpcSenderEvent;
}

export type IpcHandler<K extends IpcChannelName> = (
  input: IpcParsedInput<K>,
  ctx: HandlerContext,
) => IpcHandlerOutput<K> | Promise<IpcHandlerOutput<K>>;

export type IpcHandlers = { [K in IpcChannelName]?: IpcHandler<K> };

/** Minimal `ipcMain` surface used for registration. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void;
  removeHandler(channel: string): void;
}

export interface IpcRouterOptions {
  handlers: IpcHandlers;
  /** Returns true only for the app's own top-level renderer frame. */
  isTrustedSender: (event: IpcSenderEvent) => boolean;
  /** Receives unexpected handler exceptions and output-validation failures. Must not log payloads. */
  onInternalError?: (channel: string, error: unknown) => void;
}

export interface IpcRouter {
  dispatch(channel: string, event: IpcSenderEvent, rawInput: unknown): Promise<IpcResult<unknown>>;
  register(ipcMain: IpcMainLike): () => void;
}

/** Unknown keys named in an `unrecognized_keys` issue (B0-B05). */
const MAX_UNKNOWN_KEYS = 20;
const MAX_KEY_LENGTH = 64;
const MAX_PATH_LENGTH = 200;
const MAX_MESSAGE_LENGTH = 300;
/** `IpcHandlerError` messages (code FAILED) crossing IPC (RetestB note 3). */
export const MAX_FAILED_MESSAGE_LENGTH = 500;

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}\u2026` : value;
}

const inputErrorMap = (issue: { code?: string }): string | undefined =>
  issue.code === 'unrecognized_keys' ? 'Unrecognized key(s)' : undefined;

function fail(code: IpcError['code'], message: string, issues?: IpcIssue[]): IpcResult<never> {
  return { ok: false, error: issues ? { code, message, issues } : { code, message } };
}

const internalError = (): IpcResult<never> => fail('INTERNAL', 'Internal error');

/**
 * Handler messages may one day include input (a filename, a URL). Line breaks and other control
 * characters are replaced so a message can never smuggle a `\nRozgarIpcIssues:` trailer, and the
 * length is capped (RetestB note 3).
 */
export function sanitizeFailedMessage(message: unknown): string {
  // eslint-disable-next-line no-control-regex
  const flat = String(message).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ');
  return clip(flat, MAX_FAILED_MESSAGE_LENGTH);
}

/**
 * zod issues -> paths + messages. Messages come from zod and describe the schema, except
 * `unrecognized_keys`, which names input keys: those are capped in count and length (B0-B05).
 * Path segments can be input keys too (records), so they are clipped as well.
 */
function toIssues(error: z.ZodError): IpcIssue[] {
  return error.issues.slice(0, IPC_MAX_ISSUES).map((issue) => {
    const path = clip(
      issue.path.map((segment) => clip(String(segment), MAX_KEY_LENGTH)).join('.'),
      MAX_PATH_LENGTH,
    );
    if (issue.code === 'unrecognized_keys') {
      const keys = issue.keys;
      const shown = keys.slice(0, MAX_UNKNOWN_KEYS).map((k) => JSON.stringify(clip(k, MAX_KEY_LENGTH)));
      const more = keys.length > MAX_UNKNOWN_KEYS ? ` (+${keys.length - MAX_UNKNOWN_KEYS} more)` : '';
      return { path, message: `Unrecognized key(s): ${shown.join(', ')}${more}` };
    }
    return { path, message: clip(issue.message, MAX_MESSAGE_LENGTH) };
  });
}

export function isIpcChannelName(name: unknown): name is IpcChannelName {
  return typeof name === 'string' && Object.hasOwn(channels, name);
}

export function createIpcRouter(options: IpcRouterOptions): IpcRouter {
  const { handlers, isTrustedSender } = options;

  /** Reports to the logger; a failing logger must never turn into a raw IPC error (B0-B06). */
  function reportInternal(channel: string, error: unknown): void {
    try {
      options.onInternalError?.(channel, error);
    } catch {
      /* swallow: nothing raw crosses IPC */
    }
  }

  async function dispatch(
    channel: string,
    event: IpcSenderEvent,
    rawInput: unknown,
  ): Promise<IpcResult<unknown>> {
    try {
      return await dispatchUnsafe(channel, event, rawInput);
    } catch (err) {
      // Last line of defense (e.g. a schema or handler result that throws while being read).
      reportInternal(isIpcChannelName(channel) ? channel : 'unknown', err);
      return internalError();
    }
  }

  async function dispatchUnsafe(
    channel: string,
    event: IpcSenderEvent,
    rawInput: unknown,
  ): Promise<IpcResult<unknown>> {
    if (!isIpcChannelName(channel)) {
      return fail('UNKNOWN_CHANNEL', 'Unknown IPC channel');
    }

    let trusted: boolean;
    try {
      trusted = isTrustedSender(event);
    } catch {
      trusted = false;
    }
    if (!trusted) {
      return fail('FORBIDDEN_SENDER', 'IPC message from an untrusted frame');
    }

    const def = channels[channel];
    // zod's default unrecognized_keys message joins every key (unbounded); toIssues builds a capped one.
    const parsedInput = def.input.safeParse(rawInput, { error: inputErrorMap });
    if (!parsedInput.success) {
      return fail('INVALID_INPUT', `Invalid input for ${channel}`, toIssues(parsedInput.error));
    }

    // Each handler is typed per channel at registration; here it only sees validated input.
    const handler = handlers[channel] as ((input: unknown, ctx: HandlerContext) => unknown) | undefined;
    if (!handler) {
      return fail('NOT_IMPLEMENTED', `${channel} is not implemented yet`);
    }

    let result: unknown;
    try {
      result = await handler(parsedInput.data, { event });
    } catch (err) {
      if (err instanceof IpcHandlerError) {
        return fail('FAILED', sanitizeFailedMessage(err.message));
      }
      if (err instanceof IpcNotImplementedError) {
        return fail('NOT_IMPLEMENTED', `${channel} is not implemented yet`);
      }
      reportInternal(channel, err);
      return internalError();
    }

    // safeParse can still throw when reading the result does (throwing getters, proxies).
    let parsedOutput: ReturnType<typeof def.output.safeParse>;
    try {
      parsedOutput = def.output.safeParse(result);
    } catch (err) {
      reportInternal(channel, err);
      return internalError();
    }
    if (!parsedOutput.success) {
      reportInternal(channel, parsedOutput.error);
      return fail('INVALID_OUTPUT', `Handler for ${channel} returned invalid data`);
    }
    return { ok: true, data: parsedOutput.data };
  }

  function register(ipcMain: IpcMainLike): () => void {
    for (const name of IPC_CHANNEL_NAMES) {
      // The preload sends at most one argument; extra arguments mean a tampered caller.
      ipcMain.handle(name, (event, ...args) =>
        args.length > 1
          ? Promise.resolve(fail('INVALID_INPUT', `Invalid input for ${name}`))
          : dispatch(name, event, args[0]).catch(internalError),
      );
    }
    return () => {
      for (const name of IPC_CHANNEL_NAMES) ipcMain.removeHandler(name);
    };
  }

  return { dispatch, register };
}
