/**
 * A tiny raw ZIP writer for guard / JSZip differential tests: every entry can carry a different name in
 * its local header and its central-directory record, its own extra fields, flags and method.
 */
import JSZip from 'jszip';
import { crc32, deflateRawSync } from 'node:zlib';

export interface RawEntry {
  /** Name in the central directory (what the guard reads). */
  name: string;
  /** Name in the local file header (what JSZip reads); defaults to `name`. */
  localName?: string;
  data: Buffer | string;
  /** 0 = store, 8 = deflate (default). */
  method?: 0 | 8;
  flags?: number;
  centralExtra?: Buffer;
  localExtra?: Buffer;
  /** Append a data descriptor (sets flag bit 3 and zeroes the local sizes). */
  dataDescriptor?: boolean;
}

export function rawZip(entries: RawEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, 'utf8');
    const method = e.method ?? 8;
    const body = method === 8 ? deflateRawSync(raw, { level: 9 }) : raw;
    const crc = crc32(raw);
    const flags = (e.flags ?? 0) | (e.dataDescriptor ? 0x8 : 0);
    const cname = Buffer.from(e.name, 'utf8');
    const lname = Buffer.from(e.localName ?? e.name, 'utf8');
    const lextra = e.localExtra ?? Buffer.alloc(0);
    const cextra = e.centralExtra ?? Buffer.alloc(0);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(e.dataDescriptor ? 0 : crc, 14);
    lh.writeUInt32LE(e.dataDescriptor ? 0 : body.length, 18);
    lh.writeUInt32LE(e.dataDescriptor ? 0 : raw.length, 22);
    lh.writeUInt16LE(lname.length, 26);
    lh.writeUInt16LE(lextra.length, 28);
    const parts = [lh, lname, lextra, body];
    if (e.dataDescriptor) {
      const dd = Buffer.alloc(16);
      dd.writeUInt32LE(0x08074b50, 0);
      dd.writeUInt32LE(crc, 4);
      dd.writeUInt32LE(body.length, 8);
      dd.writeUInt32LE(raw.length, 12);
      parts.push(dd);
    }
    const local = Buffer.concat(parts);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(cname.length, 28);
    ch.writeUInt16LE(cextra.length, 30);
    ch.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([ch, cname, cextra]));
    locals.push(local);
    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

/** Every entry of an existing zip (e.g. a workbook ExcelJS wrote) as RawEntry data, in order. */
export async function entriesOf(zip: Buffer): Promise<RawEntry[]> {
  const z = await JSZip.loadAsync(zip);
  const out: RawEntry[] = [];
  for (const [name, f] of Object.entries(z.files)) {
    if (f.dir) continue;
    out.push({ name, data: await f.async('nodebuffer') });
  }
  return out;
}
