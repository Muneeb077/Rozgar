/**
 * M1 fix round 1 — Tracker.xlsx zip-bomb guard (B1-B06) and symlink refusal (B1-B07).
 */
import JSZip from 'jszip';
import { readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadAdjustedMsAsync } from '../../helpers/perf';
import { DEFAULT_MAX_TRACKER_BYTES } from '../../../src/main/tracker/service';
import { newWorkbook } from '../../../src/main/tracker/workbook';
import { checkZipBomb, DEFAULT_ZIP_LIMITS } from '../../../src/main/tracker/zip-guard';
import { row, service, trackerFolder } from '../../unit/tracker/helpers';

let t: ReturnType<typeof trackerFolder>;
beforeEach(() => {
  t = trackerFolder('rozgar-fix1-zip-');
});
afterEach(() => t.cleanup());

async function workbookBytes(): Promise<Buffer> {
  return Buffer.from(await newWorkbook(new Date()).xlsx.writeBuffer());
}

async function zipOf(files: Record<string, string | Buffer>, compression: 'DEFLATE' | 'STORE' = 'DEFLATE'): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) zip.file(name, content);
  return zip.generateAsync({ type: 'nodebuffer', compression, compressionOptions: { level: 9 } });
}

/** Overwrites every central-directory "uncompressed size" with 1 (a lying header). */
function lieAboutSizes(zip: Buffer): Buffer {
  const out = Buffer.from(zip);
  for (let i = 0; i + 46 <= out.length; i++) {
    if (out.readUInt32LE(i) === 0x02014b50) out.writeUInt32LE(1, i + 24);
  }
  return out;
}

async function timed<T>(fn: () => Promise<T>): Promise<{ ms: number; value: T }> {
  let value!: T;
  const ms = await loadAdjustedMsAsync(async () => {
    value = await fn();
  });
  return { ms, value };
}

describe('B1-B06: checkZipBomb', () => {
  it('accepts a real workbook and a tracker the service wrote', async () => {
    expect(await checkZipBomb(await workbookBytes())).toEqual({ ok: true });
    const { svc } = service(t.dir);
    for (let i = 1; i <= 30; i++) expect(await svc.appendApplied(row({ rozgarId: `RZ-${i}`, jobDescription: 'x'.repeat(5000) }))).toMatchObject({ ok: true });
    const r = await svc.readStatuses();
    expect(r.ok).toBe(true);
    // Explicit timeout (B1-05): heavy fixture, ~1-3 s idle, over Vitest's 5 s default under full parallel load.
  }, 30_000);

  it('refuses an entry that inflates more than 100x (even when the directory lies about sizes)', async () => {
    const bomb = await zipOf({ 'xl/worksheets/sheet1.xml': Buffer.alloc(8 * 1024 * 1024) });
    expect(await checkZipBomb(bomb)).toEqual({ ok: false, reason: 'too_large' });
    expect(await checkZipBomb(lieAboutSizes(bomb))).toEqual({ ok: false, reason: 'too_large' });
  });

  it('refuses archives over the total-size and entry-count caps', async () => {
    const small = { ...DEFAULT_ZIP_LIMITS, maxTotalBytes: 64 * 1024 };
    const big = await zipOf({ 'a.xml': 'x'.repeat(40_000), 'b.xml': 'y'.repeat(40_000) });
    expect(await checkZipBomb(big, small)).toEqual({ ok: false, reason: 'too_large' });
    const many = await zipOf(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}.xml`, 'x'])));
    expect(await checkZipBomb(many, { ...DEFAULT_ZIP_LIMITS, maxEntries: 20 })).toEqual({ ok: false, reason: 'too_large' });
  });

  it('refuses worksheets with too many rows or cells (stored or deflated)', async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"/><c r="B${i + 1}"/></row>`).join('');
    const xml = `<worksheet><cols><col min="1"/></cols><sheetData>${rows}</sheetData></worksheet>`;
    for (const mode of ['DEFLATE', 'STORE'] as const) {
      const zip = await zipOf({ 'xl/worksheets/sheet1.xml': xml }, mode);
      expect(await checkZipBomb(zip)).toEqual({ ok: true });
      expect(await checkZipBomb(zip, { ...DEFAULT_ZIP_LIMITS, maxRows: 1999 })).toEqual({ ok: false, reason: 'too_large' });
      expect(await checkZipBomb(zip, { ...DEFAULT_ZIP_LIMITS, maxCells: 3999 })).toEqual({ ok: false, reason: 'too_large' });
      expect(await checkZipBomb(zip, { ...DEFAULT_ZIP_LIMITS, maxRows: 2000, maxCells: 4000 })).toEqual({ ok: true });
    }
  });

  it('reports garbage, truncated and encrypted archives as corrupt (never parsed further)', async () => {
    expect(await checkZipBomb(Buffer.from('not a zip at all, just text'))).toEqual({ ok: false, reason: 'corrupt' });
    const wb = await workbookBytes();
    expect(await checkZipBomb(wb.subarray(0, wb.length - 30))).toEqual({ ok: false, reason: 'corrupt' });
    const enc = Buffer.from(wb);
    for (let i = 0; i + 46 <= enc.length; i++) if (enc.readUInt32LE(i) === 0x02014b50) enc.writeUInt16LE(enc.readUInt16LE(i + 8) | 1, i + 8);
    expect(await checkZipBomb(enc)).toEqual({ ok: false, reason: 'corrupt' });
  });

  it('a deflate bomb at the 50 MB on-disk cap is refused in under 200 ms', async () => {
    // ~50 MB of DEFLATE data that would inflate to ~50 GB.
    const block = await zipOf({ 'xl/worksheets/sheet1.xml': Buffer.alloc(64 * 1024 * 1024) });
    expect(block.length).toBeLessThan(DEFAULT_MAX_TRACKER_BYTES);
    const { ms, value } = await timed(() => checkZipBomb(block));
    expect(value).toEqual({ ok: false, reason: 'too_large' });
    expect(ms).toBeLessThan(200);
    // Explicit timeout (B1-05): heavy fixture, ~1-3 s idle, over Vitest's 5 s default under full parallel load.
  }, 30_000);

  it('a stored archive at the 50 MB on-disk cap is checked in under 200 ms', async () => {
    const zip = await zipOf({ 'xl/media/big.bin': Buffer.alloc(DEFAULT_MAX_TRACKER_BYTES - 1024 * 1024, 0x61) }, 'STORE');
    const { ms, value } = await timed(() => checkZipBomb(zip));
    expect(value).toEqual({ ok: true });
    expect(ms).toBeLessThan(200);
    // Explicit timeout (B1-05): heavy fixture, ~1-3 s idle, over Vitest's 5 s default under full parallel load.
  }, 30_000);

  it('the service refuses a bomb as too_large and writes no backup', async () => {
    writeFileSync(t.file, await zipOf({ 'xl/worksheets/sheet1.xml': Buffer.alloc(8 * 1024 * 1024) }));
    const { svc } = service(t.dir);
    expect(await svc.readStatuses()).toMatchObject({ ok: false, reason: 'too_large' });
    expect(await svc.appendApplied(row({ rozgarId: 'RZ-1' }))).toMatchObject({ ok: false, reason: 'too_large' });
    expect(readdirSync(t.dir).filter((f) => f.startsWith('Tracker.backup'))).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('B1-B07: symlinked Tracker.xlsx', () => {
  it('is refused for read, append and ensure, without touching the link or its target', async () => {
    const target = join(t.dir, 'elsewhere.xlsx');
    writeFileSync(target, await workbookBytes());
    symlinkSync(target, t.file);
    const { svc } = service(t.dir);
    for (const r of [await svc.readStatuses(), await svc.appendApplied(row({ rozgarId: 'RZ-1' })), await svc.ensureWorkbook()]) {
      expect(r).toMatchObject({ ok: false, reason: 'io_error' });
      if (!r.ok) expect(r.message).toContain('link');
    }
    expect(readdirSync(t.dir).sort()).toEqual(['Tracker.xlsx', 'elsewhere.xlsx']);
  });

  it('a dangling link is refused, not replaced', async () => {
    symlinkSync(join(t.dir, 'missing.xlsx'), t.file);
    const { svc } = service(t.dir);
    expect(await svc.appendApplied(row({ rozgarId: 'RZ-1' }))).toMatchObject({ ok: false, reason: 'io_error' });
    expect(readdirSync(t.dir)).toEqual(['Tracker.xlsx']);
  });

  it('a linked tracker folder still works', async () => {
    const link = `${t.dir}-link`;
    symlinkSync(t.dir, link);
    try {
      const { svc } = service(link);
      expect(await svc.appendApplied(row({ rozgarId: 'RZ-1' }))).toMatchObject({ ok: true });
    } finally {
      rmSync(link, { force: true });
    }
  });
});
