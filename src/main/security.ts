/**
 * Pure helpers for Electron hardening (SECURITY §4.4). Kept free of `electron` imports so they can be
 * unit tested in Node.
 */

/** Only plain `https:` links may be handed to the system browser. */
export function isSafeExternalUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && url.username === '' && url.password === '' && url.hostname !== '';
  } catch {
    return false;
  }
}

/** Privileged custom scheme the production renderer is served from (B0-B03/B0-B04). */
export const APP_SCHEME = 'app';
export const APP_HOST = 'rozgar';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
export const APP_INDEX_URL = `${APP_ORIGIN}/index.html`;

/**
 * Where the renderer is loaded from. In production it's `app://rozgar/` (served by
 * `src/main/protocol.ts` from the built renderer dir); in development it's the Vite dev server
 * (`http://localhost:<port>`).
 */
export type RendererLocation = { kind: 'app' } | { kind: 'dev'; origin: string };

/**
 * True when `frameUrl` belongs to the app's own renderer. Production: exact origin `app://rozgar`
 * (no credentials, no port) — the scheme only ever serves files from the renderer dir, so the
 * install path plays no part. Development: exact dev-server origin.
 */
export function isTrustedRendererUrl(frameUrl: string, location: RendererLocation): boolean {
  let url: URL;
  try {
    url = new URL(frameUrl);
  } catch {
    return false;
  }
  if (location.kind === 'dev') {
    return url.origin === new URL(location.origin).origin;
  }
  // Node's URL reports origin "null" for non-special schemes, so compare the parts.
  return (
    url.protocol === `${APP_SCHEME}:` &&
    url.host === APP_HOST &&
    url.username === '' &&
    url.password === ''
  );
}

/**
 * The dev server URL from `ELECTRON_RENDERER_URL`, accepted only when it is plain http on loopback
 * (`localhost` / `127.0.0.1`) with an explicit port. Anything else is ignored.
 */
export function parseDevServerUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'http:' || !loopback || url.port === '' || url.username || url.password) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

export interface CspOptions {
  /** Dev server origin, e.g. `http://localhost:5173`. Omit in production. */
  devServerOrigin?: string;
  /**
   * `meta` (default) omits `frame-ancestors`, which browsers ignore (with a console warning) in a
   * <meta> policy; `header` includes it.
   */
  delivery?: 'meta' | 'header';
}

/**
 * Content-Security-Policy for the renderer. Production is fully `'self'`; development additionally
 * allows the Vite dev server origin and its HMR websocket, plus inline styles Vite injects for CSS.
 */
export function buildCsp(options: CspOptions = {}): string {
  const dev = options.devServerOrigin ? new URL(options.devServerOrigin) : null;
  const devHttp = dev ? dev.origin : '';
  const devWs = dev ? `${dev.protocol === 'https:' ? 'wss:' : 'ws:'}//${dev.host}` : '';
  const directives: [string, string[]][] = [
    ['default-src', ["'self'"]],
    ['script-src', ["'self'", devHttp]],
    ['style-src', ["'self'", ...(dev ? ["'unsafe-inline'"] : [])]],
    ['img-src', ["'self'", 'data:']],
    ['font-src', ["'self'"]],
    ['connect-src', ["'self'", devHttp, devWs]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'none'"]],
    ['form-action', ["'none'"]],
    ['frame-src', ["'none'"]],
  ];
  if (options.delivery === 'header') directives.push(['frame-ancestors', ["'none'"]]);
  return directives
    .map(([name, values]) => `${name} ${values.filter(Boolean).join(' ')}`)
    .join('; ');
}
