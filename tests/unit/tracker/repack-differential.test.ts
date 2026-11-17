/**
 * M2-0a (B1-RC01 / B1-RC02): differential fuzz of the re-pack guard against ExcelJS. Random cell and
 * `<col>` XML goes through `repackTracker`; ExcelJS then loads the canonical buffer. What the guard says
 * it charged (`usage`) must be exactly what ExcelJS built: the same cells of the same kinds, the same
 * rich-text runs, the same Column objects. For well-formed input the re-pack must also not change what
 * ExcelJS reads, and anything the guard refuses must be a workbook ExcelJS can't load either.
 */
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ZIP_LIMITS, repackTracker, type CellKind, type RepackUsage } from '../../../src/main/tracker/zip-guard';

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** mulberry32: deterministic, so a failure names its seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!;
  return { next, pick, int: (n: number) => Math.floor(next() * n) };
}

/** The shared strings: 0 "alpha", 1 three runs, 2 one run, 3 plain text with a phonetic run. */
const SST =
  `<sst xmlns="${NS}"><si><t>alpha</t></si>` +
  '<si><r><t>a</t></r><r><rPr><b/></rPr><t>b</t></r><r><t>c</t></r></si>' +
  '<si><r><t>one</t></r></si>' +
  '<si><t>kana</t><rPh sb="0" eb="1"><t>k</t></rPh></si></sst>';

const STYLES =
  `<styleSheet xmlns="${NS}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>` +
  '<fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>' +
  '<xf numFmtId="49" fontId="0" fillId="0" borderId="0"/></cellXfs></styleSheet>';

// `t` spellings: canonical, entity-encoded, and ones ExcelJS treats as a number.
const T_ATTRS = ['', ' t="s"', ' t="&#115;"', ' t="&#x73;"', ' t="str"', ' t="&#115;tr"', ' t="inlineStr"', ' t="in&#108;ineStr"', ' t="b"', ' t="e"', ' t="n"', ' t="d"', ' t="S"', ' t=" s"'];
const S_ATTRS = ['', ' s="0"', ' s="1"', ' s="2"', ' s="01"', ' s="-0"', ' s="x"', ' s=" 1"', ' s="1.5"'];
// <v> text: valid shared-string indexes in every spelling ExcelJS's parseInt accepts, numbers, text.
const V_TEXT = ['0', '1', '2', '3', '00000002', '&#49;', '&#x33;', ' 2 ', '2.9', '0.0', '1e1', '2abc', '-0', '+1', 'TRUE', '1', '#N/A', '&lt;b&gt;', 'x y'];
const SHARED_ONLY_VALID = new Set(['0', '1', '2', '3', '00000002', '&#49;', '&#x33;', ' 2 ', '2.9', '0.0', '1e1', '2abc', '-0', '+1', '1']);
const RUN = ['<r><t>p</t></r>', '<r><rPr><b/><sz val="9"/><color rgb="FF0000FF"/><rFont val="Arial"/></rPr><t xml:space="preserve"> q </t></r>', '<r><t>&amp;</t></r>', '<r/>', '<r><rPr><i/></rPr></r>'];

interface Gen {
  xml: string;
  /** Only shapes real writers produce: ExcelJS must read the original and the re-pack the same. */
  clean: boolean;
}

function cellXml(g: ReturnType<typeof rng>, ref: string | null): Gen {
  const t = g.pick(T_ATTRS);
  const s = g.pick(S_ATTRS);
  const r = ref === null ? '' : ` r="${ref}"`;
  const open = `<c${r}${s}${t}>`;
  let clean = ref !== null && !/&#|"S"|" s"|"d"/.test(t);
  const shared = /"s"|&#115;"|&#x73;"/.test(t);
  let body: string;
  switch (g.int(9)) {
    case 0:
      return { xml: `<c${r}${s}${t}/>`, clean };
    case 1: {
      // A shared index ExcelJS can resolve, or any <v> for other types.
      const pool = shared ? V_TEXT.filter((v) => SHARED_ONLY_VALID.has(v)) : V_TEXT;
      body = `<v>${g.pick(pool)}</v>`;
      break;
    }
    case 2:
      body = g.pick(['<f>SUM(A1:A2)</f><v>3</v>', '<f>A1&amp;"x"</f>', '<f t="shared" ref="A1:A3" si="0">B1</f><v>1</v>', '<f t="array" ref="A1">1</f>']);
      clean &&= !shared;
      break;
    case 3:
      body = g.pick(['<is><t>inline</t></is>', '<is><t xml:space="preserve"> sp </t></is>', '<is><t>&amp;lt;</t></is>']);
      clean &&= /inlineStr/.test(t);
      break;
    case 4: {
      let runs = '';
      for (let i = 0, n = 1 + g.int(4); i < n; i++) runs += g.pick(RUN);
      body = `<is>${runs}</is>`;
      clean &&= /"inlineStr"/.test(t) && !runs.includes('<r/>') && !runs.includes('<r><rPr><i/></rPr></r>');
      break;
    }
    case 5:
      // CDATA (ExcelJS's SAX adapter skips it), whitespace around children.
      body = g.pick(['<v><![CDATA[2]]></v>', '\n  <v>1</v>\n', '<v>1<![CDATA[9]]></v>']);
      clean &&= body.startsWith('\n');
      break;
    case 6:
      // Shapes no writer produces: ExcelJS's own parser loses track on these; the re-pack drops them.
      body = g.pick(['<v>1</v><extLst><ext uri="u"/></extLst>', '<is><t>x</t><rPh sb="0" eb="1"><t>y</t></rPh></is>', '<x:v xmlns:x="u">2</x:v>', '<v>1</v><v>2</v>', '<t>0</t>']);
      clean = false;
      break;
    case 7:
      // Runs straight in the cell, or a <t> before a run (ExcelJS fails on the original).
      body = g.pick(['<r><t>a</t></r><r><t>b</t></r>', '<is><t>x</t><r><t>y</t></r></is>']);
      clean = false;
      break;
    default:
      body = '<v></v>';
  }
  return { xml: `${open}${body}</c>`, clean };
}

const letters = (n: number) => {
  let s = '';
  for (let c = n; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s;
  return s;
};

function sheetXml(g: ReturnType<typeof rng>): { xml: string; cells: number; clean: boolean } {
  let clean = true;
  let cols = '';
  const nCols = g.int(4);
  for (let i = 0; i < nCols; i++) {
    const min = g.int(45);
    const max = g.int(45);
    const attrs = g.pick([` min="${min}" max="${max}"`, ` min="${min}"`, ` max="${max}"`, ` min="${min}" max="${max}" width="9" hidden="1"`]);
    cols += `<col${attrs}/>`;
  }
  // ExcelJS keeps only the last <cols>; one block keeps the guard's upper bound exact.
  let rows = '';
  let cells = 0;
  let r = 0;
  for (let i = 0, nRows = 1 + g.int(4); i < nRows; i++) {
    r += 1 + g.int(3);
    let c = 0;
    let row = '';
    for (let j = 0, n = g.int(5); j < n; j++) {
      // A missing `r` on a later cell means "the next column" (ExcelJS fails on a first cell without one).
      const omit = j > 0 && g.next() < 0.15;
      c += omit ? 1 : 1 + g.int(3);
      const cell = cellXml(g, omit ? null : `${letters(c)}${r}`);
      clean &&= cell.clean;
      row += cell.xml;
      cells += 1;
    }
    rows += g.pick([`<row r="${r}">${row}</row>`, `<row r="${r}" spans="1:9" ht="15" customHeight="1">${row}</row>`]);
  }
  const junk = g.next() < 0.1 ? '<foo/>' : '';
  if (junk) clean = false;
  return {
    xml: `<worksheet xmlns="${NS}" xmlns:r="${REL}">${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${junk}${rows}</sheetData></worksheet>`,
    cells,
    clean,
  };
}
async function workbook(sheet: string): Promise<Buffer> {
  const z = new JSZip();
  z.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  z.file('xl/workbook.xml', `<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  z.file(
    'xl/_rels/workbook.xml.rels',
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>` +
      `<Relationship Id="rId2" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId3" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
  );
  z.file('xl/worksheets/sheet1.xml', sheet);
  z.file('xl/sharedStrings.xml', SST);
  z.file('xl/styles.xml', STYLES);
  return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function load(data: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data as unknown as ExcelJS.Buffer);
  return wb;
}

const KIND: Partial<Record<ExcelJS.ValueType, CellKind>> = {
  [ExcelJS.ValueType.Null]: 'null',
  [ExcelJS.ValueType.Number]: 'number',
  [ExcelJS.ValueType.String]: 'string',
  [ExcelJS.ValueType.RichText]: 'richText',
  [ExcelJS.ValueType.Boolean]: 'boolean',
  [ExcelJS.ValueType.Error]: 'error',
  [ExcelJS.ValueType.Formula]: 'formula',
};

/** What ExcelJS built, in the guard's terms. */
function excelUsage(wb: ExcelJS.Workbook) {
  const kinds: Record<string, number> = {};
  let runReferences = 0;
  let columns = 0;
  let cellColumns = 0;
  for (const ws of wb.worksheets) {
    columns += ws.columns?.length ?? 0;
    ws.eachRow({ includeEmpty: true }, (row) => {
      for (const cell of (row as unknown as { _cells: (ExcelJS.Cell | undefined)[] })._cells) {
        if (!cell) continue;
        cellColumns = Math.max(cellColumns, Number(cell.col));
        const kind = KIND[cell.type] ?? `other:${cell.type}`;
        kinds[kind] = (kinds[kind] ?? 0) + 1;
        if (kind === 'string') runReferences += 1;
        if (kind === 'richText') runReferences += Math.max(1, (cell.value as ExcelJS.CellRichTextValue).richText.length);
      }
    });
  }
  // ExcelJS also creates every Column up to each cell it builds (`getColumn`; bounded by `maxColumns`).
  return { kinds, runReferences, columns, cellColumns };
}

const guardKinds = (u: RepackUsage) => Object.fromEntries(Object.entries(u.cellKinds).filter(([k, n]) => k !== 'empty' && n > 0));

const snapshot = (wb: ExcelJS.Workbook) =>
  wb.worksheets.map((ws) => {
    const rows: string[] = [];
    ws.eachRow((r, n) => rows.push(`${n}:${JSON.stringify(r.values)}`));
    return rows.join('\n');
  });

async function originalLoads(data: Buffer): Promise<boolean> {
  try {
    await load(data);
    return true;
  } catch {
    return false;
  }
}

describe('M2-0a differential: guard usage == what ExcelJS builds from the re-packed buffer', () => {
  it('600 random sheets of cell / <col> XML', async () => {
    let compared = 0;
    let clean = 0;
    let refused = 0;
    for (let seed = 1; seed <= 600; seed++) {
      const g = rng(seed);
      const sheet = sheetXml(g);
      const data = await workbook(sheet.xml);
      const r = await repackTracker(data);
      if (!r.ok) {
        // Refused only for a shared index with no string. On well-formed input ExcelJS can't load that
        // either; on junk its parser may lose track first and skip the cell, so that isn't compared.
        expect(r.reason, `seed ${seed}`).toBe('corrupt');
        if (sheet.clean) expect(await originalLoads(data), `seed ${seed}: guard refused a workbook ExcelJS loads\n${sheet.xml}`).toBe(false);
        refused += 1;
        continue;
      }
      const wb = await load(r.data);
      const ex = excelUsage(wb);
      expect(ex.kinds, `seed ${seed}\n${sheet.xml}`).toEqual(guardKinds(r.usage));
      expect(r.usage.cells, `seed ${seed}`).toBe(sheet.cells);
      expect(ex.runReferences, `seed ${seed}\n${sheet.xml}`).toBe(r.usage.runReferences);
      expect(ex.columns, `seed ${seed}\n${sheet.xml}`).toBe(Math.max(r.usage.columns, ex.cellColumns));
      compared += 1;
      if (sheet.clean) {
        expect(snapshot(wb), `seed ${seed}\n${sheet.xml}`).toEqual(snapshot(await load(data)));
        clean += 1;
      }
    }
    // The generator must actually exercise both paths.
    expect(compared).toBeGreaterThan(400);
    expect(clean).toBeGreaterThan(30);
    expect(refused).toBeGreaterThan(50);
  }, 120_000);
});

async function sheetXmlOut(data: Buffer, n = 1): Promise<string> {
  return (await JSZip.loadAsync(data)).file(`xl/worksheets/sheet${n}.xml`)!.async('string');
}

async function multiSheet(sheets: string[]): Promise<Buffer> {
  const z = new JSZip();
  let list = '';
  let rels = '';
  sheets.forEach((xml, i) => {
    list += `<sheet name="S${i + 1}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`;
    rels += `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`;
    z.file(`xl/worksheets/sheet${i + 1}.xml`, xml);
  });
  z.file('xl/workbook.xml', `<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${list}</sheets></workbook>`);
  z.file('xl/_rels/workbook.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`);
  return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

describe('M2-0a canonical cells (B1-RC01)', () => {
  it('rewrites t, the shared index and the address the way ExcelJS reads them', async () => {
    const r = await repackTracker(
      await workbook(`<worksheet xmlns="${NS}"><sheetData><row><c r="A1" t="&#115;" s=" 1" cm="1"><v>&#48;0002</v></c><c t="str"><v>a&amp;b</v></c><c r="D1" t="x"><v>5</v></c></row></sheetData></worksheet>`),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(await sheetXmlOut(r.data)).toContain('<row r="1"><c r="A1" s="1" t="s"><v>2</v></c><c r="B1" t="str"><v>a&amp;b</v></c><c r="D1" t="n"><v>5</v></c></row>');
    expect(r.usage.runReferences).toBe(1 + 1); // index 2: one run; the str cell: 1
  });

  it('runs straight in a <c> are charged like inline runs (and capped per string)', async () => {
    const cell = (n: number) => `<worksheet xmlns="${NS}"><sheetData><row r="1"><c r="A1" t="inlineStr">${'<r><t>a</t></r>'.repeat(n)}</c></row></sheetData></worksheet>`;
    const ok = await repackTracker(await workbook(cell(256)));
    expect(ok.ok && ok.usage.runReferences).toBe(256);
    expect(await repackTracker(await workbook(cell(257)))).toEqual({ ok: false, reason: 'too_large' });
  });

  it('a shared index with no string is corrupt (ExcelJS fails on it too)', async () => {
    for (const v of ['4', '-1', 'x', ' ']) {
      const data = await workbook(`<worksheet xmlns="${NS}"><sheetData><row r="1"><c r="A1" t="s"><v>${v}</v></c></row></sheetData></worksheet>`);
      expect(await repackTracker(data), v).toEqual({ ok: false, reason: 'corrupt' });
      expect(await originalLoads(data), v).toBe(false);
    }
  });
});

describe('M2-0a sheet element budget (B1-RC02)', () => {
  const hideUnused = `<worksheet xmlns="${NS}"><cols><col min="1" max="7" width="20"/><col min="8" max="16384" hidden="1"/></cols><sheetData/></worksheet>`;

  it('Excel\'s "hide all unused columns" passes, also on a dozen sheets', async () => {
    const one = await repackTracker(await multiSheet([hideUnused]));
    expect(one.ok && one.usage.columns).toBe(16_384);
    expect((await repackTracker(await multiSheet(Array<string>(12).fill(hideUnused)))).ok).toBe(true);
  });

  it('column spans over all sheets are one budget', async () => {
    expect(await repackTracker(await multiSheet(Array<string>(13).fill(hideUnused)))).toEqual({ ok: false, reason: 'too_large' });
    // A gap counts: ExcelJS creates every column before `min`, even when max < min.
    const gap = `<worksheet xmlns="${NS}"><cols><col min="16384" max="1"/></cols><sheetData/></worksheet>`;
    const r = await repackTracker(await multiSheet([gap]));
    expect(r.ok && r.usage.columns).toBe(16_383);
    expect(await repackTracker(await multiSheet([gap]), { ...DEFAULT_ZIP_LIMITS, maxSheetElements: 16_000 })).toEqual({ ok: false, reason: 'too_large' });
  });

  it('every other element outside the cell data is charged too (breaks, hyperlinks, conditional formats)', async () => {
    const limits = { ...DEFAULT_ZIP_LIMITS, maxSheetElements: 1_000 };
    const sheet = (n: number) => `<worksheet xmlns="${NS}"><sheetData/>${'<conditionalFormatting sqref="A1"/>'.repeat(n)}</worksheet>`;
    expect((await repackTracker(await multiSheet([sheet(990)]), limits)).ok).toBe(true);
    expect(await repackTracker(await multiSheet([sheet(1_000)]), limits)).toEqual({ ok: false, reason: 'too_large' });
  });
});
