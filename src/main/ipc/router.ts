import type { IpcMainInvokeEvent } from 'electron';
import type { z } from 'zod';
import {
  IPC_CHANNEL_NAMES,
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

const MAX_ISSUES = 20;

function fail(code: IpcError['code'], message: string, issues?: IpcIssue[]): IpcResult<never> {
  return { ok: false, error: issues ? { code, message, issues } : { code, message } };
}

function toIssues(error: z.ZodError): IpcIssue[] {
  return error.issues.slice(0, MAX_ISSUES).map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }));
}

export function isIpcChannelName(name: unknown): name is IpcChannelName {
  return typeof name === 'string' && Object.hasOwn(channels, name);
}

export function createIpcRouter(options: IpcRouterOptions): IpcRouter {
  const { handlers, isTrustedSender, onInternalError } = options;

  async function dispatch(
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
    const parsedInput = def.input.safeParse(rawInput);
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
        return fail('FAILED', err.message);
      }
      onInternalError?.(channel, err);
      return fail('INTERNAL', 'Internal error');
    }

    const parsedOutput = def.output.safeParse(result);
    if (!parsedOutput.success) {
      onInternalError?.(channel, parsedOutput.error);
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
          : dispatch(name, event, args[0]),
      );
    }
    return () => {
      for (const name of IPC_CHANNEL_NAMES) ipcMain.removeHandler(name);
    };
  }

  return { dispatch, register };
}
