/**
 * Runs under Electron's own Node (`ELECTRON_RUN_AS_NODE=1 electron --import tsx <this file> <worker> <dir>`)
 * from tracker-worker.spec.ts: the real TrackerService (source) driving the *built*
 * `out/main/tracker-worker.js`. Prints one JSON line with what happened.
 */
import JSZip from 'jszip';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createTrackerService } from '../../src/main/tracker';
import { newWorkbook } from '../../src/main/tracker/workbook';

const [workerPath, dir] = process.argv.slice(2) as [string, string];
const MAX = Number.MAX_SAFE_INTEGER;
const noLimits = {
  maxEntries: 60_000,
  maxTotalBytes: MAX,
  maxRatio: MAX,
  ratioMinBytes: MAX,
  maxRows: MAX,
  maxCells: MAX,
  maxColumns: 16_384,
  maxMerges: MAX,
  maxSharedStrings: MAX,
};
const excelWorker = { entry: pathToFileURL(workerPath), memoryMb: 192, timeoutMs: 20_000 };
const file = join(dir, 'Tracker.xlsx');
const row = (rozgarId: string) => ({
  rozgarId,
  appliedAt: '2026-11-10',
  company: 'Acme',
  position: 'Developer',
  jobLink: 'https://example.com/job',
  jobDescription: 'Build things.',
});

async function bomb(kind: 'merge' | 'strings'): Promise<Buffer> {
  const zip = await JSZip.loadAsync(Buffer.from(await newWorkbook(new Date()).xlsx.writeBuffer()));
  if (kind === 'merge') {
    const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    zip.file('xl/worksheets/sheet1.xml', xml.replace('</sheetData>', '</sheetData><mergeCells count="1"><mergeCell ref="A1:XFD1048576"/></mergeCells>'));
  } else {
    const parts: string[] = [];
    for (let i = 0; i < 4_000_000; i++) parts.push(`<si><t>${i.toString(36)}</t></si>`);
    zip.file('xl/sharedStrings.xml', `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${parts.join('')}</sst>`);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

const out: Record<string, unknown> = { node: process.versions.node, electron: process.versions.electron };
const svc = createTrackerService({ getFolder: () => dir, excelWorker });
out['ensure'] = await svc.ensureWorkbook();
out['append'] = await svc.appendApplied(row('RZ-1'));
const read = await svc.readStatuses();
out['read'] = read.ok ? Object.fromEntries(read.value.statuses) : read;

const loose = createTrackerService({ getFolder: () => dir, excelWorker, zipLimits: noLimits });
for (const kind of ['merge', 'strings'] as const) {
  writeFileSync(file, await bomb(kind));
  const r = await loose.readStatuses();
  out[`bomb_${kind}`] = r.ok ? 'ok' : r.reason;
}
// Main survived and a fresh worker still serves requests.
writeFileSync(file, Buffer.from(await newWorkbook(new Date()).xlsx.writeBuffer()));
out['afterBombs'] = (await svc.appendApplied(row('RZ-2'))).ok;
process.stdout.write(`${JSON.stringify(out)}\n`);
process.exit(0);
