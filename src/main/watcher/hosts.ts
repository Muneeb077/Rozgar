/**
 * M5-3: host rules of the careers-page watcher.
 * - The `www.` / apex twin of a host (a redirect between the two is the same site).
 * - Hosts the watcher never fetches: job aggregators and LinkedIn (user decision 2026-12-04).
 * - Politeness: per host one request at a time and at least {@link DEFAULT_HOST_SPACING_MS} between
 *   two requests; a `Retry-After` pushes the host's next slot out.
 */
import { normalizeAllowedHost } from '../net/allowlist';
import { isAggregatorHost } from '../sources/junk-rules';

export const DEFAULT_HOST_SPACING_MS = 2_000;

/** The `www.` twin of an apex host, or the apex of a `www.` host; null when not a valid host. */
export function twinHost(host: string): string | null {
  const h = host.toLowerCase();
  const twin = h.startsWith('www.') ? h.slice(4) : `www.${h}`;
  if (!twin.includes('.')) return null;
  return normalizeAllowedHost(twin);
}

/** Same host, or its `www.` / apex twin. */
export function isSameSite(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x === y || twinHost(x) === y;
}

/**
 * Hosts the watcher never requests: job aggregators and LinkedIn. B5-A02: the same predicate as the
 * import classifier's `job_aggregator` (`isAggregatorHost` in `sources/junk-rules.ts`), so a ticked
 * review row or a pasted link on such a host is never fetched. Case and trailing dots are ignored.
 */
export function isNeverFetchHost(host: string): boolean {
  return isAggregatorHost(host);
}

export interface GateClock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/**
 * Per-host politeness for one run. A page job `claim`s its host (one job per host at a time) and
 * calls `turn` before each request to that host.
 */
export class HostGate {
  readonly #busy = new Set<string>();
  readonly #next = new Map<string, number>();

  constructor(
    private readonly clock: GateClock,
    private readonly spacingMs: number = DEFAULT_HOST_SPACING_MS,
  ) {}

  isBusy(host: string): boolean {
    return this.#busy.has(host);
  }

  /** When the host's next request may go out (ms since epoch). */
  readyAt(host: string): number {
    return this.#next.get(host) ?? 0;
  }

  claim(host: string): void {
    this.#busy.add(host);
  }

  release(host: string): void {
    this.#busy.delete(host);
  }

  /** No request to `host` before `atMs` (Retry-After). */
  deferUntil(host: string, atMs: number): void {
    this.#next.set(host, Math.max(this.readyAt(host), atMs));
  }

  /** Waits for the host's slot, then reserves the next one `spacingMs` later. */
  async turn(host: string, signal?: AbortSignal): Promise<void> {
    const wait = this.readyAt(host) - this.clock.now();
    if (wait > 0) await this.clock.sleep(wait, signal);
    this.#next.set(host, Math.max(this.readyAt(host), this.clock.now() + this.spacingMs));
  }
}
