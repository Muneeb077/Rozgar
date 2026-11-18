/**
 * Typed IPC client over `window.rozgar` (the preload bridge). The renderer never imports zod or the
 * channel schemas as values: only types from `shared/contracts/ipc` and the dependency-free helpers of
 * `ipc-channels` (zod's JIT would trip the strict CSP).
 *
 * One pattern for every screen:
 * - `call('jobs.list', filter)`: a typed promise for one channel;
 * - `useIpc(() => call(...), deps)`: load on mount / when deps change, with loading / error / retry;
 * - `useAction((id) => call(...))`: a user-triggered call with `pending` and `error`.
 * Errors become `UiError`s with a friendly message (`toUiError`).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { IpcChannelName, IpcInput, IpcOutput, RozgarApi } from '../../../shared/contracts/ipc';
import { parseIpcError, type IpcErrorCode, type IpcIssue } from '../../../shared/contracts/ipc-channels';

/** The bridge. Throws a clear error when the preload did not run (e.g. a unit test without a fake). */
export function bridge(): RozgarApi {
  const api = (globalThis as { rozgar?: RozgarApi }).rozgar;
  if (!api) throw new Error('window.rozgar is missing: the preload bridge did not load.');
  return api;
}

type Args<K extends IpcChannelName> = undefined extends IpcInput<K> ? [input?: IpcInput<K>] : [input: IpcInput<K>];

/** Calls one channel: `call('jobs.skip', { id })`. Rejects with the preload's encoded error. */
export function call<K extends IpcChannelName>(channel: K, ...args: Args<K>): Promise<IpcOutput<K>> {
  const [ns, method] = channel.split('.') as [string, string];
  if (!(globalThis as { rozgar?: RozgarApi }).rozgar) return Promise.reject(new UiError('UNAVAILABLE', 'window.rozgar is missing: the preload bridge did not load.'));
  const group = (bridge() as unknown as Record<string, Record<string, ((input?: unknown) => Promise<unknown>) | undefined> | undefined>)[ns];
  const fn = group?.[method];
  if (typeof fn !== 'function') return Promise.reject(new UiError('UNAVAILABLE', 'This feature is not available in this version of Rozgar.'));
  const result = fn(args[0]) as Promise<IpcOutput<K>>;
  if (!NOTICE_RAISERS.has(channel)) return result;
  // B3-A08: main may have raised a notice during this call; the notice bar re-reads at once.
  return result.finally(refreshNotices);
}

/** Calls after which main may have raised an app notice (tracker folder, Gmail, settings, wipe). */
const NOTICE_RAISERS: ReadonlySet<IpcChannelName> = new Set<IpcChannelName>([
  'settings.set',
  'settings.chooseTrackerFolder',
  'gmail.connect',
  'gmail.disconnect',
  'data.wipe',
  'discovery.runNow',
]);

/** Window event the notice bar listens to (B3-A08). */
export const NOTICES_CHANGED_EVENT = 'rozgar:notices-changed';

/** Asks the notice bar to re-read `app.notices()` now (e.g. when a discovery run ended). */
export function refreshNotices(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(NOTICES_CHANGED_EVENT));
}

/** Codes a `UiError` can carry: the IPC codes plus renderer-side ones. */
export type UiErrorCode = IpcErrorCode | 'UNAVAILABLE' | 'UNKNOWN';

const FRIENDLY: Record<UiErrorCode, string> = {
  UNKNOWN_CHANNEL: 'This feature is not available in this version of Rozgar.',
  UNAVAILABLE: 'This feature is not available in this version of Rozgar.',
  FORBIDDEN_SENDER: 'Rozgar refused this request because it did not come from the app window.',
  INVALID_INPUT: 'Some values are not valid. Check the highlighted fields and try again.',
  INVALID_OUTPUT: 'Rozgar received data it could not read. Try again; if it keeps happening, check the log.',
  NOT_IMPLEMENTED: 'This feature is not available in this version of Rozgar yet.',
  FAILED: 'The request did not complete.',
  INTERNAL: 'Something went wrong inside Rozgar. Details are in the log file; try again.',
  UNKNOWN: 'Something went wrong. Try again.',
};

/** An error ready to show: `message` is user-facing; `issues` are field-level (INVALID_INPUT). */
export class UiError extends Error {
  constructor(
    readonly code: UiErrorCode,
    message: string,
    readonly issues: readonly IpcIssue[] = [],
  ) {
    super(message);
    this.name = 'UiError';
  }

  /** True when retrying the same call may help. */
  get retryable(): boolean {
    return this.code === 'INTERNAL' || this.code === 'FAILED' || this.code === 'INVALID_OUTPUT' || this.code === 'UNKNOWN';
  }
}

/**
 * Maps anything thrown by `call` to a `UiError`. `FAILED` keeps main's own message (written for the
 * user, e.g. "The tracker file is locked"); the other codes get a fixed friendly text so internals
 * never reach the screen.
 */
export function toUiError(err: unknown): UiError {
  if (err instanceof UiError) return err;
  const parsed = parseIpcError(err);
  if (!parsed) return new UiError('UNKNOWN', FRIENDLY.UNKNOWN);
  const message = parsed.code === 'FAILED' && parsed.message.trim() !== '' ? parsed.message : FRIENDLY[parsed.code];
  return new UiError(parsed.code, message, parsed.issues ?? []);
}

/** The friendly text of a code (for tests and custom messages). */
export function friendlyMessage(code: UiErrorCode): string {
  return FRIENDLY[code];
}

type IpcState<T> = {
  status: 'loading' | 'ready' | 'error';
  data: T | undefined;
  error: UiError | null;
  /** The deps key the state belongs to. */
  key: string;
};

export interface UseIpcResult<T> {
  status: 'loading' | 'ready' | 'error';
  data: T | undefined;
  error: UiError | null;
  /** True while a (re)load runs with data already on screen. */
  refreshing: boolean;
  /** Loads again (keeps the current data visible meanwhile). */
  reload: () => void;
  /** Replaces the data locally (optimistic updates); the next reload overwrites it. */
  setData: (update: (prev: T | undefined) => T | undefined) => void;
}

export interface UseIpcOptions<T = unknown> {
  /**
   * Reload every `pollMs` ms while mounted (no push events exist: the renderer polls). A function
   * picks the interval from the current data (e.g. fast while a run is going); `undefined` = no poll.
   */
  pollMs?: number | ((data: T | undefined) => number | undefined) | undefined;
  /** When false the loader does not run (data stays as is). Default true. */
  enabled?: boolean;
}

/** Keeps `value` in a ref that effects and handlers read (refs may not be written during render). */
export function useLatest<V>(value: V): { readonly current: V } {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

/**
 * Runs `load` on mount and whenever `deps` change; only the latest request may update the state.
 * `deps` must be JSON-serialisable (filters, ids). `load` is read through a ref, so it may be an
 * inline closure.
 */
export function useIpc<T>(load: () => Promise<T>, deps: readonly unknown[], options: UseIpcOptions<T> = {}): UseIpcResult<T> {
  const { enabled = true } = options;
  const key = JSON.stringify(deps);
  const [state, setState] = useState<IpcState<T>>({ status: 'loading', data: undefined, error: null, key: '' });
  const pollMs = typeof options.pollMs === 'function' ? options.pollMs(state.data) : options.pollMs;
  const [tick, setTick] = useState(0);
  const [inFlight, setInFlight] = useState(false);
  const loadRef = useLatest(load);
  const seq = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    const mine = ++seq.current;
    let alive = true;
    loadRef.current().then(
      (data) => {
        if (!alive || mine !== seq.current) return;
        setState({ status: 'ready', data, error: null, key });
        setInFlight(false);
      },
      (err: unknown) => {
        if (!alive || mine !== seq.current) return;
        setState((prev) => ({ status: 'error', data: prev.data, error: toUiError(err), key }));
        setInFlight(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [key, tick, enabled, loadRef]);

  useEffect(() => {
    if (!pollMs || !enabled) return;
    const timer = setInterval(() => setTick((t) => t + 1), pollMs);
    return () => clearInterval(timer);
  }, [pollMs, enabled]);

  const reload = useCallback(() => {
    setInFlight(true);
    setTick((t) => t + 1);
  }, []);
  const setData = useCallback((update: (prev: T | undefined) => T | undefined) => {
    setState((prev) => {
      const next = update(prev.data);
      return next === undefined ? prev : { ...prev, status: 'ready', data: next, error: null };
    });
  }, []);

  const stale = state.key !== key;
  const status = state.data === undefined && stale && state.status !== 'error' ? 'loading' : state.status;
  return {
    status,
    data: state.data,
    error: status === 'error' ? state.error : null,
    refreshing: state.data !== undefined && (stale || inFlight),
    reload,
    setData,
  };
}

export interface UseActionResult<A extends unknown[], T> {
  /** Runs the action; resolves to the result, or `undefined` when it failed (see `error`). */
  run: (...args: A) => Promise<T | undefined>;
  pending: boolean;
  error: UiError | null;
  reset: () => void;
}

/** A user-triggered call. Never throws: failures land in `error` (and the caller may toast them). */
export function useAction<A extends unknown[], T>(
  fn: (...args: A) => Promise<T>,
  options: { onError?: (error: UiError) => void } = {},
): UseActionResult<A, T> {
  const fnRef = useLatest(fn);
  const onErrorRef = useLatest(options.onError);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<UiError | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(async (...args: A) => {
    setPending(true);
    setError(null);
    try {
      return await fnRef.current(...args);
    } catch (err) {
      const e = toUiError(err);
      if (mounted.current) setError(e);
      onErrorRef.current?.(e);
      return undefined;
    } finally {
      if (mounted.current) setPending(false);
    }
  }, [fnRef, onErrorRef]);
  const reset = useCallback(() => setError(null), []);
  return { run, pending, error, reset };
}
