/**
 * Runs ExcelJS requests in a `worker_threads` Worker (B1-B06 layer 2). The worker has V8 heap limits
 * and every request a timeout, so a workbook that slips past the zip guard and still needs gigabytes
 * or minutes ends in a typed failure (`ExcelWorkerError`) instead of an out-of-memory abort of main.
 *
 * - One worker per limit set, shared by every TrackerService using it, reused across requests and
 *   terminated after `idleMs` without work (it never keeps the process alive: `unref`).
 * - A main-thread watchdog terminates the worker when the process RSS grows past the request's
 *   memory budget; V8 `resourceLimits` (2x the budget) and the timeout back it up.
 * - Requests run one at a time. Out of memory, timeout or a crash terminates the worker; the next
 *   request starts a fresh one.
 * - Built app: the worker is `out/main/tracker-worker.js`, a separate entry in electron.vite.config.ts,
 *   resolved next to (or one level above, from a chunk) the module that contains this code. From
 *   source (Vitest) the TypeScript entry runs through tsx, a dev-only loader.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { ExcelRequest, ExcelResponse, WorkerEnvelope, WorkerReply } from './worker-protocol';

export interface ExcelWorkerOptions {
  /** Per request, from dispatch to reply (default 30 s). */
  timeoutMs?: number;
  /**
   * Memory budget of one request (default 768 MB): the process RSS may grow this much while the worker
   * runs it, or the worker is terminated (`out_of_memory`). The worker's V8 heap is hard-capped at
   * twice this (`resourceLimits`) as a second net.
   */
  memoryMb?: number;
  /** Terminate the worker after this long without requests (default 15 s). */
  idleMs?: number;
  /** Worker entry override (tests: the built `out/main/tracker-worker.js`). */
  entry?: URL;
}

export const DEFAULT_EXCEL_WORKER_TIMEOUT_MS = 30_000;
export const DEFAULT_EXCEL_WORKER_MEMORY_MB = 768;
/** How often main samples RSS while a request runs. */
const WATCH_INTERVAL_MS = 20;
const DEFAULT_IDLE_MS = 15_000;
export const TRACKER_WORKER_FILE = 'tracker-worker.js';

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

function spawn(entry: WorkerEntry, heapMb: number): Worker {
  const resourceLimits = { maxOldGenerationSizeMb: heapMb, stackSizeMb: 4 };
  if (!entry.source) return new Worker(entry.url, { resourceLimits });
  // Dev/test only: load the TypeScript entry through tsx inside the worker.
  // The ESM build of tsx's API (require.resolve picks the CommonJS one, which can't load in a worker).
  const api = createRequire(import.meta.url).resolve('tsx/esm/api');
  const tsx = pathToFileURL(api.replace(/\.cjs$/, '.mjs')).href;
  const code = `import(${JSON.stringify(tsx)}).then((m) => { m.register(); return import(${JSON.stringify(entry.url.href)}); })`;
  return new Worker(code, { eval: true, resourceLimits });
}

export interface ExcelHost {
  run(request: ExcelRequest): Promise<ExcelResponse>;
  /** Terminates the worker now (tests). */
  close(): Promise<void>;
}

interface Pending {
  id: number;
  worker: Worker;
  watch: NodeJS.Timeout;
  resolve: (r: ExcelResponse) => void;
  reject: (e: ExcelWorkerError) => void;
  timer: NodeJS.Timeout;
}

export function createExcelHost(opts: ExcelWorkerOptions = {}): ExcelHost {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_EXCEL_WORKER_TIMEOUT_MS;
  const memoryMb = opts.memoryMb ?? DEFAULT_EXCEL_WORKER_MEMORY_MB;
  const idleMs = opts.idleMs ?? DEFAULT_IDLE_MS;
  let worker: Worker | null = null;
  let pending: Pending | null = null;
  let idle: NodeJS.Timeout | null = null;
  let nextId = 1;
  let chain: Promise<unknown> = Promise.resolve();

  function fail(w: Worker, kind: ExcelWorkerFailure): void {
    if (worker === w) worker = null;
    void w.terminate().catch(() => undefined);
    const p = pending;
    // Only the request running on `w` fails (a late 'exit' of a replaced worker must not hit the next one).
    if (!p || p.worker !== w) return;
    pending = null;
    clearTimeout(p.timer);
    clearInterval(p.watch);
    p.reject(new ExcelWorkerError(kind));
  }

  function start(): Worker {
    const entry = opts.entry ? { url: opts.entry, source: /\.[cm]?ts$/.test(opts.entry.pathname) } : resolveTrackerWorker();
    if (!entry) throw new ExcelWorkerError('unavailable');
    let w: Worker;
    try {
      w = spawn(entry, memoryMb * 2);
    } catch {
      throw new ExcelWorkerError('unavailable');
    }
    w.unref();
    w.on('message', (msg: WorkerReply) => {
      const p = pending;
      if (!p || p.worker !== w || msg?.id !== p.id) return;
      pending = null;
      clearTimeout(p.timer);
      clearInterval(p.watch);
      p.resolve(msg.response);
    });
    w.on('error', (err: NodeJS.ErrnoException) => {
      fail(w, err?.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'out_of_memory' : 'crashed');
    });
    w.on('exit', () => fail(w, 'crashed'));
    return w;
  }

  function dispatch(request: ExcelRequest): Promise<ExcelResponse> {
    if (idle) {
      clearTimeout(idle);
      idle = null;
    }
    return new Promise<ExcelResponse>((resolve, reject) => {
      let w: Worker;
      try {
        w = worker ??= start();
      } catch (err) {
        reject(err instanceof ExcelWorkerError ? err : new ExcelWorkerError('unavailable'));
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => fail(w, 'timeout'), timeoutMs);
      timer.unref();
      // Watchdog (main thread, so it runs while ExcelJS blocks the worker): terminate well before V8's
      // hard heap limit. Node's resourceLimits alone is not enough: a worker that reaches its heap limit
      // can still abort the whole process ("Reached heap limit", seen with 128-512 MB limits on Node 23).
      //
      // Memory main frees while the request runs (e.g. the guard's garbage from re-packing a large
      // workbook) lowers RSS and would hide the same amount of worker growth, so it is added back:
      // growth = RSS change + main heap / external memory released since dispatch.
      const m0 = process.memoryUsage();
      const budget = memoryMb * 1024 * 1024;
      const watch = setInterval(() => {
        const m = process.memoryUsage();
        const growth = m.rss - m0.rss + Math.max(0, m0.heapTotal - m.heapTotal) + Math.max(0, m0.external - m.external);
        if (growth > budget) fail(w, 'out_of_memory');
      }, WATCH_INTERVAL_MS);
      watch.unref();
      pending = { id, worker: w, watch, resolve, reject, timer };
      const envelope: WorkerEnvelope = { id, request };
      try {
        w.postMessage(envelope);
      } catch {
        fail(w, 'crashed');
      }
    }).finally(() => {
      if (worker) {
        const w = worker;
        idle = setTimeout(() => {
          if (worker === w && !pending) {
            worker = null;
            void w.terminate().catch(() => undefined);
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
      const w = worker;
      worker = null;
      await w?.terminate();
    },
  };
}

const shared = new Map<string, ExcelHost>();

/** The host shared by every service with the same options. */
export function sharedExcelHost(opts: ExcelWorkerOptions = {}): ExcelHost {
  const key = JSON.stringify([opts.timeoutMs, opts.memoryMb, opts.idleMs, opts.entry?.href]);
  let host = shared.get(key);
  if (!host) {
    host = createExcelHost(opts);
    shared.set(key, host);
  }
  return host;
}
