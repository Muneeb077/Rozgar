/**
 * Redaction layer applied to every log line before it is written (SECURITY §4.9, §4.11): emails,
 * phone numbers, API-key / token shapes, key=value credentials, URL queries and key-bearing URL
 * paths (Jooble puts its key in the path), plus the exact values of secrets the app has seen.
 *
 * PII uses the same normalization and email/phone patterns as the cloud redactor (`./pii.ts`), plus
 * what only logs mask (B1-RB03): addresses, postal codes, bare digit-run phones and generic salary
 * shapes (found by the linear number scanner, B1-RB01). Over-masking a log line is harmless.
 */
import { normalizeForPii, replacePii, type PiiKind } from './pii';

const MIN_KNOWN_SECRET_LENGTH = 6;

export interface Redactor {
  redact(text: string): string;
  /** Mask this exact value from now on (e.g. a secret just set or decrypted). */
  addSecret(value: string): void;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Hosts whose URL path carries a credential: everything after the prefix is masked. */
const KEY_IN_PATH: { host: RegExp; prefix: RegExp }[] = [{ host: /(^|\.)jooble\.org$/i, prefix: /^\/api\//i }];

/** A path segment that looks like a token: long, alphanumeric, and containing a digit. */
const TOKENISH_SEGMENT = /^(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{24,}$/;

function redactUrl(raw: string): string {
  // Keep trailing punctuation outside the URL.
  const trail = /[).,;:!?\]]+$/.exec(raw)?.[0] ?? '';
  const candidate = trail ? raw.slice(0, -trail.length) : raw;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return '[url]' + trail;
  }
  let path = url.pathname;
  const rule = KEY_IN_PATH.find((r) => r.host.test(url.hostname));
  if (rule) {
    const m = rule.prefix.exec(path);
    if (m && path.length > m[0].length) path = `${m[0]}[redacted]`;
  }
  path = path
    .split('/')
    .map((seg) => (TOKENISH_SEGMENT.test(seg) ? '[redacted]' : seg))
    .join('/');
  const host = url.port ? `${url.hostname}:${url.port}` : url.hostname;
  const query = url.search ? '?[redacted]' : '';
  return `${url.protocol}//${host}${path}${query}${trail}`;
}

/** Start of a credential name: not preceded by a letter/digit (so `ADZUNA_APP_ID`, `"apiKey"` match). */
const NAME_START = '(?<![A-Za-z0-9])';
/** `=`, `:` or `": "` between name and value, also inside JSON that was itself put in a string (`\"`). */
const ASSIGN = `(\\\\*["']?\\s*[:=]\\s*\\\\*["']?)`;

export const SECRET_PATTERNS: [RegExp, string | ((m: string, ...groups: string[]) => string)][] = [
  // URLs (http/https/ws/wss), before anything else so their parts are handled together.
  [/\b(?:https?|wss?):\/\/[^\s"'<>`]+/gi, redactUrl],
  // Authorization header values: the whole value, whatever its length or scheme.
  [
    new RegExp(`${NAME_START}(authorization|proxy-authorization)${ASSIGN}(?:(?:bearer|basic|token|digest)\\s+)?[^\\s"'\\\\,;}\\]]+`, 'gi'),
    (_m, name: string, sep: string) => `${name}${sep}[redacted]`,
  ],
  // Bearer / Basic / token values elsewhere (8+ chars).
  [/\b(bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, (m) => `${m.split(/\s+/)[0]} [redacted]`],
  // key=value / "key": "value" credentials, including prefixed env names (`ADZUNA_APP_ID=`, `MY_SECRET_KEY=`).
  [
    new RegExp(
      `${NAME_START}(api[_-]?key|app[_-]?key|app[_-]?id|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|x-api-key|password|passwd|secret|token|key)${ASSIGN}([^\\s"'&,;}\\]\\\\]+)`,
      'gi',
    ),
    '$1$2[redacted]',
  ],
  // Known key / token shapes.
  [/\bsk-ant-[A-Za-z0-9_-]{8,}/g, '[api-key]'],
  [/\bsk-[A-Za-z0-9_-]{20,}/g, '[api-key]'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, '[token]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[api-key]'],
  [/\bya29\.[0-9A-Za-z_-]{10,}/g, '[token]'],
  [/\b1\/\/[0-9A-Za-z_-]{20,}/g, '[token]'],
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, '[jwt]'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[uuid]'],
  [/\b[0-9a-f]{32,}\b/gi, '[hex]'],
  // Long mixed letter+digit runs. Anchored at the start of the run and checked afterwards, so a long
  // run is scanned once (the old lookahead form was quadratic).
  [/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{40,}(?![A-Za-z0-9_-])/g, (m) => (/\d/.test(m) && /[A-Za-z]/.test(m) ? '[token]' : m)],
];

const PII_TAG: Record<PiiKind, string> = {
  email: '[email]',
  phone: '[phone]',
  salary: '[salary]',
  address: '[address]',
  postal_code: '[postal]',
};

export function createRedactor(): Redactor {
  const known = new Set<string>();
  let knownPattern: RegExp | null = null;

  return {
    addSecret(value) {
      if (typeof value !== 'string' || value.length < MIN_KNOWN_SECRET_LENGTH || known.has(value)) return;
      known.add(value);
      // Longest first so a secret that contains another is masked whole.
      const alternatives = [...known].sort((a, b) => b.length - a.length).map(escapeRegExp);
      knownPattern = new RegExp(alternatives.join('|'), 'g');
    },
    redact(text) {
      let out = knownPattern ? text.replace(knownPattern, '[secret]') : text;
      out = normalizeForPii(out);
      if (knownPattern) out = out.replace(knownPattern, '[secret]');
      for (const [re, replacement] of SECRET_PATTERNS) {
        out = typeof replacement === 'string' ? out.replace(re, replacement) : out.replace(re, replacement);
      }
      return replacePii(out, (kind) => PII_TAG[kind]);
    },
  };
}
