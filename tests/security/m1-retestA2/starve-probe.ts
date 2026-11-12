/**
 * Child-process probe (run with `node --import tsx`): a merge bomb that passed the guard before B1-RA2-01 was fixed (local-header name
 * differential, B1-RA2-01) sent to the tracker worker while main's event loop is blocked, so the RSS
 * watchdog cannot sample. Prints one JSON line; the parent checks the exit code / signal.
 * argv: <memoryMb> <blockMs>
 */
import { createExcelHost } from '../../../src/main/tracker/excel-host';
import { newWorkbook } from '../../../src/main/tracker/workbook';
import { checkZipBomb } from '../../../src/main/tracker/zip-guard';
import { entriesOf, rawZip } from './raw-zip';

const memoryMb = Number(process.argv[2] ?? 128);
const blockMs = Number(process.argv[3] ?? 0);
const base = await entriesOf(Buffer.from(await newWorkbook(new Date()).xlsx.writeBuffer()));
const zip = rawZip(
  base.map((e) =>
    e.name === 'xl/worksheets/sheet1.xml'
      ? {
          ...e,
          name: 'docProps/custom.xml',
          localName: 'xl/worksheets/sheet1.xml',
          data: e.data.toString().replace('</sheetData>', '</sheetData><mergeCells count="1"><mergeCell ref="A1:XFD1048576"/></mergeCells>'),
        }
      : e,
  ),
);
const guard = await checkZipBomb(zip);
const host = createExcelHost({ memoryMb, timeoutMs: 60_000 });
const started = Date.now();
const run = host.run({ op: 'read', data: new Uint8Array(zip) }).then(
  () => 'resolved',
  (e: unknown) => String(e),
);
if (blockMs > 0) {
  // Main busy with synchronous work (a big parse, a sync fs call): the 20 ms watchdog can't run.
  setTimeout(() => {
    const until = Date.now() + blockMs;
    while (Date.now() < until);
  }, 50);
}
const result = await run;
console.log(JSON.stringify({ guard, result, ms: Date.now() - started, rssMb: Math.round(process.memoryUsage.rss() / 1e6) }));
await host.close();
