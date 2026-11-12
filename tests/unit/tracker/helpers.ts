/**
 * Helpers for the tracker tests: a temp tracker folder, a service with instant retries, raw XML access
 * to the written workbook, and "the user edited it in Excel" via ExcelJS.
 */
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTrackerService, type TrackerRowInput, type TrackerServiceDeps } from '../../../src/main/tracker';
import { createNodeTrackerFs, type TrackerFs } from '../../../src/main/tracker/fs';
import { tempDir } from '../../helpers/security-core';

export const NOW = new Date('2026-11-10T15:30:00Z');

export function trackerFolder(prefix = 'rozgar-tracker-') {
  const t = tempDir(prefix);
  return { ...t, file: join(t.dir, 'Tracker.xlsx') };
}

export function service(folder: string | null, extra: Partial<TrackerServiceDeps> = {}) {
  const sleeps: number[] = [];
  const svc = createTrackerService({
    getFolder: () => folder,
    now: () => NOW,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    ...extra,
  });
  return { svc, sleeps };
}

let seq = 0;
export function row(overrides: Partial<TrackerRowInput> = {}): TrackerRowInput {
  seq += 1;
  return {
    rozgarId: `RZ-${seq}`,
    appliedAt: '2026-11-10T15:30:00Z',
    company: 'Acme Robotics',
    position: 'Software Developer',
    jobLink: 'https://jobs.lever.co/acme/123',
    jobDescription: 'Build things.\nShip them.',
    ...overrides,
  };
}

export async function loadWorkbook(file: string): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(file) as unknown as ExcelJS.Buffer);
  return wb;
}

export async function saveWorkbook(wb: ExcelJS.Workbook, file: string): Promise<void> {
  writeFileSync(file, Buffer.from(await wb.xlsx.writeBuffer()));
}

/** Simulates the user editing Tracker.xlsx in Excel. */
export async function editInExcel(file: string, edit: (ws: ExcelJS.Worksheet, wb: ExcelJS.Workbook) => void): Promise<void> {
  const wb = await loadWorkbook(file);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('no sheet');
  edit(ws, wb);
  await saveWorkbook(wb, file);
}

/** Every file inside the .xlsx zip as text. */
export async function zipEntries(file: string): Promise<Record<string, string>> {
  const zip = await JSZip.loadAsync(readFileSync(file));
  const out: Record<string, string> = {};
  for (const [name, entry] of Object.entries(zip.files)) {
    if (!entry.dir) out[name] = await entry.async('string');
  }
  return out;
}

export async function sheetXml(file: string, n = 1): Promise<string> {
  const entries = await zipEntries(file);
  const xml = entries[`xl/worksheets/sheet${n}.xml`];
  if (xml === undefined) throw new Error('sheet xml missing');
  return xml;
}

/** Header text → column number of the first sheet. */
export function headerMap(ws: ExcelJS.Worksheet, rowNumber = 1): Record<string, number> {
  const map: Record<string, number> = {};
  ws.getRow(rowNumber).eachCell((cell, col) => {
    map[cell.text] = col;
  });
  return map;
}

/** A real-fs TrackerFs whose operations can be made to fail. */
export function faultyFs(base: TrackerFs = createNodeTrackerFs()) {
  const faults = {
    readFile: [] as (string | null)[],
    writeFileAtomic: [] as (string | null)[],
    /** Runs once, right after the next successful read (e.g. the user saves in Excel meanwhile). */
    afterRead: null as null | (() => Promise<void>),
  };
  const fail = (queue: (string | null)[]) => {
    const code = queue.shift();
    if (code) throw Object.assign(new Error(`simulated ${code}`), { code });
  };
  const fs: TrackerFs = {
    ...base,
    readFile: async (p) => {
      fail(faults.readFile);
      const data = await base.readFile(p);
      const hook = faults.afterRead;
      faults.afterRead = null;
      await hook?.();
      return data;
    },
    writeFileAtomic: async (p, d) => {
      fail(faults.writeFileAtomic);
      return base.writeFileAtomic(p, d);
    },
  };
  return { fs, faults };
}
