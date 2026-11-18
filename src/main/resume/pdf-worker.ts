/**
 * pdf.js worker entry (B1-02, SECURITY §4.8). Built as its own file, `out/main/pdf-worker.js`
 * (electron.vite.config.ts), and run in a `worker_threads` Worker by `pdf-host.ts`, so pdf.js parses
 * PDFs off the main thread with its own heap limit. One request at a time; the host kills the worker
 * on timeout.
 */
import { parentPort } from 'node:worker_threads';
import { extractPdfText, PdfTextError } from './pdf-text';
import type { PdfWorkerReply, PdfWorkerRequest } from './pdf-protocol';

const port = parentPort;
if (!port) throw new Error('pdf-worker must run in a worker thread');

port.on('message', (req: PdfWorkerRequest) => {
  void (async () => {
    let reply: PdfWorkerReply;
    try {
      const text = await extractPdfText(new Uint8Array(req.pdf), req.options);
      reply = { id: req.id, ok: true, text };
    } catch (err) {
      reply = {
        id: req.id,
        ok: false,
        message: err instanceof PdfTextError ? err.message : `the PDF could not be read: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    port.postMessage(reply);
  })();
});
