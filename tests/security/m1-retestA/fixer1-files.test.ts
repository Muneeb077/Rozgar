/**
 * M1 retest A — Fixer 1 round 1, files: Tracker.xlsx zip-bomb guard (B1-B06), symlinked tracker
 * (B1-B07) and `readTextFileCapped` special files (B1-A06).
 *
 * The B1-B06 bypass tests only call `checkZipBomb` (or use tiny limits): they never hand a real bomb
 * to ExcelJS, so they stay cheap while the bug is open.
 */
import JSZip from 'jszip';
import { execFileSync } from 'node:child_process';
import { linkSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectElapsedWithin } from '../../helpers/perf';
import { readTextFileCapped } from '../../../src/main/ingest';
import { newWorkbook } from '../../../src/main/tracker/workbook';
import { checkZipBomb, DEFAULT_ZIP_LIMITS } from '../../../src/main/tracker/zip-guard';
import { NOW, row, service, trackerFolder } from '../../unit/tracker/helpers';

let t: ReturnType<typeof trackerFolder>;
beforeEach(() => {
  t = trackerFolder('rozgar-rta-files-');
});
afterEach(() => t.cleanup());

async function workbookBytes(): Promise<Buffer> {
  return Buffer.from(await newWorkbook(NOW).xlsx.writeBuffer());
}

/** A real tracker workbook with `edit` applied to its zip, re-deflated. */
async function tracker(edit: (zip: JSZip) => Promise<void> | void): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await workbookBytes());
  await edit(zip);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
}

/** Worksheet XML with `cells` numeric cells, 10 per row. */
function sheetXml(cells: number): string {
  const rows: string[] = [];
  for (let r = 1; r <= Math.ceil(cells / 10); r++) {
    let cs = '';
    for (let c = 0; c < 10 && (r - 1) * 10 + c < cells; c++) cs += `<c r="${String.fromCharCode(65 + c)}${r}"><v>${r * 10 + c}</v></c>`;
    rows.push(`<row r="${r}">${cs}</row>`);
  }
  return `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.join('')}</sheetData></worksheet>`;
}

const small = { ...DEFAULT_ZIP_LIMITS, maxRows: 50, maxCells: 500 };

// ---------------------------------------------------------------------------------------------
describe('B1-B06 retest: zip-bomb guard', () => {
  it('baseline: the guard counts xl/worksheets/sheet1.xml', async () => {
    const zip = await tracker((z) => void z.file('xl/worksheets/sheet1.xml', sheetXml(1000)));
    expect(await checkZipBomb(zip, small)).toEqual({ ok: false, reason: 'too_large' });
  });

  // ExcelJS strips one leading `/` and matches worksheets with the *unanchored*
  // /xl\/worksheets\/sheet(\d+)[.]xml/ — so these names are parsed as worksheets, while the guard's
  // anchored /^xl\/worksheets\/[^/]+\.xml$/ does not count their rows/cells.
  // Measured: a 20 MB file named `/xl/worksheets/sheet1.xml` with 3 M cells passes the guard and costs
  // ExcelJS 1.6 GB heap / 2.4 GB RSS and 5.5 s.
  it.each([
    ['leading slash', '/xl/worksheets/sheet1.xml'],
    ['extra directory prefix', 'evil/xl/worksheets/sheet1.xml'],
    ['suffix after .xml', 'xl/worksheets/sheet1.xml.bak'],
  ])('B1-B06 (reopened): a worksheet entry named with a %s is counted', async (_l, name) => {
    const zip = await tracker((z) => {
      z.remove('xl/worksheets/sheet1.xml');
      z.file(name, sheetXml(1000));
    });
    // ExcelJS does parse it as worksheet 1.
    const parsed = Object.keys((await JSZip.loadAsync(zip)).files).find((n) => /xl\/worksheets\/sheet(\d+)[.]xml/.test(n.replace(/^\//, '')));
    expect(parsed).toBe(name);
    expect(await checkZipBomb(zip, small)).toEqual({ ok: false, reason: 'too_large' });
  });

  // JSZip (inside ExcelJS) reads central-directory records until the signature stops matching and
  // ignores a too-small EOCD entry count; the guard trusts the count. An entry left out of the count
  // is never inflated by the guard, so it bypasses every cap (total, ratio, cells): here a 64 MiB
  // deflate bomb (any size up to the 50 MB on-disk cap x ~1000 works the same).
  it('B1-B06 (reopened): an EOCD that under-counts entries does not hide one from the guard', async () => {
    const zip = await tracker((z) => void z.file('xl/media/zeros.bin', Buffer.alloc(64 * 1024 * 1024)));
    const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const n = zip.readUInt16LE(eocd + 10);
    zip.writeUInt16LE(n - 1, eocd + 8);
    zip.writeUInt16LE(n - 1, eocd + 10);
    expect(zip.length).toBeLessThan(2 * 1024 * 1024);
    // JSZip still sees the hidden entry.
    expect(Object.keys((await JSZip.loadAsync(zip)).files)).toContain('xl/media/zeros.bin');
    expect(await checkZipBomb(zip)).toEqual({ ok: false, reason: 'too_large' });
  }, 30_000);

  // A 7 KB workbook with one `<mergeCell ref="A2:ZZ20000"/>` passes the guard (it has no cells) and
  // ExcelJS materializes every merged cell: readStatuses took 5.9 s and 3.4 GB RSS here. `A1:XFD1048576`
  // (17 billion cells) is an uncatchable out-of-memory crash of the main process.
  it('B1-B06 (reopened): a mergeCells range over the cell cap is refused', async () => {
    const zip = await tracker(async (z) => {
      const xml = await z.file('xl/worksheets/sheet1.xml')!.async('string');
      z.file('xl/worksheets/sheet1.xml', xml.replace('</sheetData>', '</sheetData><mergeCells count="1"><mergeCell ref="A1:XFD1048576"/></mergeCells>'));
    });
    expect(zip.length).toBeLessThan(16 * 1024);
    expect(await checkZipBomb(zip)).toEqual({ ok: false, reason: 'too_large' });
  });

  // Cells far to the right (`XFD<n>`) make ExcelJS walk dense 16,384-column rows: 3,000 such cells
  // took 3 s in readStatuses; the 50,000 rows the guard allows would take ~50 s.
  it('B1-B06 (reopened): far-right cell references count by the columns they span', async () => {
    const zip = await tracker((z) => {
      let rows = '';
      for (let r = 2; r < 3000; r++) rows += `<row r="${r}"><c r="XFD${r}"><v>1</v></c></row>`;
      z.file('xl/worksheets/sheet1.xml', sheetXml(0).replace('<sheetData></sheetData>', `<sheetData>${rows}</sheetData>`));
    });
    expect(await checkZipBomb(zip)).toEqual({ ok: false, reason: 'too_large' });
  });

  // No cap on shared strings: 4 M short strings (21 MB file, ratio ~5x) pass and cost ~390 MB heap,
  // 1 GB RSS, 2.9 s. They are not cells, so `maxCells` does not apply.
  it('B1-B06 (reopened): xl/sharedStrings.xml with more strings than maxCells is refused', async () => {
    const zip = await tracker((z) => {
      const parts: string[] = [];
      for (let i = 0; i < 1000; i++) parts.push(`<si><t>${i.toString(36)}</t></si>`);
      z.file('xl/sharedStrings.xml', `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${parts.join('')}</sst>`);
    });
    // (Fixer 6: `small` spreads the default 500 k string cap, so set it to the cell cap explicitly; this
    // used to pass only because the tracker's 1,000-cell Status dropdown exceeded maxCells = 500.)
    expect(await checkZipBomb(zip, { ...small, maxSharedStrings: small.maxCells })).toEqual({ ok: false, reason: 'too_large' });
  });

  it('many small entries under the ratio threshold still hit the total cap', async () => {
    // B1-05: same shape at a tenth of the size (12 x 1 MiB entries against a 10 MiB total cap, ratio
    // rule untouched) so the fixture builds in well under 1 s even under load.
    const limits = { ...DEFAULT_ZIP_LIMITS, maxTotalBytes: 10 * 1024 * 1024 };
    const zip = await tracker((z) => {
      for (let i = 0; i < 12; i++) z.file(`xl/media/m${i}.bin`, Buffer.alloc(1024 * 1024 - 1));
    });
    expect(zip.length).toBeLessThan(1024 * 1024);
    expect(await checkZipBomb(zip, limits)).toEqual({ ok: false, reason: 'too_large' });
    // Control: the same archive is within a cap it does not exceed.
    expect(await checkZipBomb(zip, { ...limits, maxTotalBytes: 20 * 1024 * 1024 })).toEqual({ ok: true });
  });

  it('ZIP64 markers and prepended junk are refused, never handed to ExcelJS', async () => {
    const zip = await tracker(() => undefined);
    const z64 = Buffer.from(zip);
    const eocd = z64.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    z64.writeUInt32LE(0xffffffff, eocd + 16);
    expect((await checkZipBomb(z64)).ok).toBe(false);
    const prefixed = Buffer.concat([Buffer.alloc(4096, 0x41), zip]);
    expect((await checkZipBomb(prefixed)).ok).toBe(false);
  });

  it('billion-laughs entity expansion in a worksheet is harmless', async () => {
    const lol = `<?xml version="1.0"?><!DOCTYPE l [<!ENTITY a "aaaaaaaaaa">${Array.from({ length: 9 }, (_, i) => `<!ENTITY ${'b'.repeat(i + 1)} "${`&${i === 0 ? 'a' : 'b'.repeat(i)};`.repeat(10)}">`).join('')}]><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>&bbbbbbbbb;</t></is></c></row></sheetData></worksheet>`;
    writeFileSync(t.file, await tracker((z) => void z.file('xl/worksheets/sheet1.xml', lol)));
    const { svc } = service(t.dir);
    const started = performance.now();
    await svc.readStatuses();
    expectElapsedWithin(started, 2000);
  });
});

// ---------------------------------------------------------------------------------------------
describe.skipIf(process.platform === 'win32')('B1-B07 retest: links', () => {
  it('a symlink planted at the backup name is not followed (bytes go nowhere else)', async () => {
    const outside = join(t.dir, 'outside');
    mkdirSync(outside);
    const victim = join(outside, 'victim.txt');
    writeFileSync(victim, 'keep me');
    writeFileSync(t.file, 'not a zip');
    const day = `${NOW.getFullYear()}-${String(NOW.getMonth() + 1).padStart(2, '0')}-${String(NOW.getDate()).padStart(2, '0')}`;
    symlinkSync(victim, join(t.dir, `Tracker.backup-${day}.xlsx`));
    const { svc } = service(t.dir);
    const r = await svc.readStatuses();
    expect(r).toMatchObject({ ok: false });
    expect(readFileSync(victim, 'utf8')).toBe('keep me');
  });

  it('a symlinked Tracker.numbers next to the tracker does not break or leak', async () => {
    writeFileSync(t.file, await workbookBytes());
    symlinkSync('/etc/hosts', join(t.dir, 'Tracker.numbers'));
    const { svc } = service(t.dir);
    await svc.readStatuses();
    expect(readdirSync(t.dir).filter((f) => f.startsWith('Tracker.backup'))).toEqual([]);
  });

  // Same leak as B1-B07 with a hard link: lstat sees a regular file (nlink 2), parsing fails, and the
  // target's bytes are written to Tracker.backup-<date>.xlsx in the (possibly cloud-synced) folder.
  it('B1-RA06: a hard-linked Tracker.xlsx is not copied into a backup', async () => {
    const secret = join(t.dir, '..', `rta-secret-${process.pid}-${Date.now()}`);
    writeFileSync(secret, '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n');
    try {
      linkSync(secret, t.file);
      const { svc } = service(t.dir);
      await svc.appendApplied(row({ rozgarId: 'RZ-1' }));
      const backups = readdirSync(t.dir).filter((f) => f.startsWith('Tracker.backup'));
      const leaked = backups.some((f) => readFileSync(join(t.dir, f), 'utf8').includes('PRIVATE KEY'));
      expect(leaked).toBe(false);
    } finally {
      execFileSync('rm', ['-f', secret]);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe.skipIf(process.platform === 'win32')('B1-A06 retest: special files', () => {
  it('a symlink to a FIFO is refused promptly', async () => {
    const fifo = join(t.dir, 'pipe');
    execFileSync('mkfifo', [fifo]);
    symlinkSync(fifo, join(t.dir, 'link.md'));
    await expect(readTextFileCapped(join(t.dir, 'link.md'))).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('a Unix socket named .txt is refused', async () => {
    const sock = join(t.dir, 's.txt');
    const server = createServer();
    await new Promise<void>((r) => server.listen(sock, r));
    try {
      await expect(readTextFileCapped(sock)).rejects.toMatchObject({ code: 'unsupported' });
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('/dev/stdin and /dev/tty-like character devices are refused', async () => {
    symlinkSync('/dev/null', join(t.dir, 'null.txt'));
    await expect(readTextFileCapped(join(t.dir, 'null.txt'))).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('a regular file still reads normally (O_NONBLOCK does not truncate)', async () => {
    const p = join(t.dir, 'ok.md');
    const body = 'x'.repeat(900_000);
    writeFileSync(p, body);
    const r = await readTextFileCapped(p);
    expect(r.bytes.length).toBe(body.length);
  });
});
