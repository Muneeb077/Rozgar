import { z } from 'zod';

/**
 * Small building blocks shared by every contract file.
 * All timestamps crossing a boundary (IPC, DB rows mapped to contracts) are ISO-8601 UTC strings.
 */

/** ISO-8601 datetime string with offset, e.g. `2026-11-10T14:00:00.000Z`. */
export const IsoDateTimeSchema = z.iso.datetime({ offset: true });
export type IsoDateTime = z.infer<typeof IsoDateTimeSchema>;

/** Positive integer database id. */
export const IdSchema = z.number().int().positive();
export type Id = z.infer<typeof IdSchema>;

/** Host suffixes that only resolve on the local machine or LAN. */
const NON_PUBLIC_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.lan', '.localdomain'];

/** Exact names that only resolve locally (B0-RA03); bare suffix names are included. */
const NON_PUBLIC_HOST_NAMES = new Set([
  'localhost',
  'local',
  'internal',
  'home.arpa',
  'lan',
  'localdomain',
  'ip6-localhost',
  'ip6-loopback',
]);

function parseIpv4(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

/** True for loopback, "this network", RFC 1918, CGNAT, link-local, benchmark, multicast and reserved ranges. */
function isNonPublicIpv4([a, b]: number[]): boolean {
  if (a === undefined || b === undefined) return true;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/**
 * IPv6 literal (WHATWG-normalized, without brackets). Only global unicast outside the documentation
 * range counts as public; IPv4-mapped/compatible and NAT64 forms are rejected outright because they
 * can embed a private IPv4 address.
 */
function isNonPublicIpv6(host: string): boolean {
  const h = host.toLowerCase();
  if (h.includes('.') || h.startsWith('::') || h.startsWith('64:ff9b:')) return true;
  const first = parseInt(h.split(':')[0] ?? '', 16);
  if (Number.isNaN(first)) return true;
  // Global unicast is 2000::/3; everything else (fc00::/7, fe80::/10, ff00::/8, ...) is not public.
  if (first < 0x2000 || first > 0x3fff) return true;
  return h.startsWith('2001:db8:') || h.startsWith('2001:0db8:');
}

/** WHATWG host parsing of `host` (as the host of an https URL); null if it does not parse. */
function whatwgHost(host: string): string | null {
  try {
    return new URL(`https://${host}/`).hostname;
  } catch {
    return null;
  }
}

/**
 * Whether `hostname` names a public internet host. Accepts a `new URL().hostname`, a bare host name,
 * or an IP address in any form, including what `dns.lookup` returns (unbracketed IPv6 such as `::1`),
 * so it is safe for checking resolved addresses (B0-RA04). The input is normalized with WHATWG host
 * parsing first, so every IPv4 shorthand (`127.1`, `2130706433`, `0x7f.1`, octal) is classified by its
 * real address. Rejects `localhost`, single-label names, LAN-only names (`.local`, `.lan`,
 * `.localdomain`, `.internal`, `.localhost`, `.home.arpa`, `ip6-localhost`, ...; B0-RA03), non-public
 * IP literals, and anything it cannot parse.
 */
export function isPublicHostname(hostname: string): boolean {
  let host = hostname.toLowerCase();
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (host === '') return false;
  // Characters that would make URL parsing see a different host than the caller meant.
  if (/[/\\?#@%\s]/.test(host)) return false;

  if (host.startsWith('[') || host.includes(':')) {
    const inner = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
    if (!/^[0-9a-f:.]+$/.test(inner) || !inner.includes(':')) return false;
    const normalized = whatwgHost(`[${inner}]`);
    if (normalized === null || !normalized.startsWith('[') || !normalized.endsWith(']')) return false;
    return !isNonPublicIpv6(normalized.slice(1, -1));
  }
  if (host.includes('[') || host.includes(']')) return false;

  let normalized = whatwgHost(host);
  if (normalized === null) return false;
  if (normalized.endsWith('.')) normalized = normalized.slice(0, -1);
  if (normalized === '' || normalized.startsWith('.') || normalized.includes('..')) return false;

  const v4 = parseIpv4(normalized);
  if (v4) return !isNonPublicIpv4(v4);
  // Single-label names resolve via the DNS search domain / LLMNR / NetBIOS to LAN machines.
  if (!normalized.includes('.')) return false;
  if (NON_PUBLIC_HOST_NAMES.has(normalized)) return false;
  return !NON_PUBLIC_HOST_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
}

/**
 * An absolute `https:` URL on a public host, without embedded credentials (B0-A10). Plain `http:` is
 * rejected everywhere except the local Ollama endpoint. The main-side HTTP client still enforces the
 * host allowlist (SYSTEM_DESIGN §5.2); this schema is the first line of defence for renderer input.
 */
export const HttpsUrlSchema = z
  .url({ protocol: /^https$/ })
  .max(2048)
  .refine(
    (value) => {
      try {
        const u = new URL(value);
        return u.username === '' && u.password === '';
      } catch {
        return false;
      }
    },
    { message: 'URL must not contain credentials' },
  )
  .refine(
    (value) => {
      try {
        return isPublicHostname(new URL(value).hostname);
      } catch {
        return false;
      }
    },
    { message: 'URL must point to a public host' },
  );
export type HttpsUrl = z.infer<typeof HttpsUrlSchema>;

/** Canadian provinces and territories (ISO 3166-2:CA suffixes). */
export const PROVINCES = [
  'AB',
  'BC',
  'MB',
  'NB',
  'NL',
  'NS',
  'NT',
  'NU',
  'ON',
  'PE',
  'QC',
  'SK',
  'YT',
] as const;
export const ProvinceSchema = z.enum(PROVINCES);
export type Province = z.infer<typeof ProvinceSchema>;

/** A calendar day, `YYYY-MM-DD`. */
export const IsoDateSchema = z.iso.date();
export type IsoDate = z.infer<typeof IsoDateSchema>;

/** Bounded free text used for short labels (titles, names, cities). */
export const ShortTextSchema = z.string().trim().min(1).max(300);

/** Bounded free text used for long bodies (descriptions, letters). 200k chars is ample for any posting. */
export const LongTextSchema = z.string().max(200_000);
