/**
 * M5-1 spreadsheet parsing with synthetic workbooks (built here with ExcelJS) and CSV text: header
 * aliases, a header on row 3, the All + per-province duplicate layout, a "Not Verified" sheet, CSV with
 * a BOM and quoted commas, formula cells (cached value, never evaluated), the 60,000-row cap and a
 * wrong file type renamed to .xlsx.
 */
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { extractImportSheets, ImportError, sniffImportFile } from '../../../src/main/watchlist/import';
import { cellToText } from '../../../src/main/watchlist/import/extract';
import { cleanCompanyName, IMPORT_MAX_DATA_ROWS, normalizeProvince, parseSheets } from '../../../src/main/watchlist/import/parse';
import { HEADER, inProcessHost, row, workbook } from './helpers';

const host = inProcessHost();
const extract = (name: string, data: Uint8Array) => extractImportSheets(name, data, host);
const csv = (text: string) => new TextEncoder().encode(text);

describe('header detection', () => {
  it('reads alias headers in any case and spacing', async () => {
    const data = await workbook({
      Companies: [
        ['EMPLOYER', '  prov ', 'city', 'Jobs URL', 'site', 'ats'],
        ['Example Robotics Ltd.', 'Ontario', 'Toronto', 'https://jobs.lever.co/examplerobotics', 'https://examplerobotics.example', 'lever'],
      ],
    });
    const p = parseSheets(await extract('a.xlsx', data));
    expect(p.sheetsRead).toEqual(['Companies']);
    expect(p.rows).toHaveLength(1);
    expect(p.rows[0]).toMatchObject({
      name: 'Example Robotics Ltd.',
      province: 'ON',
      city: 'Toronto',
      careers: 'https://jobs.lever.co/examplerobotics',
      website: 'https://examplerobotics.example',
      linkType: 'lever',
      off: false,
    });
  });

  it('finds a header on row 3 and skips a sheet without the required columns', async () => {
    const data = await workbook({
      Report: [['Exported 2026-12-01'], [], ['Company', 'Careers URL'], ['Example Analytics Inc.', 'https://example-analytics.example/careers']],
      Notes: [['Just', 'notes'], ['a', 'b']],
    });
    const p = parseSheets(await extract('b.xlsx', data));
    expect(p.sheetsRead).toEqual(['Report']);
    expect(p.skipped).toContainEqual({ sheet: 'Notes', reason: 'no_header' });
    expect(p.rows.map((r) => r.name)).toEqual(['Example Analytics Inc.']);
  });

  it('does not look past row 5 for a header', async () => {
    const data = await workbook({ Late: [['x'], ['x'], ['x'], ['x'], ['x'], ['Company', 'Careers'], ['A Co', 'https://a.example/careers']] });
    await expect(Promise.resolve(parseSheets(await extract('c.xlsx', data)).sheetsRead)).resolves.toEqual([]);
  });
});

describe('sheet choice', () => {
  it('uses All and skips per-province sheets whose rows are all in All; skips Summary', async () => {
    const ab = row('Prairie Software Inc.', 'Alberta', 'https://prairie-software.example/careers');
    const mb = row('Red River Data Ltd.', 'Manitoba', 'https://boards.greenhouse.io/redriverdata');
    const data = await workbook({
      All: [HEADER, ab, mb],
      Alberta: [HEADER, ab],
      Manitoba: [HEADER, mb],
      Summary: [['Province', 'Code', 'Total Companies'], ['Alberta', 'AB', 1]],
    });
    const p = parseSheets(await extract('ab.xlsx', data));
    expect(p.sheetsRead).toEqual(['All']);
    expect(p.skipped).toEqual(
      expect.arrayContaining([
        { sheet: 'Alberta', reason: 'duplicate_of_all' },
        { sheet: 'Manitoba', reason: 'duplicate_of_all' },
        { sheet: 'Summary', reason: 'summary' },
      ]),
    );
    expect(p.rows).toHaveLength(2);
  });

  it('compares by row content, not by name: a province sheet with extra rows is read', async () => {
    const a = row('Prairie Software Inc.', 'AB', 'https://prairie-software.example/careers');
    const extra = row('Chinook Apps Corp.', 'AB', 'https://chinook-apps.example/jobs');
    const data = await workbook({ All: [HEADER, a], Alberta: [HEADER, a, extra] });
    const p = parseSheets(await extract('x.xlsx', data));
    expect(p.sheetsRead).toEqual(['All', 'Alberta']);
  });

  it('always reads a "Not Verified" sheet and plans its rows off', async () => {
    const bc = row('Coastal Code Ltd.', 'British Columbia', 'https://coastal-code.example/careers');
    const nv = row('Fjord Systems Inc.', 'BC', 'https://fjord-systems.example/careers');
    const data = await workbook({ 'British Columbia': [HEADER, bc], All: [HEADER, bc], 'Not Verified (page unreachable)': [HEADER, nv], Summary: [['x']] });
    const p = parseSheets(await extract('bc.xlsx', data));
    expect(p.sheetsRead).toEqual(['All', 'Not Verified (page unreachable)']);
    expect(p.rows.find((r) => r.name === 'Fjord Systems Inc.')?.off).toBe(true);
    expect(p.rows.find((r) => r.name === 'Coastal Code Ltd.')?.off).toBe(false);
  });

  it('without an All sheet, every sheet is read', async () => {
    const data = await workbook({ Ontario: [HEADER, row('Lakeshore AI Inc.', 'ON', 'https://lakeshore.example/careers')], Quebec: [HEADER, row('Laurentide Tech', 'Québec', 'https://laurentide.example/emplois')] });
    const p = parseSheets(await extract('o.xlsx', data));
    expect(p.sheetsRead).toEqual(['Ontario', 'Quebec']);
    expect(p.rows.map((r) => r.province)).toEqual(['ON', 'QC']);
  });
});

describe('cell values', () => {
  it('trims names, normalizes provinces, keeps hyperlink targets for link cells', async () => {
    const data = await workbook({
      All: [
        HEADER,
        row('  EXAMPLE   SERVICES INC. ', 'Nova Scotia', { text: 'Careers', hyperlink: 'https://example-services.example/careers' }, { website: { text: 'https://example-services.example', hyperlink: 'https://example-services.example' } }),
        row('Unknown Province Co', 'Atlantis', 'https://unknown.example/careers'),
        row('', 'ON', 'https://nameless.example/careers'),
      ],
    });
    const p = parseSheets(await extract('v.xlsx', data));
    expect(p.rows[0]).toMatchObject({ name: 'EXAMPLE SERVICES INC.', province: 'NS', careers: 'https://example-services.example/careers', website: 'https://example-services.example' });
    expect(p.rows[1]!.province).toBeNull();
    expect(p.nameless).toBe(1);
  });

  it('formula cells give their cached value and are never evaluated', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('All');
    ws.addRow(['Company Name', 'Careers / Job Board Link']);
    ws.addRow([{ formula: 'CONCAT("Formula ","Co")', result: 'Formula Co' }, { formula: 'HYPERLINK("https://evil.example","x")', result: 'https://formula-co.example/careers' }]);
    ws.addRow([{ formula: 'A1&"!"' }, 'https://no-cache.example/careers']);
    const p = parseSheets(await extract('f.xlsx', Buffer.from(await wb.xlsx.writeBuffer())));
    expect(p.rows.map((r) => [r.name, r.careers])).toEqual([['Formula Co', 'https://formula-co.example/careers']]);
    expect(p.nameless).toBe(1);
  });

  it('cuts every cell to 2,000 chars', async () => {
    const long = 'N'.repeat(5000);
    const data = await workbook({ All: [['Company Name', 'Careers', 'City'], [long, 'https://long.example/' + 'p'.repeat(5000), long]] });
    const sheets = await extract('l.xlsx', data);
    for (const cell of sheets[0]!.rows[1]!) expect(typeof cell === 'string' ? cell.length : cell.text.length).toBeLessThanOrEqual(2000);
    const p = parseSheets(sheets);
    expect(p.rows[0]!.name.length).toBeLessThanOrEqual(300);
    expect(p.rows[0]!.city!.length).toBeLessThanOrEqual(100);
  });

  it('cellToText handles every ExcelJS value shape', () => {
    expect(cellToText(null, 10)).toBe('');
    expect(cellToText(42, 10)).toBe('42');
    expect(cellToText(true, 10)).toBe('TRUE');
    expect(cellToText(new Date('2026-12-01T00:00:00Z'), 30)).toBe('2026-12-01T00:00:00.000Z');
    expect(cellToText({ richText: [{ text: 'Ab' }, { text: 'cd' }] }, 10)).toBe('Abcd');
    expect(cellToText({ formula: 'X', result: { error: '#REF!' } }, 10)).toBe('');
    expect(cellToText({ error: '#N/A' }, 10)).toBe('');
    expect(cellToText({ text: 'Jobs', hyperlink: 'https://a.example/jobs' }, 100)).toEqual({ text: 'Jobs', link: 'https://a.example/jobs' });
  });

  it('province names and codes', () => {
    expect(normalizeProvince('bc')).toBe('BC');
    expect(normalizeProvince('Newfoundland and Labrador')).toBe('NL');
    expect(normalizeProvince('Colombie-Britannique')).toBe('BC');
    expect(normalizeProvince('Québec')).toBe('QC');
    expect(normalizeProvince('Prince Edward Island')).toBe('PE');
    expect(normalizeProvince('Texas')).toBeNull();
    expect(cleanCompanyName(' PYTHONIC SERVICES INC.')).toBe('PYTHONIC SERVICES INC.');
  });
});

describe('CSV / TSV', () => {
  it('reads CSV with a BOM, quoted commas and CRLF', async () => {
    const text = '﻿Company Name,Province,Careers / Job Board Link\r\n"Comma, Corp.",ON,"https://comma.example/careers?a=1,2"\r\nPlain Co,BC,https://plain.example/jobs\r\n';
    const p = parseSheets(await extract('list.csv', csv(text)));
    expect(p.rows.map((r) => [r.name, r.province, r.careers])).toEqual([
      ['Comma, Corp.', 'ON', 'https://comma.example/careers?a=1,2'],
      ['Plain Co', 'BC', 'https://plain.example/jobs'],
    ]);
  });

  it('reads TSV and keeps a formula-looking cell as text', async () => {
    const p = parseSheets(await extract('list.tsv', csv('Company\tCareers\n=cmd|calc\thttps://a.example/careers\n')));
    expect(p.rows[0]!.name).toBe('=cmd|calc');
  });

  it('caps an import at 60,000 data rows', async () => {
    const lines = ['Company,Careers'];
    for (let i = 0; i <= IMPORT_MAX_DATA_ROWS; i++) lines.push(`Co ${i},https://c${i}.example/careers`);
    const sheets = await extract('big.csv', csv(lines.join('\n')));
    expect(() => parseSheets(sheets)).toThrow(/60000/);
    const ok = parseSheets(await extract('ok.csv', csv(lines.slice(0, IMPORT_MAX_DATA_ROWS + 1).join('\n'))));
    expect(ok.rows).toHaveLength(IMPORT_MAX_DATA_ROWS);
  }, 60_000);
});

describe('file type', () => {
  it('checks magic bytes, not just the extension', async () => {
    expect(() => sniffImportFile('renamed.xlsx', csv('Company,Careers\nA,https://a.example\n'))).toThrow(ImportError);
    const xlsx = await workbook({ A: [['x']] });
    expect(() => sniffImportFile('renamed.csv', xlsx)).toThrow(ImportError);
    expect(() => sniffImportFile('binary.csv', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0]))).toThrow(ImportError);
    expect(() => sniffImportFile('doc.pdf', csv('%PDF-1.7'))).toThrow(ImportError);
    expect(() => sniffImportFile('old.xls', new Uint8Array([0xd0, 0xcf]))).toThrow(ImportError);
    expect(sniffImportFile('Good.XLSX', xlsx)).toBe('xlsx');
    expect(sniffImportFile('good.tsv', csv('a\tb'))).toBe('tsv');
  });

  it('a zip that is not a workbook is unreadable', async () => {
    // A zip with one stored entry, no workbook parts.
    const zip = Buffer.from('504b0304140000000000000000000000000000000000000000000500000068656c6c6f504b01021400140000000000000000000000000000000000000000000500000000000000000000000000000068656c6c6f504b0506000000000100010033000000230000000000', 'hex');
    await expect(extract('fake.xlsx', zip)).rejects.toBeInstanceOf(ImportError);
  });

  it('a CSV that is not UTF-8 is unreadable', async () => {
    await expect(extract('latin1.csv', new Uint8Array([0x43, 0x6f, 0x2c, 0xe9, 0xff, 0x0a]))).rejects.toMatchObject({ kind: 'corrupt' });
  });
});
