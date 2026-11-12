/**
 * Sandboxed LaTeX compile (SECURITY §4.8): `pdflatex` from the user's TeX install, else Tectonic.
 *
 * - child process, no shell, stdin closed; working directory = a fresh private temp dir;
 * - pdflatex: `-no-shell-escape -interaction=nonstopmode -halt-on-error -no-parse-first-line`, env
 *   `openin_any=p` / `openout_any=p` (no absolute paths, no `..`, no dotfiles) and `shell_escape=f`;
 *   MiKTeX: `--disable-write18 --disable-installer` (no on-the-fly package downloads);
 * - Tectonic: `--untrusted --only-cached` (no shell escape, no network);
 * - 30 s timeout (SIGKILL), log and PDF size caps, a disk-usage cap on the temp dir while TeX runs
 *   (SIGKILL above 50 MB) plus one final check after it exits (B1-RB05), temp dir removed afterwards;
 *   orphans from a crash are swept at startup, without an age gate, before the first compile
 *   ({@link startStartupTexSweep}). Dirs are namespaced per instance (a hash of the userData path,
 *   B1-RB2-07) and are born holding a lock file with the owner's pid (B1-06: made under a staging name
 *   no sweep matches, locked, then renamed into place): a sweep only touches its own namespace and never
 *   a dir whose owner is still running, in this process (any thread) or another. The `rozgar-texjob-`
 *   prefix is also invisible to the lock-blind sweep of builds before B1-RB2-07 (`rozgar-tex-*`);
 * - errors carry a short log excerpt with the temp dir and home directory replaced (wrapped log lines
 *   are unwrapped first, and TeX Live is asked not to wrap at all).
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { access, chmod, lstat, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

export type TexEngineKind = 'pdflatex' | 'tectonic';
export type TexDistribution = 'texlive' | 'miktex' | 'unknown';

export interface TexEngine {
  kind: TexEngineKind;
  /** Absolute path of the executable. */
  path: string;
  /** For pdflatex: which distribution it belongs to (decides the sandbox flags). */
  distribution: TexDistribution;
}

export interface DetectOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** A bundled Tectonic binary (M3), tried after any pdflatex. */
  bundledTectonic?: string;
  /** Override for tests. */
  isExecutable?: (file: string) => Promise<boolean>;
  /** Override for tests: reads `--version` output. */
  versionOf?: (file: string) => Promise<string>;
}

async function defaultIsExecutable(file: string): Promise<boolean> {
  try {
    await access(file, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

function runCapture(file: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    let out = '';
    const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d: Buffer) => {
      if (out.length < 4096) out += d.toString('utf8');
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve('');
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve(out);
    });
  });
}

/** Directories where TeX installs put their binaries but GUI apps often lack in PATH. */
async function knownDirs(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): Promise<string[]> {
  if (platform === 'darwin') return ['/Library/TeX/texbin', '/opt/homebrew/bin', '/usr/local/bin'];
  if (platform === 'win32') {
    const dirs: string[] = [];
    for (const base of [env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles, env['ProgramFiles(x86)']]) {
      if (base) dirs.push(path.win32.join(base, 'MiKTeX', 'miktex', 'bin', 'x64'));
    }
    const texlive = path.win32.join(env.SystemDrive ?? 'C:', '\\texlive');
    try {
      const years = (await readdir(texlive)).filter((y) => /^\d{4}$/.test(y)).sort().reverse();
      for (const y of years) dirs.push(path.win32.join(texlive, y, 'bin', 'windows'), path.win32.join(texlive, y, 'bin', 'win64'));
    } catch {
      // No TeX Live.
    }
    return dirs;
  }
  return ['/usr/bin', '/usr/local/bin'];
}

/** Finds a TeX engine: pdflatex (PATH, then known install dirs), then Tectonic. Null if none. */
export async function detectTexEngine(options: DetectOptions = {}): Promise<TexEngine | null> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isExecutable = options.isExecutable ?? defaultIsExecutable;
  const versionOf = options.versionOf ?? ((file: string) => runCapture(file, ['--version'], 5000));
  const p = platform === 'win32' ? path.win32 : path.posix;
  const exe = (name: string): string => (platform === 'win32' ? `${name}.exe` : name);
  const pathVar = env.PATH ?? env.Path ?? '';
  const dirs = [...pathVar.split(platform === 'win32' ? ';' : ':').filter((d) => d && p.isAbsolute(d)), ...(await knownDirs(platform, env))];
  const unique = [...new Set(dirs)];

  for (const dir of unique) {
    const file = p.join(dir, exe('pdflatex'));
    if (await isExecutable(file)) {
      const v = await versionOf(file);
      const distribution: TexDistribution = /MiKTeX/i.test(v) ? 'miktex' : /TeX Live|pdfTeX/i.test(v) ? 'texlive' : 'unknown';
      return { kind: 'pdflatex', path: file, distribution };
    }
  }
  const tectonic = [...unique.map((d) => p.join(d, exe('tectonic'))), ...(options.bundledTectonic ? [options.bundledTectonic] : [])];
  for (const file of tectonic) {
    if (await isExecutable(file)) return { kind: 'tectonic', path: file, distribution: 'unknown' };
  }
  return null;
}

export type CompileErrorCode = 'timeout' | 'failed' | 'no_output' | 'output_too_large' | 'spawn_failed' | 'input_too_large';

export interface CompileError {
  code: CompileErrorCode;
  message: string;
  /** Up to ~2000 characters of the TeX log around the first error; user paths are replaced. */
  logExcerpt: string;
}

export type CompileResult = { ok: true; pdf: Uint8Array; durationMs: number } | { ok: false; error: CompileError };

export interface CompileOptions {
  engine: TexEngine;
  timeoutMs?: number;
  maxPdfBytes?: number;
  maxLogBytes?: number;
  maxTexBytes?: number;
  /** Cap on everything in the temp dir while TeX runs; above it the run is killed. */
  maxDiskBytes?: number;
  /** How often the temp dir's size is checked (ms). */
  diskCheckIntervalMs?: number;
  /** Parent of the private temp dir (default: the OS temp dir). */
  tmpRoot?: string;
  env?: NodeJS.ProcessEnv;
}

export const DEFAULT_COMPILE_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_PDF = 10 * 1024 * 1024;
const DEFAULT_MAX_LOG = 1024 * 1024;
const DEFAULT_MAX_TEX = 2 * 1024 * 1024;
const DEFAULT_MAX_DISK = 50 * 1024 * 1024;
const DEFAULT_DISK_CHECK_MS = 100;
const JOB = 'resume';
/**
 * Prefix of the private compile dirs (what the startup sweep looks for). Deliberately not
 * `rozgar-tex-*`: builds before B1-RB2-07 sweep every `rozgar-tex-*` dir at startup with no age gate
 * or lock check, and one launched while this build compiles would delete the live dir (B1-06).
 */
export const TEX_TMP_PREFIX = 'rozgar-texjob-';
/** Compile dirs of builds before B1-06 (`rozgar-tex-[<ns>-]XXXXXX`): swept as crash leftovers only. */
export const LEGACY_TEX_TMP_PREFIX = 'rozgar-tex-';
/**
 * Where a compile dir is made and locked before it is renamed to its {@link TEX_TMP_PREFIX} name, so
 * no dir with a sweepable name ever exists without its lock. No build's sweep pattern matches it
 * (ours removes one only past the age gate, or at once when its owner is dead).
 */
export const TEX_STAGING_PREFIX = 'rozgar-texnew-';
/** Lock file inside every compile dir: `<pid>:<instance token>` of the process that owns it. */
export const TEX_LOCK_FILE = '.rozgar-owner';
/** `rozgar-tex-<namespace>-…`: a namespaced dir (another instance's when the hash is not ours). */
const NAMESPACED_RE = /^rozgar-tex-[0-9a-f]{12}-/;
const NAMESPACED_JOB_RE = /^rozgar-texjob-[0-9a-f]{12}-/;
/** Unique per loaded module (two module copies in one process are two instances, as in tests). */
const INSTANCE_TOKEN = randomBytes(8).toString('hex');
/** This instance's namespace (`''` until {@link setTexInstanceKey} is called). */
let namespace = '';

/** Hash of the instance key (the userData path) used to namespace compile dirs. */
export function texNamespaceFor(instanceKey: string): string {
  return createHash('sha256').update(path.resolve(instanceKey)).digest('hex').slice(0, 12);
}

/**
 * Namespaces this process's compile dirs by `instanceKey` (the userData path, B1-RB2-07): two Rozgar
 * instances with different `--user-data-dir`s never sweep each other's dirs.
 */
export function setTexInstanceKey(instanceKey: string | null): void {
  namespace = instanceKey ? texNamespaceFor(instanceKey) : '';
}

/** Prefix of this instance's compile dirs. */
export function texDirPrefix(): string {
  return namespace ? `${TEX_TMP_PREFIX}${namespace}-` : TEX_TMP_PREFIX;
}

/**
 * How the sweep treats a name in the temp root: `own` (this namespace's compile dir), `own-legacy`
 * (this namespace's `rozgar-tex-*` dir from an older build), `legacy-unnamespaced` (from before
 * namespacing, seen by a keyed instance: may belong to an older build still running), `staging`, or
 * `other` (never touched).
 */
type DirKind = 'own' | 'own-legacy' | 'legacy-unnamespaced' | 'staging' | 'other';

function classify(name: string): DirKind {
  if (name.startsWith(TEX_STAGING_PREFIX)) return 'staging';
  if (name.startsWith(TEX_TMP_PREFIX)) {
    if (namespace) return name.startsWith(texDirPrefix()) ? 'own' : 'other';
    return NAMESPACED_JOB_RE.test(name) ? 'other' : 'own';
  }
  if (name.startsWith(LEGACY_TEX_TMP_PREFIX)) {
    const namespaced = NAMESPACED_RE.test(name);
    if (namespace) {
      if (namespaced) return name.startsWith(`${LEGACY_TEX_TMP_PREFIX}${namespace}-`) ? 'own-legacy' : 'other';
      return 'legacy-unnamespaced';
    }
    return namespaced ? 'other' : 'own-legacy';
  }
  return 'other';
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * The dir's owner lock: `none` (no lock file), `dead` (owner gone, or this module copy itself, whose
 * live dirs are in {@link activeDirs}), `live` (a running process: another instance, or another module
 * copy / worker thread of this process), `unknown` (unreadable or malformed: age-gated).
 */
async function lockState(dir: string): Promise<'none' | 'dead' | 'live' | 'unknown'> {
  let lock: string;
  try {
    lock = (await readFile(path.join(dir, TEX_LOCK_FILE), 'utf8')).slice(0, 64);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'none' : 'unknown';
  }
  const m = /^(\d{1,10}):([0-9a-f]{1,32})$/.exec(lock.trim());
  if (!m) return 'unknown';
  const pid = Number(m[1]);
  if (pid === process.pid && m[2] === INSTANCE_TOKEN) return 'dead';
  return pid > 0 && pidAlive(pid) ? 'live' : 'dead';
}
/** TeX's default `max_print_line`: longer log lines are hard-wrapped at this width. */
const TEX_LOG_WIDTH = 79;

export function engineArgs(engine: TexEngine, outDir: string): string[] {
  if (engine.kind === 'tectonic') {
    return ['-X', 'compile', '--untrusted', '--only-cached', '--keep-logs', '--outdir', outDir, `${JOB}.tex`];
  }
  if (engine.distribution === 'miktex') {
    return ['--disable-write18', '--disable-installer', '-interaction=nonstopmode', '-halt-on-error', `${JOB}.tex`];
  }
  return ['-no-shell-escape', '-no-parse-first-line', '-interaction=nonstopmode', '-halt-on-error', '-file-line-error', `${JOB}.tex`];
}

/** The child's environment: a short allowlist plus the paranoid kpathsea settings. */
export function sandboxEnv(base: NodeJS.ProcessEnv, workDir: string): NodeJS.ProcessEnv {
  const keep = ['PATH', 'Path', 'HOME', 'USERPROFILE', 'SystemRoot', 'SystemDrive', 'WINDIR', 'APPDATA', 'LOCALAPPDATA', 'LANG'];
  const env: NodeJS.ProcessEnv = {};
  for (const k of keep) if (base[k] !== undefined) env[k] = base[k];
  return {
    ...env,
    TMPDIR: workDir,
    TEMP: workDir,
    TMP: workDir,
    TEXMFOUTPUT: workDir,
    // Don't hard-wrap log lines (paths split across lines escape the sanitizer).
    max_print_line: '10000',
    openin_any: 'p',
    openout_any: 'p',
    shell_escape: 'f',
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Joins lines TeX hard-wrapped at {@link TEX_LOG_WIDTH} columns back onto one line. */
function unwrapTexLog(log: string): string {
  const lines = log.split(/\r?\n/);
  const out: string[] = [];
  let cur: string | null = null;
  for (const line of lines) {
    cur = cur === null ? line : cur + line;
    if (line.length !== TEX_LOG_WIDTH) {
      out.push(cur);
      cur = null;
    }
  }
  if (cur !== null) out.push(cur);
  return out.join('\n');
}

/**
 * Replaces the temp dir, the home dir and any `/Users/<name>` / `C:\Users\<name>` path. Lines that
 * TeX wrapped at 79 columns are unwrapped first; a user-dir segment that still ends at a line break
 * also swallows the start of the next line up to its first separator (B1-B08).
 */
export function sanitizeLog(log: string, workDir: string): string {
  let out = unwrapTexLog(log);
  for (const dir of [workDir, path.resolve(workDir)]) out = out.replace(new RegExp(escapeRegExp(dir), 'g'), '<tmp>');
  // The OS temp dir is per user (macOS: /var/folders/<hash>/T, also seen as /private/var/...).
  const osTmp = path.resolve(tmpdir());
  for (const dir of [`/private${osTmp}`, osTmp]) {
    if (dir.length > 4) out = out.replace(new RegExp(escapeRegExp(dir), 'g'), '<tmpdir>');
  }
  const home = homedir();
  if (home) out = out.replace(new RegExp(escapeRegExp(home), 'g'), '~');
  return out
    .replace(/\/(?:Users|home)\/[^/\s]+(?:\r?\n[^/\s]+(?=\/))?/g, '~')
    .replace(/[A-Za-z]:\\Users\\[^\\\s]+(?:\r?\n[^\\\s]+(?=\\))?/g, '~');
}

/** The part of a TeX log that explains a failure. */
export function logExcerpt(log: string, workDir: string, max = 2000): string {
  const lines = sanitizeLog(log, workDir).split(/\r?\n/);
  const at = lines.findIndex((l) => /^!|^[^:\s]+:\d+: |Not (reading|writing)|Fatal error|^error:/i.test(l));
  const chosen = at < 0 ? lines.slice(-15) : lines.slice(Math.max(0, at - 2), at + 10);
  const text = chosen.join('\n').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Temp dirs of compiles running in this process: no sweep ever removes them. */
const activeDirs = new Set<string>();
/** The startup sweep; the first compile waits for it so it never races a live dir. */
let startupSweep: Promise<number> | null = null;

/** Compiles `tex` to a PDF in a private temp dir. Never throws for TeX problems; returns `ok: false`. */
export async function compileTex(tex: string, options: CompileOptions): Promise<CompileResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_COMPILE_TIMEOUT_MS;
  const maxPdf = options.maxPdfBytes ?? DEFAULT_MAX_PDF;
  const maxLog = options.maxLogBytes ?? DEFAULT_MAX_LOG;
  const maxDisk = options.maxDiskBytes ?? DEFAULT_MAX_DISK;
  if (Buffer.byteLength(tex, 'utf8') > (options.maxTexBytes ?? DEFAULT_MAX_TEX)) {
    return { ok: false, error: { code: 'input_too_large', message: 'the generated .tex file is too large', logExcerpt: '' } };
  }
  if (startupSweep) await startupSweep.catch(() => 0);
  const started = Date.now();
  const workDir = await createLockedDir(options.tmpRoot ?? tmpdir());
  try {
    await writeFile(path.join(workDir, `${JOB}.tex`), tex, { encoding: 'utf8', mode: 0o600 });

    const run = await new Promise<{ code: number | null; timedOut: boolean; diskExceeded: boolean; stdout: string; spawnError?: string }>((resolve) => {
      let stdout = '';
      let timedOut = false;
      let diskExceeded = false;
      let settled = false;
      const child = spawn(options.engine.path, engineArgs(options.engine, workDir), {
        cwd: workDir,
        env: sandboxEnv(options.env ?? process.env, workDir),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      });
      const collect = (d: Buffer): void => {
        if (stdout.length < maxLog) stdout += d.toString('utf8').slice(0, maxLog - stdout.length);
      };
      child.stdout.on('data', collect);
      child.stderr.on('data', collect);
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);
      // Disk-usage cap: a hostile template could \openout gigabytes before the timeout.
      let checking = false;
      const disk = setInterval(() => {
        if (checking || settled) return;
        checking = true;
        void dirSize(workDir, maxDisk)
          .then((bytes) => {
            if (bytes > maxDisk && !settled) {
              diskExceeded = true;
              child.kill('SIGKILL');
            }
          })
          .finally(() => {
            checking = false;
          });
      }, options.diskCheckIntervalMs ?? DEFAULT_DISK_CHECK_MS);
      const stop = (): void => {
        clearTimeout(timer);
        clearInterval(disk);
      };
      child.on('error', (err) => {
        stop();
        if (!settled) {
          settled = true;
          resolve({ code: null, timedOut, diskExceeded, stdout, spawnError: err.message });
        }
      });
      child.on('close', (code) => {
        stop();
        if (!settled) {
          settled = true;
          resolve({ code, timedOut, diskExceeded, stdout });
        }
      });
    });

    const readLog = async (): Promise<string> => {
      try {
        const buf = await readFile(path.join(workDir, `${JOB}.log`));
        return buf.subarray(0, maxLog).toString('utf8');
      } catch {
        return run.stdout;
      }
    };

    if (run.spawnError !== undefined) {
      return { ok: false, error: { code: 'spawn_failed', message: 'the TeX engine could not be started', logExcerpt: sanitizeLog(run.spawnError, workDir) } };
    }
    if (run.diskExceeded) {
      return { ok: false, error: { code: 'output_too_large', message: `LaTeX wrote more than ${maxDisk} bytes and was stopped`, logExcerpt: '' } };
    }
    if (run.timedOut) {
      return { ok: false, error: { code: 'timeout', message: `LaTeX did not finish within ${Math.round(timeoutMs / 1000)} s`, logExcerpt: logExcerpt(await readLog(), workDir) } };
    }
    // Final check (B1-RB05): a burst written and finished between two polls is caught here, before
    // anything is read back.
    if ((await dirSize(workDir, maxDisk)) > maxDisk) {
      return { ok: false, error: { code: 'output_too_large', message: `LaTeX wrote more than ${maxDisk} bytes`, logExcerpt: '' } };
    }
    const pdfPath = path.join(workDir, `${JOB}.pdf`);
    let size: number | null = null;
    try {
      size = (await stat(pdfPath)).size;
    } catch {
      size = null;
    }
    if (run.code !== 0) {
      return { ok: false, error: { code: 'failed', message: 'LaTeX reported an error', logExcerpt: logExcerpt(await readLog(), workDir) } };
    }
    if (size === null) {
      return { ok: false, error: { code: 'no_output', message: 'LaTeX finished without producing a PDF', logExcerpt: logExcerpt(await readLog(), workDir) } };
    }
    if (size > maxPdf) {
      return { ok: false, error: { code: 'output_too_large', message: `the PDF is larger than ${maxPdf} bytes`, logExcerpt: '' } };
    }
    const pdf = new Uint8Array(await readFile(pdfPath));
    return { ok: true, pdf, durationMs: Date.now() - started };
  } finally {
    await rm(workDir, { recursive: true, force: true });
    activeDirs.delete(workDir);
  }
}

/**
 * Makes a private compile dir that holds its owner lock from the moment it has a sweepable name
 * (B1-06): created and locked under {@link TEX_STAGING_PREFIX}, then renamed to a fresh
 * {@link texDirPrefix} name. The final path is in {@link activeDirs} before the rename.
 */
async function createLockedDir(root: string): Promise<string> {
  const staging = await mkdtemp(path.join(root, TEX_STAGING_PREFIX));
  try {
    if (process.platform !== 'win32') await chmod(staging, 0o700);
    // Owner lock (B1-RB2-07): every other sweep skips this dir while this process lives.
    await writeFile(path.join(staging, TEX_LOCK_FILE), `${process.pid}:${INSTANCE_TOKEN}`, { encoding: 'utf8', mode: 0o600 });
    for (let attempt = 0; ; attempt += 1) {
      const workDir = path.join(root, `${texDirPrefix()}${randomBytes(9).toString('hex')}`);
      activeDirs.add(workDir);
      try {
        await rename(staging, workDir);
        return workDir;
      } catch (err) {
        activeDirs.delete(workDir);
        const code = (err as NodeJS.ErrnoException).code;
        // A name collision (practically impossible with 72 random bits): pick another.
        if (attempt >= 4 || (code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'EPERM')) throw err;
      }
    }
  } catch (err) {
    await rm(staging, { recursive: true, force: true });
    throw err;
  }
}

/** Total size of the regular files under `dir` (no symlinks followed); stops counting above `limit`. */
async function dirSize(dir: string, limit: number): Promise<number> {
  let total = 0;
  const stack = [dir];
  while (stack.length > 0 && total <= limit) {
    const d = stack.pop()!;
    let entries;
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) {
        try {
          total += (await lstat(p)).size;
        } catch {
          // Removed meanwhile.
        }
      }
    }
  }
  return total;
}

export interface SweepOptions {
  /** Where compile dirs are created (default: the OS temp dir). */
  tmpRoot?: string;
  /**
   * Only dirs not modified for this long are removed (a compile never runs longer than its timeout).
   * Dirs of compiles running in this process are always skipped.
   */
  minAgeMs?: number;
  now?: () => number;
}

/**
 * Removes compile dirs left behind by a crash (they hold the full resume `.tex` with contact details):
 * this namespace's `rozgar-texjob-*` dirs, older `rozgar-tex-*` ones and stale staging dirs. Run once
 * at startup. Only real directories owned by this user are touched; never throws. Returns the number
 * removed.
 *
 * Never removed: a dir whose lock names a live process (another instance, or another module copy /
 * worker thread of this process; B1-RB2-07) or a live compile of this module ({@link activeDirs}).
 * Compile dirs are born locked (B1-06), so a lockless `rozgar-texjob-*` dir is a crash leftover; a
 * staging dir (locked a moment after creation) and a pre-namespacing dir seen by a keyed instance
 * (an older build may still use it) are removed only past the age gate (or a staging dir at once
 * when its owner is dead).
 */
export async function sweepOrphanedTexDirs(options: SweepOptions = {}): Promise<number> {
  const root = options.tmpRoot ?? tmpdir();
  const minAge = options.minAgeMs ?? 2 * DEFAULT_COMPILE_TIMEOUT_MS;
  const now = (options.now ?? Date.now)();
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  let removed = 0;
  let names: string[];
  try {
    names = await readdir(root);
  } catch {
    return 0;
  }
  // Dirs that may be live without a readable lock: always age-gated.
  const safeMinAge = Math.max(minAge, 2 * DEFAULT_COMPILE_TIMEOUT_MS);
  for (const name of names) {
    const kind = classify(name);
    if (kind === 'other') continue;
    const p = path.join(root, name);
    try {
      const st = await lstat(p);
      if (!st.isDirectory()) continue;
      if (uid !== null && st.uid !== uid) continue;
      if (activeDirs.has(p)) continue;
      const lock = await lockState(p);
      if (lock === 'live') continue;
      const deadStaging = kind === 'staging' && lock === 'dead';
      const gate = kind === 'staging' || kind === 'legacy-unnamespaced' || lock === 'unknown' ? safeMinAge : minAge;
      if (!deadStaging && gate > 0 && now - st.mtimeMs < gate) continue;
      if (activeDirs.has(p)) continue;
      await rm(p, { recursive: true, force: true });
      removed += 1;
    } catch {
      // Not ours, already gone, or not removable: leave it.
    }
  }
  return removed;
}

/**
 * The startup sweep (RetestB note 2): every crash leftover in this instance's namespace is removed,
 * however young ({@link compileTex} waits for this sweep before creating its own dir). Dirs of other
 * namespaces are never touched, and live dirs are recognized by their lock, not their age (B1-RB2-07,
 * B1-06), so a sweep from any thread or process never removes a running compile's dir. Call once,
 * early in startup; `instanceKey` (the userData path) sets the namespace first.
 */
export function startStartupTexSweep(options: Omit<SweepOptions, 'minAgeMs'> & { instanceKey?: string } = {}): Promise<number> {
  if (options.instanceKey !== undefined) setTexInstanceKey(options.instanceKey);
  const run = sweepOrphanedTexDirs({ ...options, minAgeMs: 0 });
  startupSweep = run;
  return run;
}
