/**
 * TrackerService: workbook format, round trips, idempotency, and tolerance of user edits (M1-5).
 */
import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TRACKER_STATUSES } from '../../../src/shared/contracts/application';
import { TRACKER_COLUMNS, trackerRowIdFor } from '../../../src/main/tracker';
import { editInExcel, headerMap, loadWorkbook, row, service, sheetXml, trackerFolder } from './helpers';

let t: ReturnType<typeof trackerFolder>;
beforeEach(() => {
  t = trackerFolder();
});
afterEach(() => t.cleanup());

const HEADERS = ['Date', 'Company', 'Position', 'Job Link', 'Job Description', 'Status', 'Rozgar ID'];

describe('new workbook', () => {
  it('ensureWorkbook creates Tracker.xlsx with the seven columns, styled and frozen', async () => {
    const { svc } = service(t.dir);
    const r = await svc.ensureWorkbook();
    expect(r).toMatchObject({ ok: true, value: { created: true }, path: t.file });
    expect(existsSync(t.file)).toBe(true);

    const wb = await loadWorkbook(t.file);
    expect(wb.worksheets).toHaveLength(1);
    const ws = wb.worksheets[0]!;
    expect(ws.name).toBe('Applications');
    expect(ws.getRow(1).values).toEqual([undefined, ...HEADERS]);
    expect(TRACKER_COLUMNS.map((c) => c.header)).toEqual(HEADERS);
    expect(ws.getCell('A1').font?.bold).toBe(true);
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    expect(ws.getColumn(5).width).toBeGreaterThanOrEqual(60);
    expect(ws.getColumn(1).width).toBeGreaterThan(8);

    // Second call: nothing to do.
    expect(await svc.ensureWorkbook()).toMatchObject({ ok: true, value: { created: false } });
  });

  it('the Status column carries a list data-validation dropdown with exactly TRACKER_STATUSES', async () => {
    const { svc } = service(t.dir);
    await svc.appendApplied(row());
    const xml = await sheetXml(t.file);
    const dv = /<dataValidations count="1">(.*?)<\/dataValidations>/s.exec(xml)?.[1] ?? '';
    expect(dv).toMatch(/<dataValidation [^>]*type="list"/);
    expect(dv).toMatch(/sqref="F2:F\d+"/);
    expect(dv).toMatch(/showErrorMessage="1"/);
    const formula = /<formula1>(.*?)<\/formula1>/.exec(dv)?.[1];
    expect(formula).toBe(`&quot;${TRACKER_STATUSES.join(',')}&quot;`);
    const last = Number(/sqref="F2:F(\d+)"/.exec(dv)?.[1]);
    expect(last).toBeGreaterThanOrEqual(1000);
    // Frozen pane and wrapped description in the XML too.
    expect(xml).toMatch(/<pane [^>]*ySplit="1"[^>]*state="frozen"/);
  });

  it('wraps the description and writes a real date, a hyperlink and Status = Applied', async () => {
    const { svc } = service(t.dir);
    const input = row({ appliedAt: '2026-11-03' });
    const r = await svc.appendApplied(input);
    expect(r).toMatchObject({ ok: true, value: { appended: true, row: 2, created: true } });

    const ws = (await loadWorkbook(t.file)).worksheets[0]!;
    const cells = ws.getRow(2);
    expect(cells.getCell(1).value).toEqual(new Date(Date.UTC(2026, 10, 3)));
    expect(cells.getCell(1).numFmt).toBe('yyyy-mm-dd');
    expect(cells.getCell(2).value).toBe('Acme Robotics');
    expect(cells.getCell(3).value).toBe('Software Developer');
    expect(cells.getCell(4).value).toEqual({ text: input.jobLink, hyperlink: input.jobLink });
    expect(cells.getCell(5).value).toBe(input.jobDescription);
    expect(cells.getCell(5).alignment?.wrapText).toBe(true);
    expect(cells.getCell(6).value).toBe('Applied');
    expect(cells.getCell(7).value).toBe(input.rozgarId);
  });

  it('writes the local calendar day of a date-time', async () => {
    const { svc } = service(t.dir);
    const at = new Date(2026, 0, 31, 23, 45); // local time, late evening
    await svc.appendApplied(row({ appliedAt: at }));
    const ws = (await loadWorkbook(t.file)).worksheets[0]!;
    expect(ws.getCell('A2').value).toEqual(new Date(Date.UTC(2026, 0, 31)));
  });

  it('a non-https job link is written as plain text, never as a hyperlink', async () => {
    const { svc } = service(t.dir);
    await svc.appendApplied(row({ jobLink: 'javascript:alert(1)' }));
    await svc.appendApplied(row({ jobLink: 'http://example.com/job' }));
    const ws = (await loadWorkbook(t.file)).worksheets[0]!;
    expect(ws.getCell('D2').value).toBe('javascript:alert(1)');
    expect(ws.getCell('D3').value).toBe('http://example.com/job');
    const xml = await sheetXml(t.file);
    expect(xml).not.toMatch(/<hyperlink /);
  });
});

describe('appendApplied → readStatuses round trip', () => {
  it('reads back what it wrote', async () => {
    const { svc } = service(t.dir);
    const a = row();
    const b = row();
    await svc.appendApplied(a);
    await svc.appendApplied(b);
    const r = await svc.readStatuses();
    if (!r.ok) throw new Error(r.reason);
    expect([...r.value.statuses]).toEqual([
      [a.rozgarId, 'Applied'],
      [b.rozgarId, 'Applied'],
    ]);
    expect(r.value.rowCount).toBe(2);
    expect(r.value.issues).toEqual([]);
  });

  it('is idempotent by Rozgar ID: no duplicate rows, existing row reported', async () => {
    const { svc } = service(t.dir);
    const a = row();
    await svc.appendApplied(a);
    await svc.appendApplied(row());
    const again = await svc.appendApplied({ ...a, company: 'Changed Inc' });
    expect(again).toMatchObject({ ok: true, value: { appended: false, row: 2, created: false } });
    const ws = (await loadWorkbook(t.file)).worksheets[0]!;
    expect(ws.actualRowCount).toBe(3);
    expect(ws.getCell('B2').value).toBe('Acme Robotics');
  });

  it('does not reset a status the user changed when the same ID is appended again', async () => {
    const { svc } = service(t.dir);
    const a = row();
    await svc.appendApplied(a);
    await editInExcel(t.file, (ws) => {
      ws.getCell('F2').value = 'Interview';
    });
    expect(await svc.appendApplied(a)).toMatchObject({ ok: true, value: { appended: false } });
    const r = await svc.readStatuses();
    expect(r.ok && r.value.statuses.get(a.rozgarId)).toBe('Interview');
  });

  it('sees status edits the user made in Excel', async () => {
    const { svc } = service(t.dir);
    const ids = [row(), row(), row(), row()];
    for (const x of ids) await svc.appendApplied(x);
    await editInExcel(t.file, (ws) => {
      ws.getCell('F2').value = 'Interview';
      ws.getCell('F3').value = 'rejected'; // lowercase typed by hand
      ws.getCell('F4').value = '  No   Response '; // odd spacing
      ws.getCell('F5').value = { richText: [{ text: 'Off' }, { text: 'er' }] };
    });
    const r = await svc.readStatuses();
    if (!r.ok) throw new Error(r.reason);
    expect(Object.fromEntries(r.value.statuses)).toEqual({
      [ids[0]!.rozgarId]: 'Interview',
      [ids[1]!.rozgarId]: 'Rejected',
      [ids[2]!.rozgarId]: 'No response',
      [ids[3]!.rozgarId]: 'Offer',
    });
  });

  it('tolerates user-added columns, reordered columns, blank rows and hand-typed rows', async () => {
    const { svc } = service(t.dir);
    const a = row();
    const b = row();
    await svc.appendApplied(a);
    await svc.appendApplied(b);
    await editInExcel(t.file, (ws) => {
      // Move Status to the far left by inserting a "Notes" column and swapping headers/values around.
      ws.spliceColumns(1, 0, ['Notes', 'call back Friday', '']);
      // Now: Notes, Date, Company, Position, Job Link, Job Description, Status, Rozgar ID.
      // Reorder: swap Status (G) and Company (C) columns entirely.
      for (let r = 1; r <= 3; r++) {
        const c = ws.getCell(r, 3).value;
        ws.getCell(r, 3).value = ws.getCell(r, 7).value;
        ws.getCell(r, 7).value = c;
      }
      ws.getCell('C2').value = 'Withdrawn';
      // Blank rows, then a row the user typed by hand without a Rozgar ID, then one with junk.
      ws.getCell('B8').value = 'Hand Typed Corp';
      ws.getCell('C8').value = 'Interview';
      ws.getCell('C9').value = 'Ghosted';
      ws.getCell('H9').value = 'RZ-999999';
      ws.getCell('C10').value = 'Offer';
      ws.getCell('H10').value = '=HACK()';
      ws.getCell('C11').value = 'Offer';
      ws.getCell('H11').value = a.rozgarId; // duplicate of row 2
    });

    const r = await svc.readStatuses();
    if (!r.ok) throw new Error(r.reason);
    expect(Object.fromEntries(r.value.statuses)).toEqual({ [a.rozgarId]: 'Withdrawn', [b.rozgarId]: 'Applied' });
    expect(r.value.rowCount).toBe(6);
    expect(r.value.issues).toEqual([
      { kind: 'missing_id', row: 8, value: '' },
      { kind: 'unknown_status', row: 9, value: 'Ghosted' },
      { kind: 'invalid_id', row: 10, value: '=HACK()' },
      { kind: 'duplicate_id', row: 11, value: a.rozgarId },
    ]);
    expect(r.warnings.map((w) => w.code)).toContain('unrecognised_rows');

    // An append after the edits goes into the right (moved) columns and keeps the user's column.
    const c = row({ company: 'NewCo' });
    expect(await svc.appendApplied(c)).toMatchObject({ ok: true, value: { appended: true, row: 12 } });
    const ws = (await loadWorkbook(t.file)).worksheets[0]!;
    const h = headerMap(ws);
    expect(h).toMatchObject({ Notes: 1, Status: 3, Company: 7, 'Rozgar ID': 8 });
    expect(ws.getCell(12, h.Company).value).toBe('NewCo');
    expect(ws.getCell(12, h.Status).value).toBe('Applied');
    expect(ws.getCell(12, h['Rozgar ID']).value).toBe(c.rozgarId);
    expect(ws.getCell(12, 1).value).toBeNull();
    expect(ws.getCell('A2').value).toBe('call back Friday');
    // The dropdown follows the moved Status column.
    expect(await sheetXml(t.file)).toMatch(/<dataValidation [^>]*sqref="C2:C\d+"/);
  });

  it('finds the tracker table below a title row, on a sheet that is not the first', async () => {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Summary').getCell('A1').value = 'Totals';
    const ws = wb.addWorksheet('My applications');
    ws.getCell('A1').value = 'My job hunt 2026';
    ws.getRow(3).values = ['Company', 'Status', 'Rozgar ID', 'Notes'];
    ws.getRow(4).values = ['Old Co', 'Offer', 'RZ-7', 'nice'];
    await wb.xlsx.writeFile(t.file);

    const { svc } = service(t.dir);
    const r = await svc.readStatuses();
    expect(r.ok && Object.fromEntries(r.value.statuses)).toEqual({ 'RZ-7': 'Offer' });
    const b = row();
    expect(await svc.appendApplied(b)).toMatchObject({ ok: true, value: { appended: true, row: 5 } });
    const after = (await loadWorkbook(t.file)).getWorksheet('My applications')!;
    const h = headerMap(after, 3);
    expect(h).toMatchObject({ Company: 1, Status: 2, 'Rozgar ID': 3, Notes: 4, Date: 5 });
    expect(after.getCell(5, 3).value).toBe(b.rozgarId);
    expect(after.getCell(4, 4).value).toBe('nice');
    expect(await sheetXml(t.file, 2)).toMatch(/sqref="B4:B\d+"/);
  });

  it('re-adds tracker columns the user deleted, without touching other data', async () => {
    const { svc } = service(t.dir);
    await svc.appendApplied(row());
    await editInExcel(t.file, (ws) => {
      ws.spliceColumns(5, 1); // delete Job Description
    });
    const r = await svc.appendApplied(row());
    if (!r.ok) throw new Error(r.reason);
    expect(r.warnings.map((w) => w.code)).toContain('columns_added');
    const ws = (await loadWorkbook(t.file)).worksheets[0]!;
    expect(headerMap(ws)).toMatchObject({ Status: 5, 'Rozgar ID': 6, 'Job Description': 7 });
    expect(ws.getCell(3, 7).value).toBe('Build things.\nShip them.');
  });

  it('adds a tracker sheet instead of writing over a workbook with unrelated content', async () => {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Budget').getCell('A1').value = 'Rent';
    await wb.xlsx.writeFile(t.file);
    const { svc } = service(t.dir);
    expect(await svc.readStatuses()).toMatchObject({ ok: true, warnings: [{ code: 'no_tracker_sheet' }] });
    // ensureWorkbook also adds (and saves) the tracker sheet next to the user's own.
    expect(await svc.ensureWorkbook()).toMatchObject({ ok: true, value: { created: false }, warnings: [{ code: 'sheet_added' }] });
    expect((await loadWorkbook(t.file)).worksheets.map((w) => w.name)).toEqual(['Budget', 'Applications']);
    expect(await svc.readStatuses()).toMatchObject({ ok: true, warnings: [] });
    const r = await svc.appendApplied(row());
    expect(r).toMatchObject({ ok: true, warnings: [] });
    const after = await loadWorkbook(t.file);
    expect(after.worksheets.map((w) => w.name)).toEqual(['Budget', 'Applications']);
    expect(after.getWorksheet('Budget')!.getCell('A1').value).toBe('Rent');
  });

  it('reports a missing Status / Rozgar ID column on read', async () => {
    const { svc } = service(t.dir);
    await svc.appendApplied(row());
    await editInExcel(t.file, (ws) => {
      ws.spliceColumns(6, 1); // delete Status
    });
    const r = await svc.readStatuses();
    if (!r.ok) throw new Error(r.reason);
    expect(r.value.statuses.size).toBe(0);
    expect(r.warnings.map((w) => w.code)).toContain('columns_missing');
  });

  it('serializes concurrent appends (no lost rows)', async () => {
    const { svc } = service(t.dir);
    const rows = Array.from({ length: 6 }, () => row());
    const results = await Promise.all(rows.map((x) => svc.appendApplied(x)));
    expect(results.every((r) => r.ok && r.value.appended)).toBe(true);
    const r = await svc.readStatuses();
    expect(r.ok && r.value.statuses.size).toBe(6);
  });

  it('replaces an oversized Status dropdown range the user applied to the whole column', async () => {
    const { svc } = service(t.dir);
    await svc.appendApplied(row());
    await editInExcel(t.file, (ws) => {
      (ws as unknown as { dataValidations: { add(a: string, v: object): void } }).dataValidations.add('F2:F60000', {
        type: 'list',
        allowBlank: true,
        formulae: ['"Applied,Interview"'],
      });
      ws.getCell('H1').value = 'Priority';
      (ws as unknown as { dataValidations: { add(a: string, v: object): void } }).dataValidations.add('H2:H10', {
        type: 'list',
        allowBlank: true,
        formulae: ['"High,Low"'],
      });
    });
    await svc.appendApplied(row());
    const xml = await sheetXml(t.file);
    expect(xml).toMatch(/<dataValidations count="2">/);
    expect(xml).toMatch(/sqref="F2:F1003"/);
    expect(xml).toMatch(/sqref="H2:H10"[^>]*>|<dataValidation[^>]*sqref="H2:H10"/);
    expect(xml).not.toMatch(/F60000/);
  });
});

describe('trackerRowIdFor', () => {
  it('builds a stable Rozgar ID from an application id', () => {
    expect(trackerRowIdFor(42)).toBe('RZ-42');
    expect(() => trackerRowIdFor(0)).toThrow();
    expect(() => trackerRowIdFor(1.5)).toThrow();
  });
});
