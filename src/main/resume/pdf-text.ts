/**
 * PDF text extraction with pdf.js (SECURITY §4.8): size and page caps, XFA off, no font faces, no
 * system fonts, no network fetches. (pdf.js 6 removed `isEvalSupported`: it no longer compiles fonts
 * with `eval`.)
 */
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';

export interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontName: string;
}

export interface PdfLine {
  page: number;
  y: number;
  x: number;
  text: string;
  height: number;
}

export interface PdfPageText {
  /** Lines in content-stream order (what a naive text reader sees). */
  streamLines: PdfLine[];
  /** Lines in visual order: top to bottom, left to right. */
  visualLines: PdfLine[];
  /** Real font names used on the page (e.g. `ABCDEF+CMR10`). */
  fonts: string[];
  imageCount: number;
}

export interface PdfText {
  pageCount: number;
  pages: PdfPageText[];
}

export class PdfTextError extends Error {
  override readonly name = 'PdfTextError';
}

export interface ExtractOptions {
  maxBytes?: number;
  /** Pages whose text is read (the count is always reported). */
  maxPages?: number;
}

const IMAGE_OPS = new Set<number>([
  OPS.paintImageXObject,
  OPS.paintInlineImageXObject,
  OPS.paintImageMaskXObject,
  OPS.paintImageXObjectRepeat,
  OPS.paintImageMaskXObjectRepeat,
  OPS.paintSolidColorImageMask,
  OPS.paintInlineImageXObjectGroup,
  OPS.paintImageMaskXObjectGroup,
]);

function toLines(items: PdfTextItem[], page: number): PdfLine[] {
  const lines: PdfLine[] = [];
  let cur: { items: PdfTextItem[]; y: number; height: number } | null = null;
  const flush = (): void => {
    if (!cur) return;
    let text = '';
    let lastEnd: number | null = null;
    for (const it of cur.items) {
      if (lastEnd !== null && it.x - lastEnd > Math.max(1, it.height * 0.15) && !/\s$/.test(text) && !/^\s/.test(it.str)) text += ' ';
      text += it.str;
      lastEnd = it.x + it.width;
    }
    const t = text.replace(/\s+/g, ' ').trim();
    if (t !== '') lines.push({ page, y: cur.y, x: cur.items[0]!.x, text: t, height: cur.height });
    cur = null;
  };
  for (const it of items) {
    if (it.str === '' && it.width === 0) continue;
    const tolerance = Math.max(2, (cur?.height ?? it.height) * 0.5);
    if (cur && Math.abs(it.y - cur.y) <= tolerance) {
      cur.items.push(it);
      cur.height = Math.max(cur.height, it.height);
    } else {
      flush();
      cur = { items: [it], y: it.y, height: it.height };
    }
  }
  flush();
  return lines;
}

export async function extractPdfText(pdf: Uint8Array, options: ExtractOptions = {}): Promise<PdfText> {
  const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
  const maxPages = options.maxPages ?? 3;
  if (pdf.byteLength > maxBytes) throw new PdfTextError(`the PDF is larger than ${maxBytes} bytes`);
  const task = getDocument({
    data: new Uint8Array(pdf),
    enableXfa: false,
    disableFontFace: true,
    fontExtraProperties: true,
    useSystemFonts: false,
    disableAutoFetch: true,
    disableStream: true,
    stopAtErrors: false,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    const pages: PdfPageText[] = [];
    for (let n = 1; n <= Math.min(doc.numPages, maxPages); n++) {
      const page = await doc.getPage(n);
      const ops = await page.getOperatorList();
      const imageCount = ops.fnArray.filter((f) => IMAGE_OPS.has(f)).length;
      const content = await page.getTextContent();
      const items: PdfTextItem[] = [];
      const fontIds = new Set<string>();
      for (const raw of content.items) {
        if (!('str' in raw)) continue;
        const t = raw.transform as number[];
        items.push({ str: raw.str, x: t[4] ?? 0, y: t[5] ?? 0, width: raw.width, height: raw.height || Math.abs(t[3] ?? 0), fontName: raw.fontName });
        fontIds.add(raw.fontName);
      }
      const fonts: string[] = [];
      for (const id of fontIds) {
        try {
          const f = page.commonObjs.get(id) as { name?: string } | undefined;
          if (f?.name) fonts.push(f.name);
        } catch {
          // Font not loaded; ignore.
        }
      }
      const streamLines = toLines(items, n);
      const visual = [...items].sort((a, b) => (Math.abs(b.y - a.y) > 2 ? b.y - a.y : a.x - b.x));
      pages.push({ streamLines, visualLines: toLines(visual, n), fonts, imageCount });
      page.cleanup();
    }
    return { pageCount: doc.numPages, pages };
  } catch (err) {
    if (err instanceof PdfTextError) throw err;
    throw new PdfTextError(`the PDF could not be read: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await task.destroy();
  }
}
