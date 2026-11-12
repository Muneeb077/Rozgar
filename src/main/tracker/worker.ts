/**
 * Tracker worker entry (B1-B06 layer 2). Built as its own file, `out/main/tracker-worker.js`
 * (electron.vite.config.ts), and started by `excel-host.ts` with V8 heap limits and a timeout.
 */
import { parentPort } from 'node:worker_threads';
import { runExcelRequest } from './worker-ops';
import type { WorkerEnvelope, WorkerReply } from './worker-protocol';

const port = parentPort;
if (!port) throw new Error('tracker-worker must run as a worker thread');

port.on('message', (msg: WorkerEnvelope) => {
  void runExcelRequest(msg.request).then((response) => {
    const reply: WorkerReply = { id: msg.id, response };
    const transfer = 'buffer' in response && response.buffer ? [response.buffer.buffer as ArrayBuffer] : [];
    port.postMessage(reply, transfer);
  });
});
