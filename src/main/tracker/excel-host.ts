/**
 * Runs ExcelJS requests in a separate OS process (B1-B06 layer 2, B2-02). A workbook that slips past
 * the zip guard and still needs gigabytes or minutes kills only that process; main gets a typed
 * failure (`ExcelWorkerError`) and the next request starts a fresh child.
 *
 * - **Electron main** (production): an Electron `utilityProcess` (`electronUtilityForker`, injected
 *   by `src/main/index.ts`). **Node** (Vitest, scripts, Electron-as-Node): `child_process.fork` with
 *   the same message protocol (`nodeForker`, the default).
 * - Limits per child: its resident memory may reach `memoryMb` above an idle child's (RSS cap =
 *   memoryMb + 96 MB). The child watches its own RSS (exit {@link WORKER_OOM_EXIT_CODE}); main also
 *   samples it where the runtime reports it (Electron: `app.getAppMetrics()`); and V8 old space is
 *   hard-capped at 2x memoryMb (`--max-old-space-size`) for when the child's event loop is blocked.
 *   Every request has a timeout. Only the child's memory counts, never main's (the B2-02 problem).
 * - One child per limit set, shared by every TrackerService using it, reused across requests and
 *   killed after `idleMs` without work. Requests run one at a time.
 * - Out of memory (V8 heap-limit abort, sampled RSS over budget), timeout, or a crash kill the child;
 *   the request fails with `out_of_memory` / `timeout` / `crashed`, a missing entry with `unavailable`.
 * - Built app: the entry is `out/main/tracker-worker.js` (its own entry in electron.vite.config.ts),
 *   resolved next to (or one level above, from a chunk) the module that contains this code. From
 *   source (Vitest) the TypeScript entry runs through the tsx loader (dev only).
 */
import { fork as forkChild } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ExcelRequest, ExcelResponse, WorkerEnvelope, WorkerReply } from './worker-protocol';

export interface ExcelWorkerOptions {
  /** Per request, from dispatch to reply (default 30 s). */
  timeoutMs?: number;
  /**
   * Memory budget of one child (default 768 MB): how far its resident memory may grow above an idle
   * child's before it is killed (`out_of_memory`). Its V8 heap is hard-capped at twice this.
   */
  memoryMb?: number;
  /** Kill the child after this long without requests (default 15 s). */
  idleMs?: number;
  /** Worker entry override (tests: the built `out/main/tracker-worker.js`). */
  entry?: URL;
  /** How the child is started (default `nodeForker`; Electron main passes `electronUtilityForker`). */
  fork?: ProcessForker;
}

export const DEFAULT_EXCEL_WORKER_TIMEOUT_MS = 30_000;
export const DEFAULT_EXCEL_WORKER_MEMORY_MB = 768;
/** How often main samples the child's memory while a request runs. */
const WATCH_INTERVAL_MS = 50;
const DEFAULT_IDLE_MS = 15_000;
export const TRACKER_WORKER_FILE = 'tracker-worker.js';
/** Resident memory of an idle child (runtime + bundled ExcelJS), added to the budget for the RSS cap. */
const BASELINE_RSS_MB = 96;
/** Exit code the worker uses when its own RSS watchdog fires. */
export const WORKER_OOM_EXIT_CODE = 87;
/** Worker argument carrying its RSS cap (`--rss-limit-mb=<n>`). */
export const RSS_LIMIT_ARG = '--rss-limit-mb=';

export type ExcelWorkerFailure = 'out_of_memory' | 'timeout' | 'crashed' | 'unavailable';

export class ExcelWorkerError extends Error {
  constructor(readonly kind: ExcelWorkerFailure) {
    super(`tracker worker: ${kind}`);
    this.name = 'ExcelWorkerError';
  }
}

export interface WorkerEntry {
  url: URL;
  /** True for the TypeScript source entry (needs the tsx loader). */
  source: boolean;
}

/**
 * Where the worker entry is, relative to the module URL `from` (this module by default). Bundled code
 * lives in `out/main/index.js` or a chunk under `out/main/chunks/`; the worker is `out/main/tracker-worker.js`.
 */
export function resolveTrackerWorker(from: string = import.meta.url, exists: (path: string) => boolean = existsSync): WorkerEntry | null {
  if (/\.[cm]?ts$/.test(new URL(from).pathname)) return { url: new URL('./worker.ts', from), source: true };
  for (const rel of [`./${TRACKER_WORKER_FILE}`, `../${TRACKER_WORKER_FILE}`]) {
    const url = new URL(rel, from);
    if (exists(fileURLToPath(url))) return { url, source: false };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Process forkers
// ---------------------------------------------------------------------------------------------

export interface ChildExit {
  code: number | null;
  signal: string | null;
  /** The child died of a V8 heap-limit abort (seen on its stderr). */
  oom: boolean;
}

export interface ChildEvents {
  message(reply: WorkerReply): void;
  exit(info: ChildExit): void;
}

export interface ChildHandle {
  send(envelope: WorkerEnvelope): void;
  kill(): void;
  /** Keep the parent alive while a request is pending (Node); no-op where it does not apply. */
  ref(): void;
  unref(): void;
  /** The child's resident memory in bytes, or null when the runtime cannot tell. */
  memoryBytes(): number | null;
}

export interface ForkSpec {
  /** Absolute path of the entry module. */
  modulePath: string;
  /** TypeScript source (load through tsx). */
  source: boolean;
  /** `--max-old-space-size` for the child. */
  heapMb: number;
  /** The child's own RSS cap (its watchdog exits with {@link WORKER_OOM_EXIT_CODE} above it). */
  rssLimitMb: number;
}

export type ProcessForker = (spec: ForkSpec, events: ChildEvents) => ChildHandle;

/** V8's fatal heap-limit messages ("Reached heap limit", "JavaScript heap out of memory"). */
const OOM_TEXT = /heap limit|heap out of memory|out of memory|Allocation failed/i;
const STDERR_TAIL = 8 * 1024;

function stderrTail(): { push(chunk: Buffer | string): void; text(): string } {
  let tail = '';
  return {
    push(chunk) {
      tail = (tail + chunk.toString()).slice(-STDERR_TAIL);
    },
    text: () => tail,
  };
}

function tsxLoaderUrl(): string {
  return pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
}

/** `child_process.fork` (Node, Vitest, Electron-as-Node). Structured-clone messages (`advanced`). */
export const nodeForker: ProcessForker = (spec, events) => {
  const execArgv = [...(spec.source ? ['--import', tsxLoaderUrl()] : []), `--max-old-space-size=${spec.heapMb}`];
  const child = forkChild(spec.modulePath, [`${RSS_LIMIT_ARG}${spec.rssLimitMb}`], {
    execArgv,
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  const err = stderrTail();
  child.stderr?.on('data', (c: Buffer) => err.push(c));
  child.on('message', (m) => events.message(m as WorkerReply));
  let exited = false;
  const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    if (exited) return;
    exited = true;
    events.exit({ code, signal, oom: code === WORKER_OOM_EXIT_CODE || OOM_TEXT.test(err.text()) || signal === 'SIGABRT' || code === 134 });
  };
  child.on('exit', onExit);
  child.on('error', () => onExit(null, null));
  child.unref();
  child.channel?.unref();
  return {
    send(envelope) {
      child.send(envelope, (e) => {
        if (e) child.kill('SIGKILL');
      });
    },
    kill() {
      child.kill('SIGKILL');
    },
    ref() {
      child.ref();
      child.channel?.ref();
    },
    unref() {
      child.unref();
      child.channel?.unref();
    },
    memoryBytes: () => null,
  };
};

/** The parts of Electron's `utilityProcess` child this module uses. */
export interface UtilityChildLike {
  readonly pid: number | undefined;
  readonly stderr: NodeJS.ReadableStream | null;
  postMessage(message: unknown): void;
  kill(): boolean;
  on(event: 'spawn', listener: () => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  on(event: 'message', listener: (message: unknown) => void): unknown;
}

export interface ElectronUtilitySurface {
  utilityProcess: {
    fork(modulePath: string, args: string[], options: { execArgv: string[]; serviceName: string; stdio: ['ignore', 'ignore', 'pipe'] }): UtilityChildLike;
  };
  /** `app.getAppMetrics` (memory.workingSetSize in KB). */
  getAppMetrics?: () => readonly { pid: number; memory: { workingSetSize: number } }[];
}

/**
 * Electron main: the tracker child is a `utilityProcess` (a sandbox-less Node service process that
 * Electron tears down with the app). Messages queue until the child has spawned.
 */
export function electronUtilityForker(electron: ElectronUtilitySurface): ProcessForker {
  return (spec, events) => {
    if (spec.source) throw new ExcelWorkerError('unavailable');
    const child = electron.utilityProcess.fork(spec.modulePath, [`${RSS_LIMIT_ARG}${spec.rssLimitMb}`], {
      execArgv: [`--max-old-space-size=${spec.heapMb}`],
      serviceName: 'Rozgar Tracker',
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const err = stderrTail();
    child.stderr?.on('data', (c: Buffer) => err.push(c));
    let spawned = false;
    let exited = false;
    const queue: WorkerEnvelope[] = [];
    child.on('spawn', () => {
      spawned = true;
      for (const m of queue.splice(0)) child.postMessage(m);
    });
    child.on('message', (m) => events.message(m as WorkerReply));
    child.on('exit', (code) => {
      if (exited) return;
      exited = true;
      // Give the stderr pipe a moment to deliver V8's last words before classifying.
      setTimeout(() => events.exit({ code, signal: null, oom: code === WORKER_OOM_EXIT_CODE || OOM_TEXT.test(err.text()) }), 20).unref();
    });
    return {
      send(envelope) {
        if (spawned) child.postMessage(envelope);
        else queue.push(envelope);
      },
      kill() {
        child.kill();
      },
      ref() {},
      unref() {},
      memoryBytes() {
        const pid = child.pid;
        if (pid === undefined || !electron.getAppMetrics) return null;
        try {
          const m = electron.getAppMetrics().find((p) => p.pid === pid);
          return m ? m.memory.workingSetSize * 1024 : null;
        } catch {
          return null;
        }
      },
    };
  };
}

// ---------------------------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------------------------

export interface ExcelHost {
  run(request: ExcelRequest): Promise<ExcelResponse>;
  /** Kills the child now (tests, app quit). */
  close(): Promise<void>;
}

interface Child {
  handle: ChildHandle;
  /** Set once the child has exited. */
  exit: ChildExit | null;
}

interface Pending {
  id: number;
  child: Child;
  watch: NodeJS.Timeout;
  resolve: (r: ExcelResponse) => void;
  reject: (e: ExcelWorkerError) => void;
  timer: NodeJS.Timeout;
}

export function createExcelHost(opts: ExcelWorkerOptions = {}): ExcelHost {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_EXCEL_WORKER_TIMEOUT_MS;
  const memoryMb = opts.memoryMb ?? DEFAULT_EXCEL_WORKER_MEMORY_MB;
  const idleMs = opts.idleMs ?? DEFAULT_IDLE_MS;
  const forker = opts.fork ?? nodeForker;
  let current: Child | null = null;
  let pending: Pending | null = null;
  let idle: NodeJS.Timeout | null = null;
  let nextId = 1;
  let chain: Promise<unknown> = Promise.resolve();

  /** Ends `child` and fails the request running on it (only that one). */
  function fail(child: Child, kind: ExcelWorkerFailure): void {
    if (current === child) current = null;
    try {
      child.handle.kill();
    } catch {
      // Already gone.
    }
    const p = pending;
    if (!p || p.child !== child) return;
    pending = null;
    clearTimeout(p.timer);
    clearInterval(p.watch);
    child.handle.unref();
    p.reject(new ExcelWorkerError(kind));
  }

  function start(): Child {
    const entry = opts.entry ? { url: opts.entry, source: /\.[cm]?ts$/.test(opts.entry.pathname) } : resolveTrackerWorker();
    if (!entry) throw new ExcelWorkerError('unavailable');
    const modulePath = fileURLToPath(entry.url);
    if (!existsSync(modulePath)) throw new ExcelWorkerError('unavailable');
    const child: Child = { handle: undefined as unknown as ChildHandle, exit: null };
    try {
      child.handle = forker(
        { modulePath, source: entry.source, heapMb: memoryMb * 2, rssLimitMb: memoryMb + BASELINE_RSS_MB },
        {
          message(msg) {
            const p = pending;
            if (!p || p.child !== child || msg?.id !== p.id) return;
            pending = null;
            clearTimeout(p.timer);
            clearInterval(p.watch);
            child.handle.unref();
            p.resolve(msg.response);
          },
          exit(info) {
            child.exit = info;
            fail(child, info.oom ? 'out_of_memory' : 'crashed');
          },
        },
      );
    } catch {
      throw new ExcelWorkerError('unavailable');
    }
    return child;
  }

  function dispatch(request: ExcelRequest): Promise<ExcelResponse> {
    if (idle) {
      clearTimeout(idle);
      idle = null;
    }
    return new Promise<ExcelResponse>((resolve, reject) => {
      let child: Child;
      try {
        child = current ??= start();
      } catch (err) {
        reject(err instanceof ExcelWorkerError ? err : new ExcelWorkerError('unavailable'));
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => fail(child, 'timeout'), timeoutMs);
      timer.unref();
      // The child's own memory, where the runtime reports it (Electron). Main's memory is never counted.
      const budget = (memoryMb + BASELINE_RSS_MB) * 1024 * 1024;
      const watch = setInterval(() => {
        const bytes = child.handle.memoryBytes();
        if (bytes !== null && bytes > budget) fail(child, 'out_of_memory');
      }, WATCH_INTERVAL_MS);
      watch.unref();
      pending = { id, child, watch, resolve, reject, timer };
      child.handle.ref();
      const envelope: WorkerEnvelope = { id, request };
      try {
        child.handle.send(envelope);
      } catch {
        fail(child, 'crashed');
      }
    }).finally(() => {
      if (current) {
        const c = current;
        idle = setTimeout(() => {
          if (current === c && !pending) {
            current = null;
            c.handle.kill();
          }
        }, idleMs);
        idle.unref();
      }
    });
  }

  return {
    run(request) {
      const result = chain.then(
        () => dispatch(request),
        () => dispatch(request),
      );
      chain = result.catch(() => undefined);
      return result;
    },
    async close() {
      await chain;
      if (idle) clearTimeout(idle);
      const c = current;
      current = null;
      c?.handle.kill();
    },
  };
}

const shared = new Map<string, ExcelHost>();
const forkerIds = new WeakMap<ProcessForker, number>();
let nextForkerId = 1;

function forkerKey(f: ProcessForker | undefined): number {
  if (!f) return 0;
  let id = forkerIds.get(f);
  if (id === undefined) {
    id = nextForkerId++;
    forkerIds.set(f, id);
  }
  return id;
}

/** The host shared by every service with the same options. */
export function sharedExcelHost(opts: ExcelWorkerOptions = {}): ExcelHost {
  const key = JSON.stringify([opts.timeoutMs, opts.memoryMb, opts.idleMs, opts.entry?.href, forkerKey(opts.fork)]);
  let host = shared.get(key);
  if (!host) {
    host = createExcelHost(opts);
    shared.set(key, host);
  }
  return host;
}

/** Kills every shared child (app quit). Waits for requests in flight. */
export async function closeSharedExcelHosts(): Promise<void> {
  const hosts = [...shared.values()];
  shared.clear();
  await Promise.all(hosts.map((h) => h.close().catch(() => undefined)));
}
