/**
 * `data.export` (SECURITY §4.12, M3-0b): the user's own data in one `.zip` they can keep or move.
 *
 * Contents (format `rozgar-export`, version 4):
 * - `rozgar-export.json`: settings (no secrets exist in settings), the content pool and master-resume
 *   layout, every application with its draft (tailored resume, letter, the non-sensitive answers,
 *   grounding issues, missing skills) and its job, the export's file list, and `sensitive`: which
 *   files hold the sensitive data and which fields / answer topics they are.
 *   v4 (M5-0) adds `watchlist`: the companies the user imported or added (with their watch settings),
 *   every careers-page change alert and the import history (file base names and counts). Watcher
 *   caches (`watch_page` lines and validators, `robots_cache`) are not user data and stay out.
 * - `sensitive/profile.json` (B4-03): the Profile, decrypted for the user. Every Profile field is
 *   field-encrypted at rest (contact, work authorization, sponsorship, salary, self-ID, …), so the
 *   whole Profile is kept apart from the rest and listed in `sensitive.fields`.
 * - `sensitive/answers.json` (B4-X01, v3): the screening answers whose question is about a sensitive
 *   Profile topic (contact, work authorization, sponsorship, salary, self-ID, other protected or legal
 *   topics, accommodation), whatever their origin (a user edit of such an answer stays sensitive).
 *   The application's draft in the main JSON lists their ids in `sensitiveAnswerIds` instead.
 *   Every answer is field-encrypted at rest (`answer-crypto.ts`).
 * - `README.txt`: what the export holds, that it is **not encrypted**, and what is never in it.
 * - `Tracker.xlsx`: a copy of the tracker, when there is one.
 * - `artifacts/<applicationId>/<file>`: the generated PDFs / letter text / resume `.tex` that are
 *   still on disk inside Rozgar's artifacts folder.
 *
 * Never included: API keys and passwords (keychain-wrapped secrets file), the Gmail OAuth token, the
 * database and field keys, the encrypted database file itself, logs, the Rozgar browser profile.
 * Nothing here reads those files: the export is built only from the typed sources passed in.
 *
 * The zip is written with the "stored" method (no compression), so the export is readable with any
 * unzip tool and a test can scan its raw bytes for secrets. Electron-free; main shows the dialog and
 * writes the bytes with `writeExportFile` (0600 file; the chosen folder's mode is untouched: B4-02).
 */
import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { crc32 } from 'node:zlib';
import {
  ProfileSchema,
  type Application,
  type ContentItem,
  type JobRecord,
  type Profile,
  type ScreeningAnswer,
  type Settings,
  type WatchAlert,
  type Company,
} from '../../shared/contracts';
import type { StoredDraft } from '../applications/repo';
import type { StoredTemplate } from '../content/store';
import { classifyQuestion, type StructuredField } from '../tailoring/answers';
import { TRACKER_FILE_NAME } from '../tracker/columns';

export const EXPORT_FORMAT = 'rozgar-export';
export const EXPORT_VERSION = 4;
export const EXPORT_JSON_NAME = 'rozgar-export.json';
export const EXPORT_README_NAME = 'README.txt';
/** B4-03: the sensitive section of the export. */
export const EXPORT_SENSITIVE_DIR = 'sensitive';
export const EXPORT_SENSITIVE_PROFILE_NAME = `${EXPORT_SENSITIVE_DIR}/profile.json`;
/** B4-X01: the answers to questions about sensitive Profile topics. */
export const EXPORT_SENSITIVE_ANSWERS_NAME = `${EXPORT_SENSITIVE_DIR}/answers.json`;
/**
 * B4-X01: the question topics (`classifyQuestion`) whose answers go to `sensitive/answers.json`: the
 * Profile's contact, work authorization, sponsorship, salary and self-ID fields, plus the protected /
 * legal / accommodation questions the Profile has no field for (their answers are the user's own).
 */
export const EXPORT_SENSITIVE_ANSWER_TOPICS: readonly StructuredField[] = [
  'first_name',
  'last_name',
  'full_name',
  'email',
  'phone',
  'location',
  'work_authorization',
  'sponsorship',
  'salary',
  'gender',
  'indigenous',
  'visible_minority',
  'disability',
  'veteran',
  'protected_other',
  'legal_other',
  'accommodation',
];
const SENSITIVE_TOPICS: ReadonlySet<string> = new Set(EXPORT_SENSITIVE_ANSWER_TOPICS);

/** True when an answer belongs in `sensitive/answers.json` (by its question's topic, any origin). */
export function isSensitiveAnswer(a: Pick<ScreeningAnswer, 'question'>): boolean {
  const topic = classifyQuestion(a.question);
  return topic !== null && SENSITIVE_TOPICS.has(topic);
}
/**
 * The fields in the sensitive section: every Profile field (all are field-encrypted at rest), among
 * them `profile.contact`, `profile.workAuthorization`, `profile.requiresSponsorship`, `profile.salary`
 * and `profile.selfId`.
 */
export const EXPORT_SENSITIVE_FIELDS: readonly string[] = Object.keys(ProfileSchema.shape).map((k) => `profile.${k}`);

/** The plain-text guide inside every export (B4-03). */
export const EXPORT_README = [
  'Rozgar data export',
  '==================',
  '',
  'This zip file is NOT encrypted. Anyone who has it can read everything in it.',
  'Keep it somewhere private (for example an encrypted disk) and delete copies you no longer need.',
  '',
  'What is in it:',
  `- ${EXPORT_JSON_NAME}: your settings, content pool, master-resume layout, and every application with`,
  '  its job, tailored resume, cover letter, screening answers (except the sensitive ones) and file list.',
  `- ${EXPORT_SENSITIVE_PROFILE_NAME}: SENSITIVE. Your Profile: contact details, work authorization,`,
  '  sponsorship, salary expectations, voluntary self-identification and saved answers. Rozgar keeps',
  `  these encrypted on your computer; here they are plain text. ${EXPORT_JSON_NAME} lists them under`,
  '  "sensitive".',
  `- ${EXPORT_SENSITIVE_ANSWERS_NAME}: SENSITIVE. Your screening answers to questions about those topics`,
  '  (contact details, work authorization, sponsorship, salary, self-identification and other protected',
  '  or legal questions), per application. Rozgar keeps every answer encrypted on your computer; here',
  `  they are plain text. Each application in ${EXPORT_JSON_NAME} lists their ids in "sensitiveAnswerIds".`,
  `- ${EXPORT_JSON_NAME} also holds your company watchlist ("watchlist"): the companies you imported or`,
  '  added, the careers-page change alerts, and which spreadsheets you imported (file names only).',
  '- Tracker.xlsx: a copy of your application tracker (when you have one).',
  '- artifacts/<application>/: the resumes and cover letters Rozgar generated that are still on disk.',
  '',
  'Never in it: API keys, passwords, the Gmail connection, encryption keys, the database file, logs,',
  "or the data of Rozgar's browser window.",
  '',
].join('\n');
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
  /** M5-0 (v4): the company watchlist; omitted = empty. `collectExportSources` always fills it. */
  watchlist?: ExportWatchlist;
}

/** The watchlist part of the export (M5-0). */
export interface ExportWatchlist {
  companies: readonly Company[];
  alerts: readonly WatchAlert[];
  imports: ReadonlyArray<{ id: number; fileName: string; importedAt: string; counts: unknown }>;
}

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

interface ExportedApplication {
  application: Application;
  job: Pick<JobRecord, 'title' | 'companyName' | 'url' | 'applyUrl' | 'applyEmail' | 'location' | 'source' | 'postedAt' | 'discoveredAt' | 'reviewState'> | null;
  /** `answers`: the non-sensitive ones; the others are in `sensitive/answers.json` (B4-X01). */
  draft: Pick<StoredDraft, 'resume' | 'groundingIssues' | 'missingSkills' | 'coverLetter' | 'answers'> & {
    sensitiveAnswerIds: number[];
    filledAt: string | null;
  };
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
  const sensitiveAnswers: Array<{ applicationId: number; answers: ScreeningAnswer[] }> = [];
  const applications: ExportedApplication[] = src.applications.map(({ draft, job }) => {
    const moved = draft.answers.filter(isSensitiveAnswer);
    if (moved.length > 0) sensitiveAnswers.push({ applicationId: draft.application.id, answers: moved });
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
        answers: draft.answers.filter((a) => !isSensitiveAnswer(a)),
        sensitiveAnswerIds: moved.map((a) => a.id),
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
    note: `Your Rozgar data, not encrypted (see ${EXPORT_README_NAME}). API keys, passwords and the Gmail connection are never exported.`,
    settings: src.settings,
    sensitive: {
      note: 'Sensitive personal data (encrypted inside Rozgar, plain text here) is only in these files.',
      files: [EXPORT_SENSITIVE_PROFILE_NAME, EXPORT_SENSITIVE_ANSWERS_NAME],
      fields: EXPORT_SENSITIVE_FIELDS,
      answers: { file: EXPORT_SENSITIVE_ANSWERS_NAME, topics: EXPORT_SENSITIVE_ANSWER_TOPICS },
    },
    contentPool: src.content,
    masterResume: src.template ? { sourceName: src.template.sourceName, importedAt: src.template.importedAt, layout: src.template.template } : null,
    applications,
    watchlist: {
      companies: (src.watchlist?.companies ?? []).map((c) => ({
        name: c.name,
        atsType: c.atsType,
        boardSlug: c.boardSlug,
        boardRef: c.boardRef,
        careersUrl: c.careersUrl,
        website: c.website,
        province: c.province,
        city: c.city,
        linkTypeHint: c.linkTypeHint,
        watchMode: c.watchMode,
        enabled: c.enabled,
        watchStatus: c.watchStatus,
        watchStatusReason: c.watchStatusReason,
        discoveredVia: c.discoveredVia,
        archivedAt: c.archivedAt,
        importBatchId: c.importBatchId,
      })),
      alerts: src.watchlist?.alerts ?? [],
      imports: src.watchlist?.imports ?? [],
    },
    files: { tracker, skipped },
  };
  const enc = new TextEncoder();
  const sensitiveProfile = { format: EXPORT_FORMAT, version: EXPORT_VERSION, sensitive: true, fields: EXPORT_SENSITIVE_FIELDS, profile: src.profile };
  const sensitiveAnswersJson = { format: EXPORT_FORMAT, version: EXPORT_VERSION, sensitive: true, topics: EXPORT_SENSITIVE_ANSWER_TOPICS, applications: sensitiveAnswers };
  return [
    { name: EXPORT_JSON_NAME, data: enc.encode(JSON.stringify(json, null, 2)) },
    { name: EXPORT_README_NAME, data: enc.encode(EXPORT_README) },
    { name: EXPORT_SENSITIVE_PROFILE_NAME, data: enc.encode(JSON.stringify(sensitiveProfile, null, 2)) },
    { name: EXPORT_SENSITIVE_ANSWERS_NAME, data: enc.encode(JSON.stringify(sensitiveAnswersJson, null, 2)) },
    ...files,
  ];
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
  /** M5-0: the watchlist repositories (`CompanyRepo` and `createWatchlistRepos`). */
  watchlist: {
    companies: { listWatchlist(): Company[] };
    alerts: { list(options: { includeDismissed: boolean; limit: number; beforeId?: number }): WatchAlert[] };
    imports: { list(): ExportWatchlist['imports'] };
  };
  now?: () => Date;
}

/** Every alert, dismissed ones included, newest first (paged by id). */
function allAlerts(repo: ExportDeps['watchlist']['alerts']): WatchAlert[] {
  const out: WatchAlert[] = [];
  for (let beforeId: number | undefined; ; ) {
    const page = repo.list({ includeDismissed: true, limit: 500, ...(beforeId === undefined ? {} : { beforeId }) });
    out.push(...page);
    if (page.length < 500) return out;
    beforeId = page[page.length - 1]!.id;
  }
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
    watchlist: {
      companies: deps.watchlist.companies.listWatchlist(),
      alerts: allAlerts(deps.watchlist.alerts),
      imports: deps.watchlist.imports.list(),
    },
  };
}

/**
 * Writes the export to the user's chosen `file` (B4-02): the file is 0600 (POSIX) and replaced
 * atomically (exclusive temp file beside it, fsync, rename), but the folder is the user's own (by
 * default ~/Downloads) and its mode is never changed. A missing folder is created with the process
 * umask (Rozgar's is 077), never chmod-ed.
 */
export function writeExportFile(file: string, data: Uint8Array, platform: NodeJS.Platform = process.platform): void {
  const dir = dirname(file);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    // `wx`: never follows or reuses anything already at the temp path.
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      if (platform !== 'win32') fchmodSync(fd, 0o600);
      for (let off = 0; off < data.byteLength; ) off += writeSync(fd, data, off, data.byteLength - off);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** The whole export as zip bytes. */
export function buildExportZip(src: ExportSources): Uint8Array {
  return zipStored(buildExportEntries(src), src.now);
}
