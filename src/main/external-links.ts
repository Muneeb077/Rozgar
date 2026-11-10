/**
 * External links (B0-B01). The renderer can only open a link through the explicit
 * `app.openExternal({ url })` channel; navigation and `window.open` never open anything. Main allows
 * only https without credentials, rate-limits requests, and asks the user to confirm (showing the
 * host) unless the host is a known job board / ATS. Free of `electron` imports for unit tests; the
 * dialog and `shell.openExternal` are injected.
 */
import { IpcHandlerError } from './ipc/router';
import { isSafeExternalUrl } from './security';

/** Hosts (and their subdomains) that open without a confirmation dialog. */
export const EXTERNAL_LINK_ALLOWLIST: readonly string[] = Object.freeze([
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'adzuna.ca',
  'adzuna.com',
  'jooble.org',
  'jobbank.gc.ca',
  'linkedin.com',
  'indeed.com',
  'myworkdayjobs.com',
  'github.com',
]);

export const EXTERNAL_LINK_MAX_PER_WINDOW = 3;
export const EXTERNAL_LINK_WINDOW_MS = 60_000;

/** True when `host` equals an allowlisted domain or is a subdomain of one. */
export function isAllowlistedHost(host: string, allowlist: readonly string[]): boolean {
  const h = host.toLowerCase();
  return allowlist.some((domain) => {
    const d = domain.toLowerCase();
    return h === d || h.endsWith(`.${d}`);
  });
}

/** Sliding-window limiter: at most `max` acquisitions in any `windowMs`. */
export function createRateLimiter(max: number, windowMs: number, now: () => number = Date.now) {
  const stamps: number[] = [];
  return {
    tryAcquire(): boolean {
      const t = now();
      while (stamps.length > 0 && t - stamps[0]! >= windowMs) stamps.shift();
      if (stamps.length >= max) return false;
      stamps.push(t);
      return true;
    },
  };
}

export interface ExternalLinkDeps {
  /** Opens the URL in the system browser (`shell.openExternal`). */
  openExternal: (url: string) => Promise<void>;
  /** Native confirm dialog; resolves true when the user chose to open. Must show `host`. */
  confirm: (host: string, url: string) => Promise<boolean>;
  /** Extra hosts that skip the dialog (e.g. the user's portfolio host, added later). */
  extraAllowedHosts?: () => readonly string[];
  now?: () => number;
  maxPerWindow?: number;
  windowMs?: number;
}

/** Handler for `app.openExternal`. Throws `IpcHandlerError` (code FAILED) for refused links. */
export function createExternalLinkOpener(deps: ExternalLinkDeps) {
  const limiter = createRateLimiter(
    deps.maxPerWindow ?? EXTERNAL_LINK_MAX_PER_WINDOW,
    deps.windowMs ?? EXTERNAL_LINK_WINDOW_MS,
    deps.now,
  );
  let pending = false;

  return async (rawUrl: string): Promise<{ opened: boolean }> => {
    // Every request counts, so a hostile renderer cannot flood dialogs either.
    if (!limiter.tryAcquire()) {
      throw new IpcHandlerError('Too many links opened. Try again in a minute.');
    }
    if (!isSafeExternalUrl(rawUrl)) {
      throw new IpcHandlerError('Only https links can be opened.');
    }
    const url = new URL(rawUrl);
    const allowlist = [...EXTERNAL_LINK_ALLOWLIST, ...(deps.extraAllowedHosts?.() ?? [])];
    if (!isAllowlistedHost(url.hostname, allowlist)) {
      if (pending) throw new IpcHandlerError('Another link is waiting for confirmation.');
      pending = true;
      let ok: boolean;
      try {
        ok = await deps.confirm(url.hostname, url.href);
      } finally {
        pending = false;
      }
      if (!ok) return { opened: false };
    }
    await deps.openExternal(url.href);
    return { opened: true };
  };
}
