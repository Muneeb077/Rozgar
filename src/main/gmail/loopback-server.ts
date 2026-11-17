/**
 * The OAuth loopback redirect receiver (RFC 8252 §7.3, SECURITY §4.7): a one-shot HTTP server on
 * `127.0.0.1:<port chosen by the OS>` that waits for Google's redirect with `code` and `state`.
 *
 * - Binds 127.0.0.1 only (never 0.0.0.0 / `localhost`), random port.
 * - Accepts only `GET /` with `Host: 127.0.0.1:<port>` (DNS-rebinding: a page on another origin that
 *   resolves to 127.0.0.1 sends its own Host header and is refused).
 * - `state` must match (constant time). Any other request (wrong or missing state, other method,
 *   path or Host, malformed code) gets an error page and the wait goes on, however many arrive
 *   (B2-B08): a web page or local process flooding the port cannot end the user's sign-in. Only a
 *   state-valid callback, the timeout or the caller (close / abort) ends the flow.
 * - The first request with the right state and a well-formed code or error ends the flow and closes
 *   the server.
 * - Pages never reflect input; strict CSP, no referrer, no caching.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { GmailError } from './errors';
import { safeEqual } from './pkce';

export const LOOPBACK_HOST = '127.0.0.1';
export const DEFAULT_CALLBACK_TIMEOUT_MS = 5 * 60_000;
const MAX_CODE_LENGTH = 2048;

export interface CallbackResult {
  code: string;
}

export interface LoopbackReceiver {
  /** `http://127.0.0.1:<port>/`, exactly what goes into `redirect_uri`. */
  readonly redirectUri: string;
  readonly port: number;
  /** Resolves with the code, or rejects with a GmailError (denied, timeout, cancelled). */
  readonly result: Promise<CallbackResult>;
  close(): void;
}

const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  connection: 'close',
};

function page(title: string, text: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Rozgar</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.4rem">${title}</h1><p>${text}</p></body></html>`;
}

export const PAGE_SUCCESS = page('Gmail is connected', 'You can close this tab and go back to Rozgar.');
export const PAGE_DENIED = page('Gmail was not connected', 'Rozgar did not get access. You can close this tab and try again in Rozgar.');
const PAGE_INVALID = page('This sign-in link is not valid', 'Start again from Rozgar.');

function send(res: ServerResponse, status: number, body: string, extra: Record<string, string> = {}): void {
  res.writeHead(status, { ...PAGE_HEADERS, ...extra });
  res.end(body);
}

export interface StartReceiverOptions {
  state: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export async function startLoopbackReceiver(options: StartReceiverOptions): Promise<LoopbackReceiver> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CALLBACK_TIMEOUT_MS;
  let settle!: { resolve: (r: CallbackResult) => void; reject: (e: Error) => void };
  const result = new Promise<CallbackResult>((resolve, reject) => (settle = { resolve, reject }));
  // Never an unhandled rejection if the caller stops listening early.
  result.catch(() => undefined);

  let done = false;
  let port = 0;
  // Assigned once the server listens.
  // eslint-disable-next-line prefer-const
  let timer: NodeJS.Timeout | undefined;

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => handle(req, res));
  server.headersTimeout = 10_000;
  server.requestTimeout = 10_000;
  server.maxHeadersCount = 50;

  function finish(err: Error | null, value?: CallbackResult): void {
    if (done) return;
    done = true;
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
    server.close();
    server.closeAllConnections?.();
    if (err) settle.reject(err);
    else settle.resolve(value!);
  }

  function rejectRequest(res: ServerResponse, status: number): void {
    // Answered and forgotten: bad requests are never counted towards ending the flow.
    send(res, status, PAGE_INVALID, status === 405 ? { allow: 'GET' } : {});
  }

  function handle(req: IncomingMessage, res: ServerResponse): void {
    if (done) {
      send(res, 410, PAGE_INVALID);
      return;
    }
    if (req.method !== 'GET') return rejectRequest(res, 405);
    if (req.headers.host !== `${LOOPBACK_HOST}:${port}`) return rejectRequest(res, 400);
    let url: URL;
    try {
      url = new URL(req.url ?? '', `http://${LOOPBACK_HOST}:${port}`);
    } catch {
      return rejectRequest(res, 400);
    }
    if (url.pathname !== '/') return rejectRequest(res, 404);
    const params = url.searchParams;
    const states = params.getAll('state');
    if (states.length !== 1 || !safeEqual(states[0]!, options.state)) return rejectRequest(res, 400);
    const error = params.get('error');
    const codes = params.getAll('code');
    if (error !== null) {
      send(res, 200, PAGE_DENIED);
      finish(
        new GmailError('denied', error === 'access_denied' ? 'Gmail access was not granted.' : 'Google did not complete the sign-in.'),
      );
      return;
    }
    const code = codes[0];
    if (codes.length !== 1 || code === undefined || code.length === 0 || code.length > MAX_CODE_LENGTH || !/^[\x21-\x7e]+$/.test(code)) {
      return rejectRequest(res, 400);
    }
    send(res, 200, PAGE_SUCCESS);
    finish(null, { code });
  }

  function onAbort(): void {
    finish(new GmailError('denied', 'The Gmail sign-in was cancelled.'));
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: LOOPBACK_HOST, port: 0, exclusive: true }, () => {
      server.off('error', reject);
      resolve();
    });
  });
  port = (server.address() as AddressInfo).port;
  server.on('error', () => finish(new GmailError('failed', 'The sign-in page stopped working. Try again.')));

  timer = setTimeout(() => finish(new GmailError('timeout', 'The Gmail sign-in timed out. Try again.')), timeoutMs);
  timer.unref?.();
  if (options.signal?.aborted) onAbort();
  else options.signal?.addEventListener('abort', onAbort, { once: true });

  return {
    redirectUri: `http://${LOOPBACK_HOST}:${port}/`,
    port,
    result,
    close: () => finish(new GmailError('denied', 'The Gmail sign-in was cancelled.')),
  };
}
