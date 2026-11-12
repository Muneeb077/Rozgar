/**
 * M1 fix round 2 — B1-B06 guard details beyond the retest-A bypasses: scanner evasion (comments,
 * quotes, `>` in attributes, entities, DOCTYPE), Unicode-path extra fields, hidden directory records,
 * and that real trackers (Excel-like whole-column `<col>` ranges, the service's own files) still pass.
 */
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { resolveTrackerWorker } from '../../../src/main/tracker/excel-host';
import { newWorkbook } from '../../../src/main/tracker/workbook';
import { checkZipBomb, DEFAULT_ZIP_LIMITS } from '../../../src/main/tracker/zip-guard';
import { NOW } from '../../unit/tracker/helpers';

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const sheet = (body: string) => `<?xml version="1.0"?><worksheet xmlns="${NS}">${body}</worksheet>`;

async function zipOf(files: Record<string, string>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [n, c] of Object.entries(files)) zip.file(n, c);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

const farRight = '<row r="1"><c r="XFD1"><v>1</v></c></row>';

describe('B1-B06: the scanner cannot be blinded', () => {
  it.each([
    ['a quote inside a comment', `<!-- don't --><sheetData>${farRight}</sheetData><!-- ' -->`],
    ['`>` inside an attribute value', `<sheetData><row r="1"><c x=">" r="XFD1"><v>1</v></c></row></sheetData>`],
    ['an entity in the reference', `<sheetData><row r="1"><c r="&#88;FD1"><v>1</v></c></row></sheetData>`],
    ['a lowercase reference', `<sheetData><row r="1"><c r="xfd1"><v>1</v></c></row></sheetData>`],
    ['a DOCTYPE', `<!DOCTYPE x [<!ENTITY a "b">]><sheetData/>`],
    ['a row number past the cap', `<sheetData><row r="1048576"><c r="A1048576"/></row></sheetData>`],
    ['many cells without references in one row', `<sheetData><row r="1">${'<c/>'.repeat(60)}</row></sheetData>`],
    ['a <col> range past Excel', `<cols><col min="1" max="2000000000"/></cols><sheetData/>`],
    ['too many merges', `<sheetData/><mergeCells>${Array.from({ length: 1001 }, (_, i) => `<mergeCell ref="A${i + 1}:B${i + 1}"/>`).join('')}</mergeCells>`],
    // (B1-RA2-03: a whole-column validation is now accepted and clipped; a whole-sheet one still isn't.)
    ['a whole-sheet validation', `<sheetData/><dataValidations count="1"><dataValidation type="list" sqref="A1:XFD1048576"><formula1>"a"</formula1></dataValidation></dataValidations>`],
  ])('%s → too_large', async (_n, body) => {
    expect(await checkZipBomb(await zipOf({ 'xl/worksheets/sheet1.xml': sheet(body) }))).toEqual({ ok: false, reason: 'too_large' });
  });

  it('defined names that materialize too many cells are refused; small ones pass', async () => {
    const wb = (dn: string) => `<?xml version="1.0"?><workbook xmlns="${NS}"><sheets/><definedNames><definedName name="n">${dn}</definedName></definedNames></workbook>`;
    expect(await checkZipBomb(await zipOf({ 'xl/workbook.xml': wb('Tracker!$A$1:$XFD$1048576') }))).toEqual({ ok: false, reason: 'too_large' });
    expect(await checkZipBomb(await zipOf({ 'xl/workbook.xml': wb('&apos;My, sheet&apos;!$A$1:$A$99999999') }))).toEqual({ ok: false, reason: 'too_large' });
    expect(await checkZipBomb(await zipOf({ 'xl/workbook.xml': wb('Tracker!$A$1:$G$1') }))).toEqual({ ok: true });
  });

  it('an Info-ZIP Unicode Path extra field (JSZip would rename the entry) is refused', async () => {
    const zip = await zipOf({ 'docs/readme.txt': 'x' });
    // Rewrite the central record with a 0x7075 extra field.
    const cen = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    const nameLen = zip.readUInt16LE(cen + 28);
    const extra = Buffer.alloc(9);
    extra.writeUInt16LE(0x7075, 0);
    extra.writeUInt16LE(5, 2);
    const head = Buffer.from(zip.subarray(0, cen + 46 + nameLen));
    head.writeUInt16LE(extra.length, cen + 30);
    const rest = zip.subarray(cen + 46 + nameLen);
    const out = Buffer.concat([head, extra, rest]);
    const eocd = out.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    out.writeUInt32LE(out.readUInt32LE(eocd + 12) + extra.length, eocd + 12);
    expect(await checkZipBomb(out)).toEqual({ ok: false, reason: 'too_large' });
  });

  it('an EOCD that under-counts a harmless entry is corrupt (counts must match the records)', async () => {
    const zip = await zipOf({ 'a.txt': 'a', 'b.txt': 'b' });
    const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    zip.writeUInt16LE(1, eocd + 8);
    zip.writeUInt16LE(1, eocd + 10);
    expect(await checkZipBomb(zip)).toEqual({ ok: false, reason: 'corrupt' });
  });
});

describe('B1-B06: real trackers still pass', () => {
  it('a tracker with Excel-style whole-row <col> ranges, merges and a header-only autofilter name', async () => {
    const zip = await JSZip.loadAsync(Buffer.from(await newWorkbook(NOW).xlsx.writeBuffer()));
    const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    zip.file(
      'xl/worksheets/sheet1.xml',
      xml.replace(/<cols>/, '<cols><col min="9" max="16384" width="9"/>').replace('</sheetData>', '</sheetData><mergeCells count="1"><mergeCell ref="H1:J1"/></mergeCells>'),
    );
    expect(await checkZipBomb(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))).toEqual({ ok: true });
  });

  it('default caps: column AX (50) is fine, AY (51) is not', async () => {
    const at = (ref: string) => zipOf({ 'xl/worksheets/sheet1.xml': sheet(`<sheetData><row r="1"><c r="${ref}"/></row></sheetData>`) });
    expect(DEFAULT_ZIP_LIMITS.maxColumns).toBe(50);
    expect(await checkZipBomb(await at('AX1'))).toEqual({ ok: true });
    expect(await checkZipBomb(await at('AY1'))).toEqual({ ok: false, reason: 'too_large' });
  });
});

describe('B1-B06: worker entry resolution', () => {
  const has = (paths: string[]) => (p: string) => paths.includes(p);
  it('bundled: next to the module, or one level up from a chunk; null when missing', () => {
    const root = '/app/out/main';
    expect(resolveTrackerWorker(`file://${root}/index.js`, has([`${root}/tracker-worker.js`]))?.url.pathname).toBe(`${root}/tracker-worker.js`);
    expect(resolveTrackerWorker(`file://${root}/chunks/x.js`, has([`${root}/tracker-worker.js`]))?.url.pathname).toBe(`${root}/tracker-worker.js`);
    expect(resolveTrackerWorker(`file://${root}/index.js`, has([]))).toBeNull();
  });
  it('from source: the TypeScript entry', () => {
    const e = resolveTrackerWorker('file:///repo/src/main/tracker/excel-host.ts', () => false);
    expect(e).toMatchObject({ source: true });
    expect(e!.url.pathname).toBe('/repo/src/main/tracker/worker.ts');
  });
});
