/**
 * Outbound host allowlist (SYSTEM_DESIGN §5.2, SECURITY §4.9). Exact host names only: no wildcards,
 * no subdomains, no IP literals. The user's portfolio host (and any later, user-supplied host) is
 * added per client with `HttpClient.withAllowedHosts`, never globally.
 */
import { isPublicHostname } from '../../shared/contracts/common';

export const DEFAULT_ALLOWED_HOSTS = [
  'boards-api.greenhouse.io',
  'api.lever.co',
  'api.ashbyhq.com',
  // M5-2: fixed API hosts of SmartRecruiters and Workable. Recruitee and Workday hosts are per
  // company and are only added for one discovery run (`withAllowedHosts`), never here.
  'api.smartrecruiters.com',
  'apply.workable.com',
  'api.adzuna.com',
  'jooble.org',
  'open.canada.ca',
  'api.anthropic.com',
  'gmail.googleapis.com',
  'oauth2.googleapis.com',
  'accounts.google.com',
  'api.github.com',
] as const;

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
/** A bare ASCII (punycode) DNS name: letters, digits, hyphens and dots, optional trailing dot. */
const BARE_HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.?$/i;

/**
 * Canonical form of a host for the allowlist (lower case, no trailing dot), or null if it is not a
 * bare, acceptable public DNS name. IDNs must be given in punycode (`xn--...`).
 */
export function normalizeAllowedHost(host: string): string | null {
  if (typeof host !== 'string' || host.length === 0 || host.length > 253) return null;
  // Only bare host names: no userinfo, port, path, query, fragment, backslash, spaces or Unicode, so
  // the host a caller checked is exactly the host that gets allowed (B1-B09).
  if (!BARE_HOST.test(host)) return null;
  let h: string;
  try {
    h = new URL(`https://${host}/`).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (h.endsWith('.')) h = h.slice(0, -1);
  if (h.startsWith('[') || IPV4.test(h)) return null;
  return isPublicHostname(h) ? h : null;
}

export class HostAllowlist {
  readonly #hosts: ReadonlySet<string>;

  constructor(hosts: Iterable<string>) {
    const set = new Set<string>();
    for (const host of hosts) {
      const n = normalizeAllowedHost(host);
      if (n === null) throw new TypeError('Invalid allowlist host');
      set.add(n);
    }
    this.#hosts = set;
  }

  /** `hostname` as returned by `new URL().hostname`. */
  has(hostname: string): boolean {
    let h = hostname.toLowerCase();
    if (h.endsWith('.')) h = h.slice(0, -1);
    return this.#hosts.has(h);
  }

  /** A new allowlist with extra hosts; invalid hosts throw. */
  with(hosts: Iterable<string>): HostAllowlist {
    return new HostAllowlist([...this.#hosts, ...hosts]);
  }

  list(): string[] {
    return [...this.#hosts].sort();
  }
}
