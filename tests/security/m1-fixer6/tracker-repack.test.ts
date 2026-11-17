/**
 * M1 fix round 3 (Fixer 6) — B1-B06 / B1-RA2-01…04: normalize, then parse. The guard re-packs
 * Tracker.xlsx into a canonical in-memory workbook and only that buffer reaches ExcelJS.
 *
 * - The canonical buffer holds only whitelisted, canonical part names (whatever the input names were).
 * - Name / zip shapes two readers could disagree on are refused by the guard itself.
 * - Realistic trackers (styled header, whole-column Status dropdown `G:G`, an Excel 2010+ list
 *   validation from another sheet, hyperlinks, a comment, an extra sheet, 5,000 rows) read and append;
 *   the saved file re-reads with ExcelJS and with the guard and keeps cells, sheets, styles and the
 *   Status dropdown. Content the re-pack can't keep is reported, and the original is backed up first.
 */
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newWorkbook } from '../../../src/main/tracker/workbook';
import { checkZipBomb, repackTracker } from '../../../src/main/tracker/zip-guard';
import { NOW, row, service, trackerFolder } from '../../unit/tracker/helpers';
import { entriesOf, rawZip, type RawEntry } from '../m1-retestA2/raw-zip';
import { expectWithinBudgetAsync } from '../../helpers/perf';

let t: ReturnType<typeof trackerFolder>;
beforeEach(() => {
  t = trackerFolder('rozgar-fix6-');
});
afterEach(() => t.cleanup());

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const SHEET = 'xl/worksheets/sheet1.xml';
const CANONICAL = [
  /^\[Content_Types\]\.xml$/,
  /^_rels\/\.rels$/,
  /^xl\/workbook\.xml$/,
  /^xl\/_rels\/workbook\.xml\.rels$/,
  /^xl\/worksheets\/sheet[1-9]\d*\.xml$/,
  /^xl\/worksheets\/_rels\/sheet[1-9]\d*\.xml\.rels$/,
  /^xl\/sharedStrings\.xml$/,
  /^xl\/styles\.xml$/,
  /^xl\/theme\/theme\d+\.xml$/,
  /^docProps\/(core|app)\.xml$/,
];

async function namesIn(zip: Buffer): Promise<string[]> {
  return Object.values((await JSZip.loadAsync(zip)).files)
    .filter((f) => !f.dir)
    .map((f) => f.name);
}

async function load(data: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data as unknown as ExcelJS.Buffer);
  return wb;
}

async function editZip(zip: Buffer, edit: (z: JSZip) => Promise<void> | void): Promise<Buffer> {
  const z = await JSZip.loadAsync(zip);
  await edit(z);
  return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function editPart(z: JSZip, name: string, fn: (xml: string) => string): Promise<void> {
  z.file(name, fn(await z.file(name)!.async('string')));
}

const STATUSES = ['Applied', 'Interview', 'Offer', 'Rejected'];

const x14List = (sqref: string, source: string) =>
  '<extLst><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main">' +
  '<x14:dataValidations count="1" xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main">' +
  `<x14:dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1"><x14:formula1><xm:f>${source}</xm:f></x14:formula1>` +
  `<xm:sqref>${sqref}</xm:sqref></x14:dataValidation></x14:dataValidations></ext></extLst>`;

interface FixtureOpts {
  rows: number;
  /** Main-namespace Status dropdown, written as `sqref` verbatim (e.g. `G:G`). */
  statusValidation?: string | null;
  /** An Excel 2010+ list validation from the Lists sheet, on this sqref. */
  x14?: string | null;
  comment?: boolean;
}

/** A tracker as a user would keep it in Excel. Built with ExcelJS, then patched where Excel writes differently. */
async function realisticTracker(o: FixtureOpts): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Microsoft Excel';
  const ws = wb.addWorksheet('Applications');
  ws.columns = [
    { header: 'Rozgar ID', key: 'id', width: 12 },
    { header: 'Date Applied', key: 'd', width: 14, style: { numFmt: 'yyyy-mm-dd' } },
    { header: 'Company', key: 'c', width: 24 },
    { header: 'Position', key: 'p', width: 30 },
    { header: 'Job Link', key: 'l', width: 40 },
    { header: 'Job Description', key: 'jd', width: 60, style: { alignment: { wrapText: true, vertical: 'top' } } },
    { header: 'Status', key: 's', width: 14 },
    { header: 'Source', key: 'src', width: 14 },
  ];
  const header = ws.getRow(1);
  header.font = { bold: true, name: 'Calibri', size: 11, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4472C4' } };
  header.border = { bottom: { style: 'medium', color: { argb: 'FF2F5597' } } };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = 'A1:H1';
  for (let i = 1; i <= o.rows; i++) {
    const r = ws.addRow({
      id: `RZ-${i}`,
      d: new Date(Date.UTC(2026, 0, 1 + (i % 300))),
      c: `Company ${i}`,
      p: 'Developer',
      l: { text: 'posting', hyperlink: `https://jobs.example/${i}` },
      jd: `Line one\nLine two ${i}`,
      s: STATUSES[i % 4],
      src: 'LinkedIn',
    });
    if (i % 2 === 0) r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } };
  }
  ws.addConditionalFormatting({ ref: 'G:G', rules: [{ type: 'containsText', operator: 'containsText', text: 'Offer', priority: 1, style: { font: { color: { argb: 'FF006100' } } } }] });
  if (o.comment) ws.getCell('A1').note = 'IDs are written by Rozgar';
  const lists = wb.addWorksheet('Lists');
  STATUSES.forEach((s, i) => (lists.getCell(i + 1, 1).value = s));
  ['LinkedIn', 'Indeed', 'Referral'].forEach((s, i) => (lists.getCell(i + 1, 2).value = s));
  const dvs = (ws as unknown as { dataValidations: { add(a: string, v: object): void } }).dataValidations;
  if (o.statusValidation) dvs.add('G2:G3', { type: 'list', allowBlank: true, showErrorMessage: true, formulae: [`"${STATUSES.join(',')}"`] });
  const zip = Buffer.from(await wb.xlsx.writeBuffer());
  return editZip(zip, async (z) => {
    await editPart(z, SHEET, (x) => {
      let out = x;
      if (o.statusValidation) out = out.replace('sqref="G2:G3"', `sqref="${o.statusValidation}"`);
      if (o.x14) out = out.replace('</worksheet>', `${x14List(o.x14, 'Lists!$B$1:$B$3')}</worksheet>`);
      return out;
    });
  });
}

/** Cell values of every sheet, as plain text (for model comparisons). */
function snapshot(wb: ExcelJS.Workbook): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const ws of wb.worksheets) {
    const rows: string[] = [];
    ws.eachRow({ includeEmpty: false }, (r, n) => rows.push(`${n}:${JSON.stringify(r.values)}`));
    out[ws.name] = rows;
  }
  return out;
}

type DvModel = Record<string, { type: string; formulae: string[] } | undefined>;
const validations = (ws: ExcelJS.Worksheet) => (ws as unknown as { dataValidations: { model: DvModel } }).dataValidations.model;

// ---------------------------------------------------------------------------------------------
describe('B1-RA2-01: ExcelJS only ever sees the canonical workbook', () => {
  it('the re-packed buffer holds only whitelisted canonical names, and loads to the same model', async () => {
    const original = await realisticTracker({ rows: 40, statusValidation: 'G2:G41', comment: true });
    const r = await repackTracker(original);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const names = await namesIn(r.data);
    for (const n of names) expect(CANONICAL.some((re) => re.test(n)), n).toBe(true);
    expect(names.some((n) => /comments|vmlDrawing/.test(n))).toBe(false);
    expect(r.notes.dropped).toEqual(['comments']);
    const a = await load(original);
    const b = await load(r.data);
    expect(snapshot(b)).toEqual(snapshot(a));
    expect(b.worksheets.map((w) => w.name)).toEqual(['Applications', 'Lists']);
    expect(b.getWorksheet('Applications')!.getCell('E5').hyperlink).toBe('https://jobs.example/4');
    expect((b.getWorksheet('Applications')!.getCell('A1').fill as ExcelJS.FillPattern).fgColor?.argb).toBe('FF4472C4');
    // Re-packing the canonical buffer is a fixed point.
    const again = await repackTracker(r.data);
    expect(again.ok && (await namesIn(again.data)).sort()).toEqual(names.sort());
  });

  it('sheets are renumbered in workbook order, whatever their part names were', async () => {
    const original = await realisticTracker({ rows: 3 });
    // Rename sheet1/sheet2 to sheet07/sheet3 (rels updated): still one consistent workbook.
    const renamed = await editZip(original, async (z) => {
      const s1 = await z.file(SHEET)!.async('nodebuffer');
      const s2 = await z.file('xl/worksheets/sheet2.xml')!.async('nodebuffer');
      const r1 = await z.file('xl/worksheets/_rels/sheet1.xml.rels')!.async('nodebuffer');
      z.remove(SHEET);
      z.remove('xl/worksheets/sheet2.xml');
      z.remove('xl/worksheets/_rels/sheet1.xml.rels');
      z.file('xl/worksheets/sheet07.xml', s1);
      z.file('xl/worksheets/_rels/sheet07.xml.rels', r1);
      z.file('xl/worksheets/sheet3.xml', s2);
      await editPart(z, 'xl/_rels/workbook.xml.rels', (x) => x.replace('worksheets/sheet1.xml', 'worksheets/sheet07.xml').replace('worksheets/sheet2.xml', '/xl/worksheets/sheet3.xml'));
    });
    const r = await repackTracker(renamed);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect((await namesIn(r.data)).filter((n) => n.startsWith('xl/worksheets/')).sort()).toEqual([
      'xl/worksheets/_rels/sheet1.xml.rels',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
    ]);
    expect(snapshot(await load(r.data))).toEqual(snapshot(await load(original)));
  });

  it('a sheet part no relationship points at is scanned (caps apply) but never copied', async () => {
    const base = await entriesOf(Buffer.from(await newWorkbook(NOW).xlsx.writeBuffer()));
    const orphan = `<worksheet xmlns="${NS}"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>`;
    const r = await repackTracker(rawZip([...base, { name: 'xl/worksheets/sheet9.xml', data: orphan }]));
    expect(r.ok && (await namesIn(r.data)).includes('xl/worksheets/sheet2.xml')).toBe(false);
    const bomb = orphan.replace('</sheetData>', '</sheetData><mergeCells count="1"><mergeCell ref="A1:AX20000"/></mergeCells>');
    expect(await checkZipBomb(rawZip([...base, { name: 'xl/worksheets/sheet9.xml', data: bomb }]))).toEqual({ ok: false, reason: 'too_large' });
  });

  const tricky: [string, (es: RawEntry[]) => RawEntry[]][] = [
    ['a case-insensitive duplicate (OPC names are case-insensitive)', (es) => [...es, { name: 'XL/Workbook.xml', data: '<workbook/>' }]],
    ['an exact duplicate', (es) => [...es, { name: SHEET, data: '<worksheet/>' }]],
    ['a backslash', (es) => [...es, { name: 'xl\\worksheets\\sheet2.xml', data: '<worksheet/>' }]],
    ['a control character', (es) => [...es, { name: 'xl/media/a\u0001.png', data: 'x' }]],
    ['a leading slash', (es) => es.map((e) => (e.name === SHEET ? { ...e, name: `/${SHEET}` } : e))],
    ['a "." segment in a dropped part', (es) => [...es, { name: 'xl/media/./a.png', data: 'x' }]],
    ['local name ≠ central name on a dropped part', (es) => [...es, { name: 'xl/media/a.png', localName: 'xl/media/b.png', data: 'x' }]],
    ['a Unicode Path field in the local header only', (es) => es.map((e) => (e.name === SHEET ? { ...e, localExtra: Buffer.from([0x75, 0x70, 1, 0, 1]) } : e))],
  ];
  it.each(tricky)('refused by the guard itself: %s', async (_n, f) => {
    const base = await entriesOf(Buffer.from(await newWorkbook(NOW).xlsx.writeBuffer()));
    expect(await checkZipBomb(rawZip(f(base)))).toEqual({ ok: false, reason: 'too_large' });
  });

  it('fuzz: whatever names an archive uses, an accepted one re-packs to canonical names only', async () => {
    const base = await entriesOf(Buffer.from(await newWorkbook(NOW).xlsx.writeBuffer()));
    const shapes = ['xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml', 'xl/sharedStrings.xml', 'xl/media/x.png', 'xl/theme/theme2.xml', 'docProps/custom.xml', 'customXml/item1.xml', 'xl/comments1.xml', 'xl/tables/table1.xml', 'XL/styles.xml', 'xl/styles.xml'];
    let seed = 7;
    const rnd = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 8) % n;
    for (let i = 0; i < 200; i++) {
      const es = base.filter(() => rnd(4) !== 0);
      for (let k = rnd(4); k > 0; k--) es.push({ name: shapes[rnd(shapes.length)]!, data: '<x/>' });
      const r = await repackTracker(rawZip(es));
      if (!r.ok) continue;
      for (const n of await namesIn(r.data)) expect(CANONICAL.some((re) => re.test(n)), n).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe('B1-RA2-02: styles and rich-text caps', () => {
  it('styles.xml with 10,001 cell formats is refused; 10,000 pass', async () => {
    const styles = (n: number) => `<styleSheet xmlns="${NS}"><cellXfs count="${n}">${'<xf numFmtId="0"/>'.repeat(n)}</cellXfs></styleSheet>`;
    const base = await entriesOf(Buffer.from(await newWorkbook(NOW).xlsx.writeBuffer()));
    const at = (n: number) => rawZip(base.map((e) => (e.name === 'xl/styles.xml' ? { ...e, data: styles(n) } : e)));
    expect(await checkZipBomb(at(10_000))).toEqual({ ok: true });
    expect(await checkZipBomb(at(10_001))).toEqual({ ok: false, reason: 'too_large' });
  });

  it('a shared string over 32,767 characters or 256 runs is refused; entities count as one character', async () => {
    const base = await entriesOf(Buffer.from(await newWorkbook(NOW).xlsx.writeBuffer()));
    // Padded so the header cells' indexes still name a string (an index with no string is corrupt, M2-0a).
    const pad = '<si><t>x</t></si>'.repeat(64);
    const sst = (si: string) => rawZip([...base.filter((e) => e.name !== 'xl/sharedStrings.xml'), { name: 'xl/sharedStrings.xml', data: `<sst xmlns="${NS}"><si>${si}</si>${pad}</sst>` }]);
    expect(await checkZipBomb(sst(`<t>${'&amp;'.repeat(32_767)}</t>`))).toEqual({ ok: true });
    expect(await checkZipBomb(sst(`<t>${'é'.repeat(32_767)}</t>`))).toEqual({ ok: true });
    expect(await checkZipBomb(sst(`<t>${'a'.repeat(32_768)}</t>`))).toEqual({ ok: false, reason: 'too_large' });
    expect(await checkZipBomb(sst('<r><t>a</t></r>'.repeat(256)))).toEqual({ ok: true });
    expect(await checkZipBomb(sst('<r><t>a</t></r>'.repeat(257)))).toEqual({ ok: false, reason: 'too_large' });
  });

  it('references charge the string they point at: 5,000 cells × a 250-run string is refused, ×1 run passes', async () => {
    const amplifier = (runs: number) => {
      let body = '';
      for (let r = 1; r <= 5_000; r++) body += `<row r="${r}"><c r="A${r}" t="s"><v>0</v></c></row>`;
      return rawZip([
        { name: 'xl/sharedStrings.xml', data: `<sst xmlns="${NS}"><si>${'<r><t>a</t></r>'.repeat(runs)}</si></sst>` },
        { name: SHEET, data: `<worksheet xmlns="${NS}"><sheetData>${body}</sheetData></worksheet>` },
      ]);
    };
    expect(await checkZipBomb(amplifier(1))).toEqual({ ok: true });
    expect(await checkZipBomb(amplifier(250))).toEqual({ ok: false, reason: 'too_large' });
  });
});

// ---------------------------------------------------------------------------------------------
describe('B1-RA2-03 / B1-RA2-04: normal Excel dropdowns', () => {
  it.each(['G:G', 'G2:G1048576', '$G$2:$G$1048576', 'G2:G1048576 H2:H1048576'])('a whole-column validation %s is clipped to the used rows + 1,000', async (sqref) => {
    const original = await realisticTracker({ rows: 30, statusValidation: sqref });
    const r = await repackTracker(original);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.notes.clippedRanges).toBe(1);
    const xml = await (await JSZip.loadAsync(r.data)).file(SHEET)!.async('string');
    expect(xml).toMatch(/sqref="G(1|2):G1031( H2:H1031)?"/);
  });

  it('a validation wider than the cell budget even after clipping is still refused', async () => {
    expect(await checkZipBomb(await realisticTracker({ rows: 30, statusValidation: 'A:XFD' }))).toEqual({ ok: false, reason: 'too_large' });
  });

  it('defined names: a whole-column one is clipped, an oversized multi-range one is dropped (and reported)', async () => {
    const withNames = async (dn: string) =>
      editZip(await realisticTracker({ rows: 10 }), (z) => editPart(z, 'xl/workbook.xml', (x) => x.replace(/<definedNames>|<\/sheets>/, (m) => (m === '</sheets>' ? `</sheets><definedNames>${dn}</definedNames>` : `<definedNames>${dn}`))));
    const clipped = await repackTracker(await withNames('<definedName name="statuses">Applications!$G$1:$G$1048576</definedName>'));
    expect(clipped.ok).toBe(true);
    if (!clipped.ok) return;
    const wb = await (await JSZip.loadAsync(clipped.data)).file('xl/workbook.xml')!.async('string');
    expect(wb).toContain('Applications!$G$1:$G$1011');
    const dropped = await repackTracker(await withNames('<definedName name="big">Applications!$A$1:$G$1048576,Lists!$A$1:$B$2</definedName><definedName name="ok">Lists!$A$1:$A$4</definedName>'));
    expect(dropped.ok && dropped.notes.droppedDefinedNames).toBe(1);
    if (!dropped.ok) return;
    const wb2 = await (await JSZip.loadAsync(dropped.data)).file('xl/workbook.xml')!.async('string');
    expect(wb2).not.toContain('name="big"');
    expect(wb2).toContain('name="ok"');
    expect((await load(dropped.data)).definedNames.getRanges('ok').ranges).toEqual(['Lists!$A$1:$A$4']);
  });
});

// ---------------------------------------------------------------------------------------------
describe('realistic trackers through the service (read, append, save round trip)', () => {
  it('5,000 rows, styled header, G:G Status dropdown, x14 list from another sheet, hyperlinks, a comment', async () => {
    const original = await realisticTracker({ rows: 5_000, statusValidation: 'G:G', x14: 'H2:H5001', comment: true });
    writeFileSync(t.file, original);
    const { svc } = service(t.dir);
    const t0 = Date.now();
    const read = await svc.readStatuses();
    expect(read.ok && read.value.statuses.size).toBe(5_000);
    expect(read.ok && read.value.statuses.get('RZ-6')).toBe('Offer');
    // Reading never warns about losses: nothing is written.
    expect(read.ok && read.warnings).toEqual([]);

    const append = await svc.appendApplied(row({ rozgarId: 'RZ-9001' }));
    expect(append).toMatchObject({ ok: true, value: { appended: true, row: 5_002 } });
    // The save can't keep the comment and the x14 dropdown: reported, and the original was backed up first.
    const warning = append.ok ? append.warnings.find((w) => w.code === 'content_dropped') : undefined;
    expect(warning?.message).toMatch(/comments and dropdown lists that use another sheet/);
    const backups = readdirSync(t.dir).filter((f) => f.startsWith('Tracker.backup'));
    expect(backups).toHaveLength(1);
    expect(warning?.message).toContain(backups[0]);
    expect(readFileSync(join(t.dir, backups[0]!)).equals(original)).toBe(true);

    // The saved file: a valid workbook for ExcelJS and for the guard, with the user's content.
    const saved = readFileSync(t.file);
    expect(await checkZipBomb(saved)).toEqual({ ok: true });
    const wb = await load(saved);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Applications', 'Lists']);
    const ws = wb.getWorksheet('Applications')!;
    expect((ws.getCell('A1').fill as ExcelJS.FillPattern).fgColor?.argb).toBe('FF4472C4');
    expect(ws.getCell('A1').font?.bold).toBe(true);
    expect(ws.getColumn(6).width).toBe(60);
    expect(ws.views[0]?.state).toBe('frozen');
    expect(ws.getCell('E101').hyperlink).toBe('https://jobs.example/100');
    expect(ws.getCell('G5001').value).toBe(STATUSES[5000 % 4]);
    expect(ws.getCell('A5002').value).toBe('RZ-9001');
    expect(wb.getWorksheet('Lists')!.getCell('B3').value).toBe('Referral');
    // The Status dropdown covers the new row (Rozgar's own list validation on G).
    const dv = validations(ws);
    expect(dv['G5002']?.type).toBe('list');
    expect(dv['G5002']?.formulae[0]).toContain('Applied');
    // The Excel app opens it: the content types name every part.
    const types = await (await JSZip.loadAsync(saved)).file('[Content_Types].xml')!.async('string');
    for (const n of await namesIn(saved)) if (n.endsWith('.xml') && n !== '[Content_Types].xml') expect(types).toContain(`/${n}`);

    // Steady state: the next append loses nothing, so no warning and no new backup.
    const next = await svc.appendApplied(row({ rozgarId: 'RZ-9002' }));
    expect(next.ok && next.warnings.map((w) => w.code)).toEqual([]);
    expect(readdirSync(t.dir).filter((f) => f.startsWith('Tracker.backup'))).toHaveLength(1);
    const again = await svc.readStatuses();
    expect(again.ok && again.value.statuses.get('RZ-9002')).toBe('Applied');
    expect(again.ok && again.value.statuses.size).toBe(5_002);
    expect(Date.now() - t0).toBeLessThan(30_000);
  }, 90_000);

  it('the Status dropdown itself as an x14 list from another sheet: read works, the save re-adds Rozgar’s own', async () => {
    writeFileSync(t.file, await realisticTracker({ rows: 20, x14: 'G2:G200' }));
    const { svc } = service(t.dir);
    expect(await svc.readStatuses()).toMatchObject({ ok: true });
    const append = await svc.appendApplied(row({ rozgarId: 'RZ-77' }));
    expect(append.ok && append.warnings.map((w) => w.code)).toContain('content_dropped');
    const ws = (await load(readFileSync(t.file))).getWorksheet('Applications')!;
    expect(validations(ws)['G22']?.type).toBe('list');
  });

  it('a plain tracker Rozgar wrote round-trips with no warnings and no backups', async () => {
    const { svc } = service(t.dir);
    for (let i = 1; i <= 5; i++) {
      const r = await svc.appendApplied(row({ rozgarId: `RZ-${i}` }));
      expect(r.ok && r.warnings).toEqual([]);
    }
    expect(readdirSync(t.dir)).toEqual(['Tracker.xlsx']);
  });

  it('the guard re-packs a 5,000-row tracker in well under a second', async () => {
    const data = await realisticTracker({ rows: 5_000, statusValidation: 'G:G' });
    await repackTracker(data); // warm-up
    const r = await expectWithinBudgetAsync(() => repackTracker(data), 1_000, 'repack 5,000 rows');
    expect(r.ok).toBe(true);
  }, 60_000);
});
