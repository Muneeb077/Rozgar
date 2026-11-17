/**
 * Tester A (M2 round 1): markApplied + tracker sync against the **real** tracker service (ExcelJS in
 * a forked host process) and a real Tracker.xlsx in a temp folder: pending appends while Excel holds
 * the file (`~$Tracker.xlsx` owner file) are retried by the next sync, user-edited statuses are read
 * back, concurrent markApplied / sync write exactly one row. Synthetic data only.
 */
import ExcelJS from 'exceljs';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTrackerSync, type TrackerSync } from '../../../../src/main/sync';
import { createTrackerService, type TrackerService } from '../../../../src/main/tracker';
import { closeSharedExcelHosts } from '../../../../src/main/tracker/excel-host';
import { setup, type Ctx } from '../helpers';

let c: Ctx;
let folder: string;
let tracker: TrackerService;
let sync: TrackerSync;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'rozgar-testerA-tracker-'));
  tracker = createTrackerService({ getFolder: () => folder, sleep: () => Promise.resolve(), retryDelaysMs: [0] });
  c = await setup({ tracker });
  sync = createTrackerSync({ repo: c.appRepo, appendToTracker: (id) => c.service.appendToTracker(id), tracker });
  expect((await tracker.ensureWorkbook()).ok).toBe(true);
});
afterEach(async () => {
  c.cleanup();
  await closeSharedExcelHosts();
  rmSync(folder, { recursive: true, force: true });
});

const text = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
const file = () => join(folder, 'Tracker.xlsx');
const lock = () => join(folder, '~$Tracker.xlsx');

async function rows(): Promise<Map<string, string>> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(file()) as unknown as ExcelJS.Buffer);
  const ws = wb.worksheets[0]!;
  const header = (ws.getRow(1).values as unknown[]).map(text);
  const out = new Map<string, string>();
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const id = text(row.getCell(header.indexOf('Rozgar ID')).value);
    if (id) out.set(id, text(row.getCell(header.indexOf('Status')).value));
  });
  return out;
}

async function setStatus(id: string, status: string): Promise<void> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(file()) as unknown as ExcelJS.Buffer);
  const ws = wb.worksheets[0]!;
  const header = (ws.getRow(1).values as unknown[]).map(text);
  ws.eachRow((row) => {
    if (text(row.getCell(header.indexOf('Rozgar ID')).value) === id) row.getCell(header.indexOf('Status')).value = status;
  });
  writeFileSync(file(), Buffer.from(await wb.xlsx.writeBuffer()));
}

describe('real Tracker.xlsx', () => {
  it('markApplied while Excel holds the workbook: Applied in the DB, row pending; the next sync appends it', async () => {
    const p = await c.service.prepare(c.addJob({ companyName: 'Northwind', title: 'Developer' }));
    writeFileSync(lock(), 'owner');
    const a = await c.service.markApplied(p.application.id);
    expect(a).toMatchObject({ status: 'Applied', trackerRowId: null });
    expect((await rows()).size).toBe(0);
    // Still locked: the sync reports busy and keeps it pending.
    const busy = (await sync.sync('focus'))!;
    expect(busy.pending).toBe(1);
    expect(busy.errors.map((e) => e.reason)).toContain('busy');
    // Excel closed.
    rmSync(lock());
    const ok = (await sync.sync('discovery'))!;
    expect(ok).toMatchObject({ appended: 1, pending: 0 });
    expect((await rows()).get(`RZ-${p.application.id}`)).toBe('Applied');
    expect(c.appRepo.get(p.application.id)!.trackerRowId).toBe(`RZ-${p.application.id}`);
  });

  it('user-edited statuses are read back; an unknown status value or unknown id changes nothing', async () => {
    const p1 = await c.service.prepare(c.addJob());
    const p2 = await c.service.prepare(c.addJob());
    await c.service.markApplied(p1.application.id);
    await c.service.markApplied(p2.application.id);
    await setStatus(`RZ-${p1.application.id}`, 'Interview');
    await setStatus(`RZ-${p2.application.id}`, 'Maybe later');
    const r = (await sync.sync('manual'))!;
    expect(r.updated).toBe(1);
    expect(c.appRepo.get(p1.application.id)!.status).toBe('Interview');
    expect(c.appRepo.get(p2.application.id)!.status).toBe('Applied');
    // The user moves it on again; the DB follows.
    await setStatus(`RZ-${p1.application.id}`, 'Offer');
    await sync.sync('manual');
    expect(c.appRepo.get(p1.application.id)!.status).toBe('Offer');
  });

  it('concurrent markApplied ×2 and a sync for the same application write exactly one row', async () => {
    const p = await c.service.prepare(c.addJob());
    c.service.markFilled(p.application.id);
    await Promise.all([c.service.markApplied(p.application.id), c.service.markApplied(p.application.id), sync.sync('manual')]);
    await sync.sync('manual');
    const r = await rows();
    expect([...r.keys()]).toEqual([`RZ-${p.application.id}`]);
  });

  it('several applications applied while locked are all appended, in order, by one sync', async () => {
    writeFileSync(lock(), 'owner');
    const ids: number[] = [];
    for (let i = 0; i < 3; i++) {
      const p = await c.service.prepare(c.addJob());
      await c.service.markApplied(p.application.id);
      ids.push(p.application.id);
    }
    rmSync(lock());
    expect(await sync.sync('discovery')).toMatchObject({ appended: 3, pending: 0 });
    expect([...(await rows()).keys()]).toEqual(ids.map((id) => `RZ-${id}`));
  });
});
