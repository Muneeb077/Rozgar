/**
 * `data.export` (SECURITY §4.12, M3-0b): the user's own data in one `.zip` they can keep or move.
 *
 * Contents (format `rozgar-export`, version 1):
 * - `rozgar-export.json`: settings (no secrets exist in settings), the Profile (decrypted for the
 *   user), the content pool and master-resume layout, every application with its draft (tailored
 *   resume, letter, answers, grounding issues, missing skills) and its job, and the export's file list.
 * - `Tracker.xlsx`: a copy of the tracker, when there is one.
 * - `artifacts/<applicationId>/<file>`: the generated PDFs / letter text / resume `.tex` that are
 *   still on disk inside Rozgar's artifacts folder.
 *
 * Never included: API keys and passwords (keychain-wrapped secrets file), the Gmail OAuth token, the
 * database and field keys, the encrypted database file itself, logs, the Rozgar browser profile.
 * Nothing here reads those files: the export is built only from the typed sources passed in.
 *
 * The zip is written with the "stored" method (no compression), so the export is readable with any
 * unzip tool and a test can scan its raw bytes for secrets. Electron-free; main shows the dialog.
 */
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { crc32 } from 'node:zlib';
import type { Application, ContentItem, JobRecord, Profile, Settings } from '../../shared/contracts';
import type { StoredDraft } from '../applications/repo';
import type { StoredTemplate } from '../content/store';
import { TRACKER_FILE_NAME } from '../tracker/columns';

export const EXPORT_FORMAT = 'rozgar-export';
export const EXPORT_VERSION = 1;
export const EXPORT_JSON_NAME = 'rozgar-export.json';
/** Per included file and in total (a bigger tracker/artifact is listed as skipped). */
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_BYTES = 500 * 1024 * 1024;

export interface ExportSources {
  appVersion: string;
  now: Date;
  settings: Settings;
  profile: Profile;
  content: readonly ContentItem[];
  template: StoredTemplate | null;
  applications: ReadonlyArray<{ draft: StoredDraft; job: JobRecord | null }>;
  /** Path of Tracker.xlsx (may not exist). */
  trackerFile: string | null;
  /** Rozgar's artifacts folder: only files inside it are included. */
  artifactsDir: string;
}

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

interface ExportedApplication {
  application: Application;
  job: Pick<JobRecord, 'title' | 'companyName' | 'url' | 'applyUrl' | 'applyEmail' | 'location' | 'source' | 'postedAt' | 'discoveredAt' | 'reviewState'> | null;
  draft: Pick<StoredDraft, 'resume' | 'groundingIssues' | 'missingSkills' | 'coverLetter' | 'answers'> & { filledAt: string | null };
  files: Array<{ kind: string; file: string | null; sha256: string; atsPassed: boolean | null }>;
}

function inside(root: string, p: string): boolean {
  const rel = relative(root, p);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Reads a regular file of at most `max` bytes; null when missing, not a file, or too big. */
function readCapped(path: string, max: number): Uint8Array | null {
  let fd: number;
  try {
    // Non-blocking: a FIFO at the path must not hang the export (B3-B03 class); fstat rejects it below.
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > max) return null;
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = readSync(fd, buf, off, st.size - off, off);
      if (n === 0) break;
      off += n;
    }
    return buf.subarray(0, off);
  } finally {
    closeSync(fd);
  }
}

/** Zip-safe file name: no directories, no control characters. */
function safeName(name: string): string {
  const clean = basename(name)
    .replace(/[\p{Cc}\p{Cf}\\/:*?"<>|]/gu, '_')
    .slice(0, 120);
  return clean === '' || clean.startsWith('.') ? `file${clean}` : clean;
}

/** Every entry of the export, the JSON first. */
export function buildExportEntries(src: ExportSources): ZipEntry[] {
  const files: ZipEntry[] = [];
  const skipped: string[] = [];
  let total = 0;
  const add = (name: string, data: Uint8Array | null, label: string): boolean => {
    if (!data) {
      skipped.push(label);
      return false;
    }
    if (total + data.byteLength > MAX_TOTAL_BYTES) {
      skipped.push(`${label} (export size limit)`);
      return false;
    }
    total += data.byteLength;
    files.push({ name, data });
    return true;
  };

  let tracker: string | null = null;
  if (src.trackerFile && add('Tracker.xlsx', readCapped(src.trackerFile, MAX_FILE_BYTES), 'Tracker.xlsx')) tracker = 'Tracker.xlsx';

  let root: string | null = null;
  try {
    root = realpathSync(src.artifactsDir);
  } catch {
    root = null;
  }
  const applications: ExportedApplication[] = src.applications.map(({ draft, job }) => {
    const used = new Set<string>();
    const out: ExportedApplication['files'] = draft.artifacts.map((a) => {
      let file: string | null = null;
      let real: string | null;
      try {
        real = realpathSync(a.path);
      } catch {
        real = null;
      }
      if (root && real && inside(root, real)) {
        let name = `artifacts/${draft.application.id}/${safeName(a.path)}`;
        for (let i = 2; used.has(name); i++) name = `artifacts/${draft.application.id}/${i}-${safeName(a.path)}`;
        if (add(name, readCapped(real, MAX_FILE_BYTES), name)) {
          used.add(name);
          file = name;
        }
      }
      return { kind: a.kind, file, sha256: a.sha256, atsPassed: a.atsReport ? a.atsReport.passed : null };
    });
    return {
      application: draft.application,
      job: job
        ? {
            title: job.title,
            companyName: job.companyName,
            url: job.url,
            applyUrl: job.applyUrl ?? null,
            applyEmail: job.applyEmail ?? null,
            location: job.location,
            source: job.source,
            postedAt: job.postedAt,
            discoveredAt: job.discoveredAt,
            reviewState: job.reviewState,
          }
        : null,
      draft: {
        resume: draft.resume,
        groundingIssues: draft.groundingIssues,
        missingSkills: draft.missingSkills,
        coverLetter: draft.coverLetter,
        answers: draft.answers,
        filledAt: draft.filledAt,
      },
      files: out,
    };
  });

  const json = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: src.now.toISOString(),
    appVersion: src.appVersion,
    note: 'Your Rozgar data. API keys, passwords and the Gmail connection are never exported.',
    settings: src.settings,
    profile: src.profile,
    contentPool: src.content,
    masterResume: src.template ? { sourceName: src.template.sourceName, importedAt: src.template.importedAt, layout: src.template.template } : null,
    applications,
    files: { tracker, skipped },
  };
  return [{ name: EXPORT_JSON_NAME, data: new TextEncoder().encode(JSON.stringify(json, null, 2)) }, ...files];
}

/** DOS date/time of `d` (local time, as zip tools expect). */
function dosTime(d: Date): { time: number; date: number } {
  const year = Math.min(Math.max(d.getFullYear(), 1980), 2107);
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** A zip archive of `entries`, method "stored", UTF-8 names. */
export function zipStored(entries: readonly ZipEntry[], when: Date = new Date()): Uint8Array {
  const { time, date } = dosTime(when);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.from(e.data.buffer, e.data.byteOffset, e.data.byteLength);
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}

/** The services `collectExportSources` reads (what main has wired). */
export interface ExportDeps {
  appVersion: string;
  settings: { get(): Settings };
  profile: { get(): Profile };
  content: { list(): ContentItem[]; getTemplate(): StoredTemplate | null };
  applications: { list(): Array<{ application: Application }>; draft(id: number): StoredDraft | null };
  jobs: { get(id: number): JobRecord | null };
  artifactsDir: string;
  now?: () => Date;
}

/** Everything the export holds, read from the running services (the wiring in main uses this). */
export function collectExportSources(deps: ExportDeps): ExportSources {
  const folder = deps.settings.get().tracker.folder;
  return {
    appVersion: deps.appVersion,
    now: deps.now?.() ?? new Date(),
    settings: deps.settings.get(),
    profile: deps.profile.get(),
    content: deps.content.list(),
    template: deps.content.getTemplate(),
    applications: deps.applications.list().flatMap((i) => {
      const draft = deps.applications.draft(i.application.id);
      return draft ? [{ draft, job: deps.jobs.get(i.application.jobId) }] : [];
    }),
    trackerFile: folder ? join(folder, TRACKER_FILE_NAME) : null,
    artifactsDir: deps.artifactsDir,
  };
}

/** The whole export as zip bytes. */
export function buildExportZip(src: ExportSources): Uint8Array {
  return zipStored(buildExportEntries(src), src.now);
}
