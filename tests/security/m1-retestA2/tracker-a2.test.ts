/**
 * M1 retest A2 — Fixer 3 round 2, tracker (B1-B06 guard + worker, B1-RA06).
 * Open bugs are `it.fails` with their id (docs/loop/M1/bugs-retestA2.md); flip them to `it` when fixed.
 *
 * Property used throughout: if JSZip (inside ExcelJS) would hand a part to ExcelJS's worksheet /
 * sharedStrings / workbook parser, the guard must have scanned that part under that role.
 */
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { spawnSync } from 'node:child_process';
import { linkSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createExcelHost, ExcelWorkerError } from '../../../src/main/tracker/excel-host';
import { newWorkbook } from '../../../src/main/tracker/workbook';
import { checkZipBomb } from '../../../src/main/tracker/zip-guard';
import { NOW, row, service, trackerFolder } from '../../unit/tracker/helpers';
import { entriesOf, rawZip, type RawEntry } from './raw-zip';

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const MB = 1024 * 1024;
const SMALL_WORKER = { memoryMb: 192, timeoutMs: 8_000, idleMs: 1_000 };

let t: ReturnType<typeof trackerFolder>;
beforeEach(() => {
  t = trackerFolder('rozgar-a2-');
});
afterEach(() => t.cleanup());

let baseEntries: RawEntry[] | null = null;
async function base(): Promise<RawEntry[]> {
  baseEntries ??= await entriesOf(Buffer.from(await newWorkbook(NOW).xlsx.writeBuffer()));
  return baseEntries.map((e) => ({ ...e }));
}
const SHEET = 'xl/worksheets/sheet1.xml';
const SST = 'xl/sharedStrings.xml';
const WORKBOOK = 'xl/workbook.xml';
const text = (e: RawEntry) => (Buffer.isBuffer(e.data) ? e.data.toString('utf8') : e.data);

/** 1 M merged cells (guard cap: 500 k cells) in a 1 KB part. */
const MERGE_BOMB = '<mergeCells count="1"><mergeCell ref="A1:AX20000"/></mergeCells>';
async function mergeBombSheet(): Promise<string> {
  const sheet = (await base()).find((e) => e.name === SHEET)!;
  return text(sheet).replace('</sheetData>', `</sheetData>${MERGE_BOMB}`);
}

/** The parts ExcelJS would parse as worksheet / sharedStrings / workbook, by the name JSZip gives them. */
async function excelJsRoles(zip: Buffer): Promise<Map<string, string>> {
  const z = await JSZip.loadAsync(zip);
  const roles = new Map<string, string>();
  for (const f of Object.values(z.files)) {
    if (f.dir) continue;
    const name = f.name.startsWith('/') ? f.name.slice(1) : f.name;
    const role = name === SST ? 'sst' : name === WORKBOOK ? 'workbook' : /xl\/worksheets\/sheet(\d+)[.]xml/.test(name) ? 'sheet' : null;
    if (role) roles.set(name, `${role}:${await f.async('string')}`);
  }
  return roles;
}

// ---------------------------------------------------------------------------------------------
describe('B1-RA2-01: the guard reads entry names differently from JSZip', () => {
  const variants: [string, (es: RawEntry[], bomb: string) => RawEntry[]][] = [
    ['local-header name differs from the central-directory name', (es, bomb) => es.map((e) => (e.name === SHEET ? { ...e, name: 'docProps/custom.xml', localName: SHEET, data: bomb } : e))],
    ['"xl/./worksheets/sheet1.xml" (JSZip resolves ".")', (es, bomb) => es.map((e) => (e.name === SHEET ? { ...e, name: 'xl/./worksheets/sheet1.xml', data: bomb } : e))],
    ['"xl//worksheets/sheet1.xml" (JSZip drops empty segments)', (es, bomb) => es.map((e) => (e.name === SHEET ? { ...e, name: 'xl//worksheets/sheet1.xml', data: bomb } : e))],
    ['"xl/a/../worksheets/sheet1.xml" (JSZip resolves "..")', (es, bomb) => es.map((e) => (e.name === SHEET ? { ...e, name: 'xl/a/../worksheets/sheet1.xml', data: bomb } : e))],
    ['"xl/worksheets/./sheet1.xml"', (es, bomb) => es.map((e) => (e.name === SHEET ? { ...e, name: 'xl/worksheets/./sheet1.xml', data: bomb } : e))],
  ];

  it.each(variants)('B1-RA2-01: merge bomb (1 M merged cells) in a worksheet named via %s is refused', async (_n, f) => {
    const zip = rawZip(f(await base(), await mergeBombSheet()));
    // JSZip hands it to ExcelJS as the real sheet1.
    expect((await excelJsRoles(zip)).get(SHEET)).toContain('A1:AX20000');
    expect((await checkZipBomb(zip)).ok).toBe(false);
  });

  it('B1-RA2-01: 600 k shared strings in "xl/./sharedStrings.xml" are refused (cap 500 k)', async () => {
    const sst = `<sst xmlns="${NS}">${Array.from({ length: 600_000 }, (_, i) => `<si><t>${i.toString(36)}</t></si>`).join('')}</sst>`;
    const zip = rawZip((await base()).map((e) => (e.name === SST ? { ...e, name: 'xl/./sharedStrings.xml', data: sst } : e)));
    expect((await excelJsRoles(zip)).get(SST)).toMatch(/^sst:/);
    expect((await checkZipBomb(zip)).ok).toBe(false);
  });

  it('B1-RA2-01: a whole-sheet defined name in "./xl/workbook.xml" is refused', async () => {
    const zip = rawZip(
      (await base()).map((e) =>
        e.name === WORKBOOK
          ? { ...e, name: './xl/workbook.xml', data: text(e).replace('</sheets>', '</sheets><definedNames><definedName name="all">Tracker!$A$1:$XFD$1048576</definedName></definedNames>') }
          : e,
      ),
    );
    expect((await excelJsRoles(zip)).get(WORKBOOK)).toContain('$XFD$1048576');
    expect((await checkZipBomb(zip)).ok).toBe(false);
  });

  it('control: the same bomb under its canonical name is refused (the scanner itself works)', async () => {
    expect(await checkZipBomb(rawZip(await base()))).toEqual({ ok: true });
    const merged = await mergeBombSheet();
    expect((await checkZipBomb(rawZip((await base()).map((e) => (e.name === SHEET ? { ...e, data: merged } : e))))).ok).toBe(false);
  });

  // Shapes where guard and JSZip agree (or ExcelJS would not parse the part): no new bypass.
  const agree: [string, (es: RawEntry[], bomb: string) => RawEntry[]][] = [
    ['a later duplicate entry name', (es, bomb) => [...es, { name: SHEET, data: bomb }]],
    ['upper-case "XL/worksheets/sheet1.xml" (ExcelJS regexes are case-sensitive)', (es, bomb) => [...es, { name: 'XL/worksheets/sheet1.xml', data: bomb }]],
    ['backslashes "xl\\worksheets\\sheet1.xml"', (es, bomb) => [...es, { name: 'xl\\worksheets\\sheet1.xml', data: bomb }]],
    ['"./xl/worksheets/sheet1.xml" (unanchored ExcelJS regex → disguised name, refused)', (es, bomb) => [...es, { name: './xl/worksheets/sheet1.xml', data: bomb }]],
    ['"//xl/worksheets/sheet1.xml"', (es, bomb) => [...es, { name: '//xl/worksheets/sheet1.xml', data: bomb }]],
    ['data descriptors on every entry', (es, bomb) => es.map((e) => ({ ...e, dataDescriptor: true, ...(e.name === SHEET ? { data: bomb } : {}) }))],
    ['stored (method 0) bomb sheet', (es, bomb) => es.map((e) => (e.name === SHEET ? { ...e, method: 0 as const, data: bomb } : e))],
    [
      'odd extra fields (zero-length, unknown ids, local ≠ central)',
      (es, bomb) =>
        es.map((e) =>
          e.name === SHEET
            ? { ...e, data: bomb, centralExtra: Buffer.from([0xfe, 0xca, 0, 0, 0x01, 0x99, 2, 0, 1, 2]), localExtra: Buffer.from([0x55, 0x54, 5, 0, 1, 0, 0, 0, 0]) }
            : e,
        ),
    ],
    ['UTF-8 flag set', (es, bomb) => es.map((e) => (e.name === SHEET ? { ...e, flags: 0x800, data: bomb } : e))],
  ];
  it.each(agree)('agrees: %s', async (_n, f) => {
    const zip = rawZip(f(await base(), await mergeBombSheet()));
    const parsed = [...(await excelJsRoles(zip)).values()].some((v) => v.includes('A1:AX20000'));
    const guard = await checkZipBomb(zip);
    if (parsed) expect(guard.ok).toBe(false);
  });

  it('layer 2 still contains the bypass: service → typed failure, main alive, next tracker works', async () => {
    const full = (await mergeBombSheet()).replace('A1:AX20000', 'A1:XFD1048576');
    writeFileSync(t.file, rawZip((await base()).map((e) => (e.name === SHEET ? { ...e, name: 'docProps/custom.xml', localName: SHEET, data: full } : e))));
    const { svc } = service(t.dir, { excelWorker: SMALL_WORKER });
    const r = await svc.readStatuses();
    expect(r).toMatchObject({ ok: false, reason: 'too_large' });
    writeFileSync(t.file, Buffer.from(await newWorkbook(NOW).xlsx.writeBuffer()));
    expect(await svc.appendApplied(row({ rozgarId: 'RZ-4242' }))).toMatchObject({ ok: true });
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------
let seed = 11;
const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 8);
/** ~`bytes` of `unit`, each `#` replaced by a short pseudo-random token (keeps DEFLATE under 100:1). */
function noisy(unit: string, bytes: number): string {
  const out: string[] = [];
  let n = 0;
  while (n < bytes) {
    const u = unit.replace(/#/g, () => (rnd() % 46656).toString(36));
    out.push(u);
    n += u.length;
  }
  return out.join('');
}

describe('B1-RA2-02: parts the guard never counts still reach ExcelJS at worker-limit cost', () => {
  let styles: Buffer | null = null;
  async function stylesBomb(): Promise<Buffer> {
    styles ??= rawZip(
      (await base()).map((e) => (e.name === 'xl/styles.xml' ? { ...e, data: `<styleSheet xmlns="${NS}"><cellXfs>${noisy('<xf numFmtId="#"/>', 90 * MB)}</cellXfs></styleSheet>` } : e)),
    );
    return styles;
  }
  /** One rich-text shared string of 20 k runs, referenced by the Status cell of 5,000 rows. */
  async function richTextAmplifier(): Promise<Buffer> {
    let body = '<row r="1"><c r="A1" t="inlineStr"><is><t>Rozgar ID</t></is></c><c r="B1" t="inlineStr"><is><t>Status</t></is></c></row>';
    for (let r = 2; r <= 5_001; r++) body += `<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>RZ-${r}</t></is></c><c r="B${r}" t="s"><v>0</v></c></row>`;
    return rawZip(
      (await base()).map((e) =>
        e.name === SST
          ? { ...e, data: `<sst xmlns="${NS}" count="1" uniqueCount="1"><si>${'<r><t>a</t></r>'.repeat(20_000)}</si></sst>` }
          : e.name === SHEET
            ? { ...e, data: `<worksheet xmlns="${NS}"><sheetData>${body}</sheetData></worksheet>` }
            : e,
      ),
    );
  }

  it('B1-RA2-02: a ~14 MB file with 90 MB of <xf> styles (ExcelJS: ~800 MB RSS) is refused by the guard', async () => {
    const zip = await stylesBomb();
    expect(zip.length).toBeLessThan(50 * MB);
    expect((await checkZipBomb(zip)).ok).toBe(false);
  }, 120_000);

  it('B1-RA2-02: a 30 KB file whose 5,000 Status cells all reference one 20 k-run rich-text string is refused', async () => {
    const zip = await richTextAmplifier();
    expect(zip.length).toBeLessThan(64 * 1024);
    expect((await checkZipBomb(zip)).ok).toBe(false);
  }, 60_000);

  it.each([
    ['styles bomb, read', 'read'],
    ['rich-text amplifier, append (ExcelJS re-serializes every reference: ~12 s for 2,000 rows)', 'append'],
  ] as const)('layer 2 contains the %s: too_large, no backup, the next tracker works', async (label, op) => {
    {
      const build = label.startsWith('styles') ? stylesBomb : richTextAmplifier;
      writeFileSync(t.file, await build());
      const { svc } = service(t.dir, { excelWorker: { memoryMb: 256, timeoutMs: 4_000, idleMs: 1_000 } });
      const r = op === 'read' ? await svc.readStatuses() : await svc.appendApplied(row());
      expect(r).toMatchObject({ ok: false, reason: 'too_large' });
      expect(readdirSync(t.dir).filter((f) => f.startsWith('Tracker.backup'))).toEqual([]);
      writeFileSync(t.file, Buffer.from(await newWorkbook(NOW).xlsx.writeBuffer()));
      expect(await svc.appendApplied(row())).toMatchObject({ ok: true });
    }
  }, 180_000);

  it('other unscanned parts within the 100 MB inflate cap stay far below the worker budget', async () => {
    // Measured with in-process ExcelJS (peak RSS): comments ×95 ≈ 300 MB, drawings ≈ 100 MB, vml ≈ 100 MB,
    // drawing rels ≈ 220 MB, tables ≈ 110 MB, <col> ≈ 200 MB. Here: the guard accepts them (by design:
    // only the inflate cap applies) and the default-limit worker finishes them without being killed.
    const xml = `<comments xmlns="${NS}"><authors><author>a</author></authors><commentList><comment ref="A1" authorId="0"><text>${'<r><t>a</t></r>'.repeat(60_000)}</text></comment></commentList></comments>`;
    const zip = rawZip([...(await base()), ...Array.from({ length: 60 }, (_, i) => ({ name: `xl/comments${i + 1}.xml`, data: xml }))]);
    expect(await checkZipBomb(zip)).toEqual({ ok: true });
    writeFileSync(t.file, zip);
    const { svc } = service(t.dir);
    expect(await svc.readStatuses()).toMatchObject({ ok: true });
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------
/** A tracker as a user would style it in Excel: header fill/font, widths, date format, frozen header, filter. */
async function excelStyled(validation: string | null, rows = 30): Promise<Buffer> {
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
  ];
  const header = ws.getRow(1);
  header.font = { bold: true, name: 'Calibri', size: 11, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4472C4' } };
  header.border = { bottom: { style: 'medium', color: { argb: 'FF2F5597' } } };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = 'A1:G1';
  const statuses = ['Applied', 'Interview', 'Offer', 'Rejected'];
  for (let i = 1; i <= rows; i++) {
    const r = ws.addRow({ id: `RZ-${i}`, d: new Date(Date.UTC(2026, 0, 1 + (i % 300))), c: `Company ${i}`, p: 'Developer', l: { text: 'posting', hyperlink: `https://jobs.example/${i}` }, jd: `Line one\nLine two ${i}`, s: statuses[i % 4] });
    if (i % 2 === 0) r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } };
  }
  ws.addConditionalFormatting({ ref: 'G:G', rules: [{ type: 'containsText', operator: 'containsText', text: 'Offer', priority: 1, style: { font: { color: { argb: 'FF006100' } } } }] });
  if (validation) {
    (ws as unknown as { dataValidations: { add(a: string, v: object): void } }).dataValidations.add(validation, {
      type: 'list',
      allowBlank: true,
      showErrorMessage: true,
      formulae: [`"${statuses.join(',')}"`],
    });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function withSheetXml(zip: Buffer, edit: (xml: string) => string): Promise<Buffer> {
  const z = await JSZip.loadAsync(zip);
  z.file(SHEET, edit(await z.file(SHEET)!.async('string')));
  return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

describe('legitimate trackers still work', () => {
  it('an Excel-styled tracker with a Status dropdown on G2:G1000 reads, appends and keeps its styling', async () => {
    writeFileSync(t.file, await excelStyled('G2:G1000'));
    const { svc } = service(t.dir);
    const read = await svc.readStatuses();
    expect(read.ok && read.value.statuses.size).toBe(30);
    expect(read.ok && read.value.statuses.get('RZ-4')).toBe('Applied');
    expect(await svc.appendApplied(row({ rozgarId: 'RZ-500' }))).toMatchObject({ ok: true });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(readFileSync(t.file) as unknown as ExcelJS.Buffer);
    const ws = wb.getWorksheet('Applications')!;
    expect((ws.getCell('A1').fill as ExcelJS.FillPattern).fgColor?.argb).toBe('FF4472C4');
    expect(ws.views[0]?.state).toBe('frozen');
  }, 60_000);

  it('B1-RA2-03: Status dropdown on the whole column (G2:G1048576, what Excel writes for a column selection) is accepted', async () => {
    const zip = await excelStyled('G2:G1048576');
    expect(await checkZipBomb(zip)).toEqual({ ok: true });
  }, 60_000);

  it('B1-RA2-03: Status dropdown with sqref="G:G" is accepted (ExcelJS loads it)', async () => {
    const zip = await withSheetXml(await excelStyled('G2:G100'), (x) => x.replace('sqref="G2:G100"', 'sqref="G:G"'));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(zip as unknown as ExcelJS.Buffer); // fine
    expect(await checkZipBomb(zip)).toEqual({ ok: true });
  }, 60_000);

  const X14 =
    '<extLst><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main">' +
    '<x14:dataValidations count="1" xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main">' +
    '<x14:dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1"><x14:formula1><xm:f>Lists!$A$1:$A$4</xm:f></x14:formula1>' +
    '<xm:sqref>G2:G200</xm:sqref></x14:dataValidation></x14:dataValidations></ext></extLst>';

  it('B1-RA2-04: an Excel 2010+ x14:dataValidation (list from another sheet) is not reported as corrupt', async () => {
    const zip = await withSheetXml(await excelStyled(null), (x) => x.replace('</worksheet>', `${X14}</worksheet>`));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(zip as unknown as ExcelJS.Buffer); // ExcelJS is fine with it
    writeFileSync(t.file, zip);
    const { svc } = service(t.dir);
    const read = await svc.readStatuses();
    expect(read.ok).toBe(true);
    expect(readdirSync(t.dir).filter((f) => f.startsWith('Tracker.backup'))).toEqual([]);
  }, 60_000);

  it('a 5,000-row tracker: guard accepts, read + append + read in reasonable time', async () => {
    writeFileSync(t.file, await excelStyled('G2:G6000', 5_000));
    expect(await checkZipBomb(readFileSync(t.file))).toEqual({ ok: true });
    const { svc } = service(t.dir);
    const t0 = Date.now();
    const read = await svc.readStatuses();
    expect(read.ok && read.value.statuses.size).toBe(5_000);
    expect(await svc.appendApplied(row({ rozgarId: 'RZ-9001' }))).toMatchObject({ ok: true, value: { appended: true } });
    const again = await svc.readStatuses();
    expect(again.ok && again.value.statuses.get('RZ-9001')).toBe('Applied');
    expect(Date.now() - t0).toBeLessThan(20_000);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------
describe('worker host: restarts, sequences, concurrency', () => {
  async function bomb(): Promise<Uint8Array> {
    const full = (await mergeBombSheet()).replace('A1:AX20000', 'A1:XFD1048576');
    return new Uint8Array(rawZip((await base()).map((e) => (e.name === SHEET ? { ...e, data: full } : e))));
  }

  it('bomb / normal / bomb / normal ... on one host: every bomb fails typed, every normal request succeeds', async () => {
    const host = createExcelHost({ memoryMb: 128, timeoutMs: 10_000, idleMs: 500 });
    try {
      const good = new Uint8Array(await newWorkbook(NOW).xlsx.writeBuffer());
      const b = await bomb();
      for (let i = 0; i < 4; i++) {
        const err = await host.run({ op: 'read', data: b }).then(
          () => null,
          (e: unknown) => e,
        );
        expect(err).toBeInstanceOf(ExcelWorkerError);
        expect(await host.run({ op: 'read', data: good })).toMatchObject({ status: 'ok' });
      }
    } finally {
      await host.close();
    }
  }, 120_000);

  it('requests queued behind a dying request are not failed by it', async () => {
    const host = createExcelHost({ memoryMb: 128, timeoutMs: 10_000, idleMs: 500 });
    try {
      const good = new Uint8Array(await newWorkbook(NOW).xlsx.writeBuffer());
      const results = await Promise.allSettled([host.run({ op: 'read', data: await bomb() }), ...Array.from({ length: 5 }, () => host.run({ op: 'read', data: good }))]);
      expect(results[0]?.status).toBe('rejected');
      for (const r of results.slice(1)) expect(r).toMatchObject({ status: 'fulfilled', value: { status: 'ok' } });
    } finally {
      await host.close();
    }
  }, 60_000);

  it('20 concurrent appends + 10 reads on one service: all succeed, 20 distinct rows, no duplicates', async () => {
    writeFileSync(t.file, Buffer.from(await newWorkbook(NOW).xlsx.writeBuffer()));
    const { svc } = service(t.dir);
    const ids = Array.from({ length: 20 }, (_, i) => `RZ-${7000 + i}`);
    const ops = [...ids.map((id) => svc.appendApplied(row({ rozgarId: id }))), ...Array.from({ length: 10 }, () => svc.readStatuses())];
    const out = await Promise.all(ops);
    for (const r of out) expect(r.ok).toBe(true);
    const read = await svc.readStatuses();
    expect(read.ok && [...read.value.statuses.keys()].sort()).toEqual([...ids].sort());
    expect(read.ok && read.value.issues).toEqual([]);
  }, 120_000);

  it('main event loop blocked for 4 s while a bomb runs: the worker still dies, the process survives', () => {
    // Child process: the watchdog can't sample while main is busy; V8 resourceLimits must catch it.
    const res = spawnSync(process.execPath, ['--import', 'tsx', join(__dirname, 'starve-probe.ts'), '128', '4000'], { encoding: 'utf8', timeout: 90_000 });
    expect(res.status).toBe(0);
    const line = JSON.parse(res.stdout.trim().split('\n').pop()!) as { guard: { ok: boolean }; result: string };
    // B1-RA2-01 fixed: the guard refuses this file now; the probe hands it to the worker directly.
    expect(line.guard.ok).toBe(false);
    expect(line.result).toMatch(/out_of_memory|crashed/);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------
describe('B1-RA06 retest: hard links', () => {
  it.skipIf(process.platform === 'win32')('a hard link to a valid workbook is refused and not backed up, for read and append', async () => {
    const other = join(t.dir, 'elsewhere.xlsx');
    writeFileSync(other, Buffer.from(await newWorkbook(NOW).xlsx.writeBuffer()));
    linkSync(other, t.file);
    const { svc } = service(t.dir);
    for (const r of [await svc.readStatuses(), await svc.appendApplied(row()), await svc.ensureWorkbook()]) {
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toMatch(/link/i);
    }
    expect(readdirSync(t.dir).sort()).toEqual(['Tracker.xlsx', 'elsewhere.xlsx']);
  });
});
