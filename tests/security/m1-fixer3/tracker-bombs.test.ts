/**
 * M1 fix round 2 — B1-B06 (reopened, High): every Tracker.xlsx bypass from retest A ends in a typed
 * failure with the main process alive, through both layers:
 *
 * 1. the zip guard (default limits) refuses it before ExcelJS sees it;
 * 2. with the guard's limits switched off, ExcelJS runs in the resource-limited worker, which dies of
 *    out-of-memory / timeout instead of main, and the service reports `too_large`.
 *
 * After every refusal the same service still appends and reads a normal tracker (main is alive and
 * the worker is replaced).
 */
import JSZip from 'jszip';
import { readdirSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createExcelHost, ExcelWorkerError } from '../../../src/main/tracker/excel-host';
import { newWorkbook } from '../../../src/main/tracker/workbook';
import { checkZipBomb, type ZipLimits } from '../../../src/main/tracker/zip-guard';
import { NOW, row, service, trackerFolder } from '../../unit/tracker/helpers';

let t: ReturnType<typeof trackerFolder>;
beforeEach(() => {
  t = trackerFolder('rozgar-fix3-bomb-');
});
afterEach(() => t.cleanup());

/** Layer 1 switched off: only structural refusals (names, EOCD) remain. */
const MAX = Number.MAX_SAFE_INTEGER;
const NO_LIMITS: ZipLimits = {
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
/** A small worker so the bombs die quickly. */
const SMALL_WORKER = { memoryMb: 160, timeoutMs: 8_000, idleMs: 1_000 };

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

async function tracker(edit: (zip: JSZip) => Promise<void> | void): Promise<Buffer> {
  const zip = await JSZip.loadAsync(Buffer.from(await newWorkbook(NOW).xlsx.writeBuffer()));
  await edit(zip);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

async function sheetWith(zip: JSZip, inject: (xml: string) => string): Promise<void> {
  const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  zip.file('xl/worksheets/sheet1.xml', inject(xml));
}

/** Worksheet XML with `cells` inline-number cells, 10 per row. */
function bigSheet(cells: number): string {
  const rows: string[] = [];
  for (let r = 1; r <= Math.ceil(cells / 10); r++) {
    let cs = '';
    for (let c = 0; c < 10; c++) cs += `<c r="${String.fromCharCode(65 + c)}${r}"><v>${c}</v></c>`;
    rows.push(`<row r="${r}">${cs}</row>`);
  }
  return `<?xml version="1.0"?><worksheet xmlns="${NS}"><sheetData>${rows.join('')}</sheetData></worksheet>`;
}

/** Shrinks the EOCD entry count by one, hiding the last central-directory record from a naive reader. */
function underCountEocd(zip: Buffer): Buffer {
  const out = Buffer.from(zip);
  const eocd = out.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const n = out.readUInt16LE(eocd + 10);
  out.writeUInt16LE(n - 1, eocd + 8);
  out.writeUInt16LE(n - 1, eocd + 10);
  return out;
}

const FULL_SHEET = 'A1:XFD1048576';

interface Bomb {
  name: string;
  build: () => Promise<Buffer>;
  /** Limit-based: the service with the guard switched off reaches the worker. */
  viaWorker: boolean;
  /**
   * Worker budget for the layer-2 service test (default SMALL_WORKER). B1-07: 3 M short strings sit
   * close to what a 160 MB budget (320 MB V8 heap) can hold, so ExcelJS sometimes finished; at 96 MB
   * (192 MB heap) it never can.
   */
  workerMemoryMb?: number;
}

/** Builds each bomb once per file (they are big). */
function once(build: () => Promise<Buffer>): () => Promise<Buffer> {
  let p: Promise<Buffer> | null = null;
  return () => (p ??= build());
}

const BOMBS: Bomb[] = (<Bomb[]>[
  ...['/xl/worksheets/sheet1.xml', 'evil/xl/worksheets/sheet1.xml', 'xl/worksheets/sheet1.xml.bak'].map((name) => ({
    name: `(1) worksheet entry named ${name}`,
    build: () =>
      tracker((z) => {
        z.remove('xl/worksheets/sheet1.xml');
        z.file(name, bigSheet(800_000));
      }),
    viaWorker: false,
  })),
  {
    name: '(2) EOCD that under-counts entries (hidden worksheet)',
    build: async () => underCountEocd(await tracker((z) => void z.file('xl/worksheets/sheet9.xml', bigSheet(800_000)))),
    viaWorker: false,
  },
  {
    name: '(3) <mergeCell> over the whole sheet',
    build: () => tracker((z) => sheetWith(z, (x) => x.replace('</sheetData>', `</sheetData><mergeCells count="1"><mergeCell ref="${FULL_SHEET}"/></mergeCells>`))),
    viaWorker: true,
  },
  {
    name: '(4) far-right cell references (XFD<n>)',
    build: () =>
      tracker((z) =>
        sheetWith(z, (x) => {
          let rows = '';
          for (let r = 2; r < 50_000; r++) rows += `<row r="${r}"><c r="XFD${r}"><v>1</v></c></row>`;
          return x.replace(/<sheetData>[\s\S]*<\/sheetData>|<sheetData\/>/, `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Rozgar ID</t></is></c></row>${rows}</sheetData>`);
        }),
      ),
    viaWorker: true,
  },
  {
    name: '(5) 3 M shared strings',
    build: () =>
      tracker((z) => {
        const parts: string[] = [];
        for (let i = 0; i < 3_000_000; i++) parts.push(`<si><t>${i.toString(36)}</t></si>`);
        z.file('xl/sharedStrings.xml', `<?xml version="1.0"?><sst xmlns="${NS}">${parts.join('')}</sst>`);
      }),
    viaWorker: true,
    workerMemoryMb: 96,
  },
  {
    name: 'defined name over the whole sheet (materialized cell by cell)',
    build: () =>
      tracker(async (z) => {
        const xml = await z.file('xl/workbook.xml')!.async('string');
        const dn = `<definedNames><definedName name="all">Tracker!$A$1:$XFD$1048576</definedName></definedNames>`;
        z.file('xl/workbook.xml', xml.includes('<definedNames>') ? xml.replace('<definedNames>', dn.replace('</definedNames>', '')) : xml.replace('</sheets>', `</sheets>${dn}`));
      }),
    viaWorker: true,
  },
  {
    name: 'data validation over the whole sheet (expanded per cell)',
    build: () =>
      tracker((z) =>
        sheetWith(z, (x) =>
          x.replace(/<dataValidations count="\d+">/, `<dataValidations count="2"><dataValidation type="list" allowBlank="1" sqref="${FULL_SHEET}"><formula1>"a,b"</formula1></dataValidation>`),
        ),
      ),
    viaWorker: true,
  },
]).map((b) => ({ ...b, build: once(b.build) }));

async function stillWorks(svc: ReturnType<typeof service>['svc'], dir: string): Promise<void> {
  for (const f of readdirSync(dir)) if (f === 'Tracker.xlsx') writeFileSync(`${dir}/${f}`, Buffer.from(await newWorkbook(NOW).xlsx.writeBuffer()));
  const r = row({ rozgarId: 'RZ-777' });
  expect(await svc.appendApplied(r)).toMatchObject({ ok: true });
  const read = await svc.readStatuses();
  expect(read.ok && read.value.statuses.get('RZ-777')).toBe('Applied');
}

describe('B1-B06 layer 1: the guard refuses every bypass with a typed result', () => {
  it.each(BOMBS.map((b) => [b.name, b] as const))('%s', async (_n, bomb) => {
    const data = await bomb.build();
    const check = await checkZipBomb(data);
    expect(check.ok).toBe(false);
    writeFileSync(t.file, data);
    const { svc } = service(t.dir, { excelWorker: SMALL_WORKER });
    const read = await svc.readStatuses();
    const append = await svc.appendApplied(row());
    for (const r of [read, append]) {
      expect(r.ok).toBe(false);
      if (!r.ok) expect(['too_large', 'corrupt']).toContain(r.reason);
    }
    await stillWorks(svc, t.dir);
  }, 60_000);
});

describe('B1-B06 layer 2: past the guard, the worker dies instead of main', () => {
  it.each(BOMBS.filter((b) => b.viaWorker).map((b) => [b.name, b] as const))('service, guard limits off: %s → too_large', async (_n, bomb) => {
    writeFileSync(t.file, await bomb.build());
    const { svc } = service(t.dir, { zipLimits: NO_LIMITS, excelWorker: { ...SMALL_WORKER, memoryMb: bomb.workerMemoryMb ?? SMALL_WORKER.memoryMb } });
    const before = process.memoryUsage().heapUsed;
    expect(await svc.readStatuses()).toMatchObject({ ok: false, reason: 'too_large' });
    expect(readdirSync(t.dir).filter((f) => f.startsWith('Tracker.backup'))).toEqual([]);
    // Main's own heap did not take the hit.
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(200 * 1024 * 1024);
    await stillWorks(svc, t.dir);
  }, 60_000);

  // The structural bypasses (names, EOCD) never reach ExcelJS through the service; hand them to the
  // worker directly to show it contains them too.
  it.each(BOMBS.filter((b) => !b.viaWorker).map((b) => [b.name, b] as const))('worker directly: %s → out_of_memory / timeout', async (_n, bomb) => {
    const host = createExcelHost({ ...SMALL_WORKER, memoryMb: 96 });
    try {
      const data = new Uint8Array(await bomb.build());
      const err = await host.run({ op: 'read', data }).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(ExcelWorkerError);
      expect(['out_of_memory', 'timeout']).toContain((err as ExcelWorkerError).kind);
      // The host replaces the dead worker.
      const ok = await host.run({ op: 'modify', data: null, nowMs: NOW.getTime(), mutation: { kind: 'ensure' } });
      expect(ok.status).toBe('ok');
    } finally {
      await host.close();
    }
  }, 60_000);

  it('a request over the timeout ends in `timeout`, and the next one works', async () => {
    const host = createExcelHost({ ...SMALL_WORKER, memoryMb: 2048, timeoutMs: 300 });
    try {
      const data = new Uint8Array(await BOMBS.find((b) => b.name.startsWith('(4)'))!.build());
      const err: unknown = await host.run({ op: 'read', data }).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(ExcelWorkerError);
      expect(['timeout', 'out_of_memory']).toContain((err as ExcelWorkerError).kind);
      const slow = createExcelHost({ ...SMALL_WORKER, timeoutMs: 20_000 });
      try {
        expect((await slow.run({ op: 'modify', data: null, nowMs: NOW.getTime(), mutation: { kind: 'ensure' } })).status).toBe('ok');
      } finally {
        await slow.close();
      }
    } finally {
      await host.close();
    }
  }, 60_000);

  it('a missing worker entry is an io_error, never a throw', async () => {
    writeFileSync(t.file, Buffer.from(await newWorkbook(NOW).xlsx.writeBuffer()));
    const { svc } = service(t.dir, { excelWorker: { entry: new URL('file:///nonexistent/rozgar/tracker-worker.js') } });
    expect(await svc.readStatuses()).toMatchObject({ ok: false, reason: 'io_error' });
  });
});
