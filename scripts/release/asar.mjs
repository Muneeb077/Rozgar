#!/usr/bin/env node
/**
 * A small, dependency-free reader for Electron's asar archives (release checks only; the app never
 * uses it). Format: a Chromium pickle with the header size, then a pickle with the JSON header
 * string, then the file data. Files marked `unpacked` live in `app.asar.unpacked/`.
 *
 *   node scripts/release/asar.mjs list <app.asar>              JSON: [{ path, size, unpacked }]
 *   node scripts/release/asar.mjs extract <app.asar> <dest>    copies every file (unpacked ones too)
 */
import { closeSync, copyFileSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Reads the JSON header and where the file data starts. */
export function readAsarHeader(file) {
  const fd = openSync(file, 'r');
  try {
    const sizeBuf = Buffer.alloc(8);
    if (readSync(fd, sizeBuf, 0, 8, 0) !== 8) throw new Error(`${file}: not an asar archive`);
    // Pickle 1: [payload size = 4][header pickle size].
    const headerPickleSize = sizeBuf.readUInt32LE(4);
    if (headerPickleSize < 8 || headerPickleSize > 256 * 1024 * 1024) throw new Error(`${file}: bad asar header size`);
    const headerBuf = Buffer.alloc(headerPickleSize);
    readSync(fd, headerBuf, 0, headerPickleSize, 8);
    // Pickle 2: [payload size][string length][string].
    const len = headerBuf.readUInt32LE(4);
    const json = headerBuf.subarray(8, 8 + len).toString('utf8');
    return { header: JSON.parse(json), dataOffset: 8 + headerPickleSize };
  } finally {
    closeSync(fd);
  }
}

/** Every file in the archive: `{ path, size, unpacked, offset }` (posix paths, no leading slash). */
export function listAsar(file) {
  const { header } = readAsarHeader(file);
  const out = [];
  const walk = (node, prefix) => {
    for (const [name, entry] of Object.entries(node.files ?? {})) {
      const p = prefix ? `${prefix}/${name}` : name;
      if (entry.files) walk(entry, p);
      else if (entry.link === undefined) out.push({ path: p, size: entry.size ?? 0, unpacked: entry.unpacked === true, offset: entry.offset === undefined ? null : Number(entry.offset) });
    }
  };
  walk(header, '');
  return out;
}

/** Parsed headers by archive path + size + mtime (reading many entries parses the header once). */
const indexes = new Map();
function indexOf(file) {
  const st = statSync(file);
  const key = `${path.resolve(file)}\0${st.size}\0${st.mtimeMs}`;
  let idx = indexes.get(key);
  if (!idx) {
    idx = { entries: new Map(listAsar(file).map((e) => [e.path, e])), dataOffset: readAsarHeader(file).dataOffset };
    indexes.set(key, idx);
  }
  return idx;
}

/** The bytes of one archive entry (`path` as {@link listAsar} prints it), unpacked ones too. */
export function readAsarFile(file, entryPath) {
  const { entries, dataOffset } = indexOf(file);
  const entry = entries.get(entryPath);
  if (!entry) throw new Error(`${entryPath}: not in ${file}`);
  if (entry.unpacked) return readFileSync(path.join(`${file}.unpacked`, ...entry.path.split('/')));
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(entry.size);
    if (entry.size > 0) readSync(fd, buf, 0, entry.size, dataOffset + entry.offset);
    return buf;
  } finally {
    closeSync(fd);
  }
}

/** Writes every file of the archive (and its `.unpacked` twins) below `dest`. */
export function extractAsar(file, dest) {
  const { dataOffset } = readAsarHeader(file);
  const fd = openSync(file, 'r');
  try {
    for (const f of listAsar(file)) {
      const target = path.join(dest, ...f.path.split('/'));
      if (!path.resolve(target).startsWith(path.resolve(dest) + path.sep)) throw new Error(`asar entry escapes the destination: ${f.path}`);
      mkdirSync(path.dirname(target), { recursive: true });
      if (f.unpacked) {
        copyFileSync(path.join(`${file}.unpacked`, ...f.path.split('/')), target);
      } else {
        const buf = Buffer.alloc(f.size);
        if (f.size > 0) readSync(fd, buf, 0, f.size, dataOffset + f.offset);
        writeFileSync(target, buf);
      }
    }
  } finally {
    closeSync(fd);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [cmd, archive, dest] = process.argv.slice(2);
  if (cmd === 'list' && archive) {
    process.stdout.write(`${JSON.stringify(listAsar(archive))}\n`);
  } else if (cmd === 'extract' && archive && dest) {
    extractAsar(archive, dest);
  } else {
    console.error('usage: asar.mjs list <app.asar> | extract <app.asar> <dest>');
    process.exit(2);
  }
}
