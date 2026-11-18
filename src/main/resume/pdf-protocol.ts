/** Messages between `pdf-host.ts` (main) and `pdf-worker.ts` (worker thread). Types only. */
import type { ExtractOptions, PdfText } from './pdf-text';

export interface PdfWorkerRequest {
  id: number;
  /** The PDF bytes (transferred). */
  pdf: ArrayBuffer;
  options: ExtractOptions;
}

export type PdfWorkerReply = { id: number; ok: true; text: PdfText } | { id: number; ok: false; message: string };
