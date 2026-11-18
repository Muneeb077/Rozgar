/**
 * Runs pdf.js text extraction in a `worker_threads` Worker (B1-02, SECURITY §4.8): no PDF is parsed
 * on the main thread. Works the same in Electron main (packaged or not) and in Node (Vitest).
 *
 * - One shared worker, started on first use, reused, terminated after `idleMs` without work. Requests
 *   run one at a time, each with a timeout (the worker is terminated on timeout and restarted for the
 *   next request). The worker's V8 heap is capped (`resourceLimits`).
 * - Entry: built app `out/main/pdf-worker.js` (its own entry in electron.vite.config.ts), next to or
 *   one level above the module that contains this code (a chunk). From source (Vitest) the TypeScript
 *   entry runs through the tsx loader (dev only).
 * - Every failure (timeout, crash, heap limit, missing entry, unreadable PDF) is a `PdfTextError`, so
 *   the ATS check reports `pdf_readable: false` and the PDF is never used.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { PdfWorkerReply, PdfWorkerRequest } from './pdf-protocol';
import { PdfTextError, type ExtractOptions, type PdfText } from './pdf-text';

export const PDF_WORKER_FILE = 'pdf-worker.js';
export const DEFAULT_PDF_TIMEOUT_MS = 30_000;
export const DEFAULT_PDF_HEAP_MB = 512;
const DEFAULT_IDLE_MS = 10_000;
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

export interface PdfWorkerEntry {
  url: URL;
  /** True for the TypeScript source entry (needs the tsx loader). */
  source: boolean;
}

/** Where the worker entry is, relative to the module URL `from` (this module by default). */
export function resolvePdfWorker(from: string = import.meta.url, exists: (path: string) => boolean = existsSync): PdfWorkerEntry | null {
  if (/\.[cm]?ts$/.test(new URL(from).pathname)) return { url: new URL('./pdf-worker.ts', from), source: true };
  for (const rel of [`./${PDF_WORKER_FILE}`, `../${PDF_WORKER_FILE}`]) {
    const url = new URL(rel, from);
    if (exists(fileURLToPath(url))) return { url, source: false };
  }
  return null;
}

export interface PdfHostOptions {
  timeoutMs?: number;
  heapMb?: number;
  idleMs?: number;
  /** Entry override (tests: the built `out/main/pdf-worker.js`). */
  entry?: PdfWorkerEntry;
}

export interface PdfHost {
  extract(pdf: Uint8Array, options?: ExtractOptions): Promise<PdfText>;
  /** Terminates the worker (the next request starts a new one). */
  close(): Promise<void>;
  /** Worker thread id while one runs (tests). */
  threadId(): number | null;
}

/** A worker for the TypeScript source: registers tsx in the worker thread, then imports the entry. */
function sourceWorker(entry: URL, options: ConstructorParameters<typeof Worker>[1]): Worker {
  const api = pathToFileURL(createRequire(import.meta.url).resolve('tsx/esm/api').replace(/\.cjs$/, '.mjs')).href;
  const code = `const { register } = await import(${JSON.stringify(api)}); register(); await import(${JSON.stringify(entry.href)});`;
  return new Worker(new URL(`data:text/javascript,${encodeURIComponent(code)}`), options);
}

export function createPdfHost(options: PdfHostOptions = {}): PdfHost {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PDF_TIMEOUT_MS;
  const heapMb = options.heapMb ?? DEFAULT_PDF_HEAP_MB;
  const idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
  let worker: Worker | null = null;
  let seq = 0;
  let chain: Promise<unknown> = Promise.resolve();
  let idleTimer: NodeJS.Timeout | null = null;
  let current: { id: number; settle: (r: PdfWorkerReply | Error) => void } | null = null;

  const stop = (w: Worker | null) => {
    if (!w) return Promise.resolve();
    if (worker === w) worker = null;
    return w.terminate().then(
      () => undefined,
      () => undefined,
    );
  };

  function start(): Worker {
    const entry = options.entry ?? resolvePdfWorker();
    if (!entry) throw new PdfTextError('the PDF reader is not available');
    const workerOptions = { resourceLimits: { maxOldGenerationSizeMb: heapMb, maxYoungGenerationSizeMb: 64 }, stdout: false, stderr: false };
    const w = entry.source ? sourceWorker(entry.url, workerOptions) : new Worker(entry.url, workerOptions);
    w.on('message', (reply: PdfWorkerReply) => {
      if (current && reply.id === current.id) current.settle(reply);
    });
    const failed = (err: Error) => {
      if (worker === w) worker = null;
      current?.settle(err);
    };
    w.on('error', (err) => failed(err instanceof Error ? err : new Error(String(err))));
    w.on('exit', (code) => failed(new Error(`pdf worker exited (${code})`)));
    w.unref();
    return w;
  }

  function run(pdf: Uint8Array, extract: ExtractOptions): Promise<PdfText> {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    let w: Worker;
    try {
      w = worker ?? (worker = start());
    } catch (err) {
      return Promise.reject(err instanceof PdfTextError ? err : new PdfTextError('the PDF reader could not start'));
    }
    const id = ++seq;
    return new Promise<PdfText>((resolve, reject) => {
      const timer = setTimeout(() => {
        void stop(w);
        settle(new PdfTextError('reading the PDF took too long'));
      }, timeoutMs);
      const settle = (r: PdfWorkerReply | Error) => {
        if (!current || current.id !== id) return;
        current = null;
        clearTimeout(timer);
        w.unref();
        if (r instanceof Error) {
          void stop(w);
          reject(r instanceof PdfTextError ? r : new PdfTextError(/heap|memory/i.test(r.message) ? 'the PDF needs too much memory to read' : 'the PDF reader stopped unexpectedly'));
        } else if (r.ok) resolve(r.text);
        else reject(new PdfTextError(r.message));
      };
      current = { id, settle };
      w.ref();
      const copy = new Uint8Array(pdf).buffer;
      const req: PdfWorkerRequest = { id, pdf: copy, options: extract };
      try {
        w.postMessage(req, [copy]);
      } catch {
        settle(new PdfTextError('the PDF could not be sent to the reader'));
      }
    });
  }

  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (!current) void stop(worker);
    }, idleMs);
    idleTimer.unref();
  };

  return {
    extract(pdf, extract = {}) {
      const maxBytes = extract.maxBytes ?? DEFAULT_MAX_BYTES;
      if (pdf.byteLength > maxBytes) return Promise.reject(new PdfTextError(`the PDF is larger than ${maxBytes} bytes`));
      const next = chain.then(() => run(pdf, extract));
      chain = next.then(armIdle, armIdle);
      return next;
    },
    async close() {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = null;
      await stop(worker);
    },
    threadId: () => worker?.threadId ?? null,
  };
}

let shared: PdfHost | null = null;

/** The process-wide host used by the ATS checker. */
export function sharedPdfHost(): PdfHost {
  return (shared ??= createPdfHost());
}

/** `extractPdfText` off the main thread (the ATS checker's default). */
export function extractPdfTextOffThread(pdf: Uint8Array, options?: ExtractOptions): Promise<PdfText> {
  return sharedPdfHost().extract(pdf, options);
}
