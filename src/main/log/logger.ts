/**
 * Local, redacted, rotating logs (SECURITY §4.11): `userData/logs/rozgar.log` plus up to four rotated
 * files (`rozgar.1.log` … `rozgar.4.log`), 5 MB each. JSON lines, files 0600. Nothing leaves the machine.
 *
 * - Every string, object keys included, is passed through the redactor (emails, phones, tokens, key
 *   URLs, known secrets).
 * - Fields named like credentials (`value`, `apiKey`, `token`, …) are always replaced.
 * - Content fields (job descriptions, resume text, prompts, …) are dropped unless the time-limited
 *   debug mode is on; debug mode auto-expires.
 * - The logger never throws.
 */
import { appendFileSync, existsSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ensurePrivateDir, makeFilePrivate } from '../paths';
import { createRedactor, type Redactor } from './redact';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  /** A logger whose lines carry `scope` (e.g. `net`, `db`, `sources.lever`). */
  child(scope: string): Logger;
  /** Turns content logging on until `until` (max 24 h), or off with null. */
  setDebugUntil(until: Date | null): void;
  isDebug(): boolean;
  readonly redactor: Redactor;
}

export interface LoggerOptions {
  dir: string;
  fileName?: string;
  maxBytes?: number;
  maxFiles?: number;
  /** Also mirror lines to stderr (development only). */
  console?: boolean;
  redactor?: Redactor;
  now?: () => Date;
  /** Paths to shorten to `~` (the home directory contains the user name). */
  homeDir?: string;
}

export const DEFAULT_MAX_LOG_BYTES = 5 * 1024 * 1024;
export const DEFAULT_MAX_LOG_FILES = 5;
const MAX_DEBUG_MS = 24 * 60 * 60 * 1000;

/** Always masked, whatever the mode. */
const CREDENTIAL_KEYS =
  /^(value|secret|secrets|password|passwd|token|accesstoken|refreshtoken|idtoken|apikey|appkey|appid|key|authorization|cookie|setcookie|clientsecret|dbkey|fieldkey)$/;
/** Dropped unless debug mode is on. */
const CONTENT_KEYS =
  /^(description|jobdescription|resume|resumetext|text|body|html|prompt|prompts|completion|messages|content|coverletter|answer|answers|letter|tex|latex|markdown)$/;

const MAX_STRING = 2000;
const MAX_ARRAY = 20;
const MAX_DEPTH = 4;
const normKey = (k: string) => k.toLowerCase().replace(/[^a-z]/g, '');

export function createLogger(options: LoggerOptions): Logger {
  const fileName = options.fileName ?? 'rozgar.log';
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_LOG_BYTES;
  const maxFiles = Math.max(1, options.maxFiles ?? DEFAULT_MAX_LOG_FILES);
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const home = options.homeDir ?? homedir();
  const file = join(options.dir, fileName);
  const rotated = (n: number) => join(options.dir, fileName.replace(/\.log$/, '') + `.${n}.log`);

  let debugUntil = 0;
  let size = -1;

  const isDebug = () => now().getTime() < debugUntil;

  function str(s: string): string {
    let out = s;
    if (home && home.length > 1) out = out.split(home).join('~');
    out = redactor.redact(out);
    return out.length > MAX_STRING ? `${out.slice(0, MAX_STRING)}…[+${out.length - MAX_STRING}]` : out;
  }

  function sanitize(value: unknown, depth: number, debug: boolean): unknown {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return str(value);
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (typeof value === 'bigint') return value.toString();
    if (value instanceof Error) {
      const e: Record<string, unknown> = { name: value.name, message: str(value.message) };
      const code = (value as { code?: unknown }).code;
      if (typeof code === 'string' || typeof code === 'number') e['code'] = code;
      if (debug && value.stack) e['stack'] = str(value.stack);
      return e;
    }
    if (value instanceof Date) return value.toISOString();
    if (depth >= MAX_DEPTH) return '[…]';
    if (Array.isArray(value)) {
      const items = value.slice(0, MAX_ARRAY).map((v) => sanitize(v, depth + 1, debug));
      if (value.length > MAX_ARRAY) items.push(`[+${value.length - MAX_ARRAY} more]`);
      return items;
    }
    if (ArrayBuffer.isView(value)) return `[${value.byteLength} bytes]`;
    if (typeof value === 'object') return sanitizeFields(value as LogFields, depth + 1, debug);
    return `[${typeof value}]`;
  }

  function sanitizeFields(fields: LogFields, depth: number, debug: boolean): LogFields {
    const out: LogFields = {};
    for (const [rawKey, v] of Object.entries(fields)) {
      const nk = normKey(rawKey);
      // Keys are data too (`{ byEmail: { 'x@y.org': 1 } }`): a key the redactor would change is masked,
      // with a counter so two masked keys don't overwrite each other.
      let k = str(rawKey);
      if (k !== rawKey) {
        let n = 1;
        while (Object.hasOwn(out, `${k}#${n}`)) n += 1;
        k = `${k}#${n}`;
      }
      if (CREDENTIAL_KEYS.test(nk)) out[k] = '[redacted]';
      else if (CONTENT_KEYS.test(nk) && !debug)
        out[k] = typeof v === 'string' ? `[omitted ${v.length} chars]` : '[omitted]';
      else out[k] = sanitize(v, depth, debug);
    }
    return out;
  }

  function rotate(): void {
    rmSync(rotated(maxFiles - 1), { force: true });
    for (let n = maxFiles - 2; n >= 1; n--) {
      if (existsSync(rotated(n))) renameSync(rotated(n), rotated(n + 1));
    }
    if (maxFiles > 1 && existsSync(file)) renameSync(file, rotated(1));
    else rmSync(file, { force: true });
    size = 0;
  }

  function write(level: LogLevel, scope: string | null, msg: string, fields?: LogFields): void {
    try {
      const debug = isDebug();
      if (level === 'debug' && !debug && !options.console) return;
      const record: LogFields = { t: now().toISOString(), level };
      if (scope) record['scope'] = scope;
      record['msg'] = str(msg);
      if (fields) Object.assign(record, sanitizeFields(fields, 0, debug));
      const line = `${JSON.stringify(record)}\n`;
      if (options.console) process.stderr.write(line);
      if (level === 'debug' && !debug) return;

      if (size < 0) {
        ensurePrivateDir(options.dir);
        size = existsSync(file) ? statSync(file).size : 0;
      }
      const bytes = Buffer.byteLength(line);
      if (size > 0 && size + bytes > maxBytes) rotate();
      const created = size === 0 && !existsSync(file);
      appendFileSync(file, line, { mode: 0o600 });
      if (created) makeFilePrivate(file);
      size += bytes;
    } catch {
      /* logging must never break the app */
    }
  }

  function make(scope: string | null): Logger {
    return {
      debug: (m, f) => write('debug', scope, m, f),
      info: (m, f) => write('info', scope, m, f),
      warn: (m, f) => write('warn', scope, m, f),
      error: (m, f) => write('error', scope, m, f),
      child: (s) => make(scope ? `${scope}.${s}` : s),
      setDebugUntil(until) {
        const t = until ? Math.min(until.getTime(), now().getTime() + MAX_DEBUG_MS) : 0;
        debugUntil = t;
        write('warn', 'log', t ? 'debug mode on: content may be logged until expiry' : 'debug mode off', {
          until: t ? new Date(t).toISOString() : null,
        });
      },
      isDebug,
      redactor,
    };
  }
  return make(null);
}

/** A logger that discards everything (tests, or before the log dir exists). */
export function createNullLogger(): Logger {
  const redactor = createRedactor();
  const nop = () => undefined;
  const l: Logger = {
    debug: nop,
    info: nop,
    warn: nop,
    error: nop,
    child: () => l,
    setDebugUntil: nop,
    isDebug: () => false,
    redactor,
  };
  return l;
}
