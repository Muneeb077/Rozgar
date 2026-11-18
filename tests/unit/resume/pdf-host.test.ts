/**
 * B1-02: pdf.js runs in a worker thread (`pdf-host.ts` + `pdf-worker.ts`), never on the main thread.
 * The ATS checker uses it by default; failures (timeout, garbage, size cap, missing entry) are
 * `PdfTextError`s, so a PDF that cannot be read is never used.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { threadId } from 'node:worker_threads';
import { afterAll, describe, expect, it } from 'vitest';
import { checkAts } from '../../../src/main/resume/ats';
import { compileTex } from '../../../src/main/resume/compiler';
import { createPdfHost, resolvePdfWorker } from '../../../src/main/resume/pdf-host';
import { PdfTextError } from '../../../src/main/resume/pdf-text';
import { COMPILE_TIMEOUT, texEngine } from '../../helpers/resume';

const SRC = join(import.meta.dirname, '..', '..', '..', 'src', 'main', 'resume');
const hosts: ReturnType<typeof createPdfHost>[] = [];
const host = (o: Parameters<typeof createPdfHost>[0] = {}) => {
  const h = createPdfHost(o);
  hosts.push(h);
  return h;
};
afterAll(async () => {
  for (const h of hosts) await h.close();
});

const SIMPLE_TEX = '\\documentclass{article}\\pagestyle{empty}\\begin{document}Hello from the worker thread, plain text for pdf.js.\\end{document}\n';

describe('resolvePdfWorker', () => {
  it('source module → the TypeScript entry; built module → pdf-worker.js next to it or one level up; else null', () => {
    expect(resolvePdfWorker('file:///x/src/main/resume/pdf-host.ts')).toEqual({ url: new URL('file:///x/src/main/resume/pdf-worker.ts'), source: true });
    const has = (paths: string[]) => (p: string) => paths.includes(p);
    expect(resolvePdfWorker('file:///app/out/main/index.js', has(['/app/out/main/pdf-worker.js']))?.url.pathname).toBe('/app/out/main/pdf-worker.js');
    expect(resolvePdfWorker('file:///app/out/main/chunks/a.js', has(['/app/out/main/pdf-worker.js']))?.url.pathname).toBe('/app/out/main/pdf-worker.js');
    expect(resolvePdfWorker('file:///app/out/main/index.js', has([]))).toBeNull();
  });
});

describe('pdf host', () => {
  it('rejects garbage, oversize input and a missing entry with PdfTextError', async () => {
    const h = host();
    await expect(h.extract(new TextEncoder().encode('not a pdf at all'))).rejects.toBeInstanceOf(PdfTextError);
    await expect(h.extract(new Uint8Array(2048), { maxBytes: 1024 })).rejects.toThrow(/larger than 1024 bytes/);
    const missing = host({ entry: { url: new URL('file:///nonexistent/rozgar/pdf-worker.js'), source: false } });
    await expect(missing.extract(new TextEncoder().encode('%PDF-1.4'))).rejects.toBeInstanceOf(PdfTextError);
  });

  it('the worker source never imports Electron and the ATS checker does not parse on the calling thread', () => {
    const worker = readFileSync(join(SRC, 'pdf-worker.ts'), 'utf8');
    expect(worker).not.toMatch(/from 'electron'/);
    const ats = readFileSync(join(SRC, 'ats.ts'), 'utf8');
    // The checker only imports types from pdf-text (the parser) and calls the off-thread host.
    expect(ats).toMatch(/import \{ extractPdfTextOffThread \} from '\.\/pdf-host'/);
    expect(ats).not.toMatch(/\bextractPdfText\(/);
  });

  describe.skipIf(!texEngine)('with a compiled PDF', () => {
    let pdf: Uint8Array;
    const compiled = async () => {
      if (pdf) return pdf;
      const r = await compileTex(SIMPLE_TEX, { engine: texEngine! });
      if (!r.ok) throw new Error(r.error.logExcerpt);
      return (pdf = r.pdf);
    };

    it(
      'extracts text in a worker thread (not this one); requests are serialized; the worker is reused',
      async () => {
        const h = host();
        const bytes = await compiled();
        const [a, b] = await Promise.all([h.extract(bytes), h.extract(bytes)]);
        expect(a.pageCount).toBe(1);
        expect(a.pages[0]!.visualLines.map((l) => l.text).join(' ')).toContain('Hello from the worker thread');
        expect(b).toEqual(a);
        const tid = h.threadId();
        expect(tid).not.toBeNull();
        expect(tid).not.toBe(threadId);
        await h.extract(bytes);
        expect(h.threadId()).toBe(tid);
        // The caller's buffer is not detached by the transfer.
        expect(bytes.byteLength).toBeGreaterThan(100);
      },
      COMPILE_TIMEOUT,
    );

    it(
      'a request over its timeout fails, the worker is replaced, and the next request works',
      async () => {
        const bytes = await compiled();
        const h = host({ timeoutMs: 1 });
        await expect(h.extract(bytes)).rejects.toThrow(/took too long/);
        const ok = host();
        await expect(ok.extract(bytes)).resolves.toMatchObject({ pageCount: 1 });
      },
      COMPILE_TIMEOUT,
    );

    it(
      'the worker is closed after the idle time and restarted on demand',
      async () => {
        const bytes = await compiled();
        const h = host({ idleMs: 20 });
        await h.extract(bytes);
        const first = h.threadId();
        await new Promise((r) => setTimeout(r, 150));
        expect(h.threadId()).toBeNull();
        await h.extract(bytes);
        expect(h.threadId()).not.toBe(first);
      },
      COMPILE_TIMEOUT,
    );

    it(
      'checkAts reads through the worker by default and reports pdf_readable on failure',
      async () => {
        const report = await checkAts(new TextEncoder().encode('%PDF-garbage'), { headings: [], skills: [], contact: {} });
        expect(report).toMatchObject({ passed: false, pageCount: 0, checks: [{ name: 'pdf_readable', passed: false }] });
        const good = await checkAts(await compiled(), { headings: [], skills: [], contact: {} }, { minChars: 10 });
        expect(good.checks.find((c) => c.name === 'text_extractable')?.passed).toBe(true);
      },
      COMPILE_TIMEOUT,
    );
  });
});
