/**
 * The `app://rozgar/` scheme handler (B0-B03/B0-B04). Serves only regular files inside the built
 * renderer directory, with a strict CSP header and correct MIME types. Kept free of `electron`
 * imports (it uses the fetch `Request`/`Response` types `protocol.handle` works with) so it can be
 * unit tested in Node.
 */
import { realpath, readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, sep } from 'node:path';
import { APP_HOST, APP_SCHEME } from './security';

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
};

/** MIME type for a served file, or null when the extension is not one the renderer uses. */
export function mimeTypeFor(filePath: string): string | null {
  return MIME_TYPES[extname(filePath).toLowerCase()] ?? null;
}

/**
 * Maps an `app://rozgar/...` URL to a path inside `rootDir`, or null when the URL is not ours or
 * the path is not a plain relative file path (traversal, encoded traversal, absolute paths,
 * backslashes, drive letters, NUL, empty segments). Symlinks are checked separately (they need I/O).
 */
export function resolveAppPath(rootDir: string, requestUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return null;
  }
  if (url.protocol !== `${APP_SCHEME}:` || url.host !== APP_HOST || url.username || url.password) {
    return null;
  }
  const rawPath = url.pathname === '/' || url.pathname === '' ? '/index.html' : url.pathname;
  if (!rawPath.startsWith('/')) return null;
  const segments: string[] = [];
  for (const raw of rawPath.slice(1).split('/')) {
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (
      segment === '' ||
      segment === '.' ||
      segment === '..' ||
      /[\\/:\0]/.test(segment) ||
      segment.trim() !== segment ||
      segment.endsWith('.') // Windows strips trailing dots: `index.html.` would alias `index.html`
    ) {
      return null;
    }
    segments.push(segment);
  }
  const resolved = join(rootDir, ...segments);
  const rel = relative(rootDir, resolved);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null;
  return resolved;
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel);
}

export interface AppProtocolOptions {
  /** The built renderer directory (`out/renderer`). */
  rootDir: string;
  /** Content-Security-Policy header value for every response. */
  csp: string;
}

function textResponse(status: number, csp: string): Response {
  return new Response(status === 404 ? 'Not found' : 'Forbidden', {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/** Builds the `protocol.handle('app', ...)` handler. */
export function createAppProtocolHandler(options: AppProtocolOptions): (request: Request) => Promise<Response> {
  const { rootDir, csp } = options;
  let realRoot: Promise<string> | null = null;

  return async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return textResponse(403, csp);
    const filePath = resolveAppPath(rootDir, request.url);
    if (!filePath) return textResponse(403, csp);
    const mime = mimeTypeFor(filePath);
    if (!mime) return textResponse(403, csp);
    try {
      realRoot ??= realpath(rootDir);
      const [root, real] = await Promise.all([realRoot, realpath(filePath)]);
      if (!isInside(root, real)) return textResponse(403, csp); // symlink escape
      if (!(await stat(real)).isFile()) return textResponse(404, csp);
      const body = request.method === 'HEAD' ? null : await readFile(real);
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Content-Security-Policy': csp,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-cache',
        },
      });
    } catch {
      realRoot = null; // e.g. the root itself was missing; retry next time
      return textResponse(404, csp);
    }
  };
}
