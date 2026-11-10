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

/**
 * Where the renderer is loaded from. In production it's the bundled `index.html` (a `file:` URL);
 * in development it's the Vite dev server (`http://localhost:<port>`).
 */
export type RendererLocation = { kind: 'file'; fileUrl: string } | { kind: 'dev'; origin: string };

/**
 * True when `frameUrl` belongs to the app's own renderer page. Hash and query are ignored; for
 * `file:` the full path must match exactly, so other local files are not trusted.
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
  const expected = new URL(location.fileUrl);
  return url.protocol === 'file:' && url.host === expected.host && url.pathname === expected.pathname;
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
