/**
 * Tracker worker entry (B1-B06 layer 2, B2-02). Built as its own file, `out/main/tracker-worker.js`
 * (electron.vite.config.ts), and started by `excel-host.ts` as a separate process with a V8 heap cap
 * and a per-request timeout:
 *
 * - in Electron main: a `utilityProcess` (messages through `process.parentPort`);
 * - under Node (tests, Electron-as-Node): `child_process.fork` (messages through `process.send`).
 */
import { runExcelRequest } from './worker-ops';
import type { WorkerEnvelope, WorkerReply } from './worker-protocol';

interface ParentPortLike {
  on(event: 'message', listener: (e: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

const parentPort = (process as unknown as { parentPort?: ParentPortLike }).parentPort;

/** Same values as excel-host.ts (not imported, to keep ExcelJS-free code out of this bundle's graph). */
const RSS_LIMIT_ARG = '--rss-limit-mb=';
const OOM_EXIT_CODE = 87;

// Own RSS watchdog: array buffers and native memory are outside V8's heap cap. Runs whenever ExcelJS
// yields (it parses asynchronously); the heap cap covers long synchronous stretches.
const limitArg = process.argv.find((a) => a.startsWith(RSS_LIMIT_ARG));
const rssLimit = limitArg ? Number(limitArg.slice(RSS_LIMIT_ARG.length)) * 1024 * 1024 : 0;
if (Number.isFinite(rssLimit) && rssLimit > 0) {
  setInterval(() => {
    if (process.memoryUsage.rss() > rssLimit) {
      process.stderr.write('rozgar tracker worker: out of memory (rss limit)\n');
      process.exit(OOM_EXIT_CODE);
    }
  }, 25).unref();
}

function handle(msg: WorkerEnvelope, reply: (r: WorkerReply) => void): void {
  void runExcelRequest(msg.request).then((response) => reply({ id: msg.id, response }));
}

if (parentPort) {
  parentPort.on('message', (e) => handle(e.data as WorkerEnvelope, (r) => parentPort.postMessage(r)));
} else if (typeof process.send === 'function') {
  const send = process.send.bind(process);
  process.on('message', (m) => handle(m as WorkerEnvelope, (r) => void send(r)));
  // The parent went away: nothing left to serve.
  process.on('disconnect', () => process.exit(0));
} else {
  throw new Error('tracker-worker must run as a utility process or a forked child');
}
