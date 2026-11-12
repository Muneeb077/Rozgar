/**
 * Errors raised by Rozgar's HTTP clients. Messages name the host at most, never the full URL (Jooble
 * keeps its API key in the path) and never request/response bodies.
 */
export const HTTP_ERROR_CODES = [
  /** Not `https:` (or not `http://127.0.0.1` for the loopback client), credentials, odd port. */
  'BLOCKED_URL',
  /** Host not on the allowlist (SYSTEM_DESIGN §5.2). */
  'BLOCKED_HOST',
  /** The host resolved to a loopback / private / reserved address. */
  'BLOCKED_ADDRESS',
  /** DNS lookup failed or returned nothing. */
  'DNS_FAILED',
  'TIMEOUT',
  /** The caller's AbortSignal fired. */
  'ABORTED',
  /** Response (or request) body over the size cap. */
  'TOO_LARGE',
  'TOO_MANY_REDIRECTS',
  /** Connection, TLS or protocol failure. */
  'NETWORK',
] as const;
export type HttpErrorCode = (typeof HTTP_ERROR_CODES)[number];

export class HttpClientError extends Error {
  constructor(
    readonly code: HttpErrorCode,
    message: string,
    /** Host of the request that failed, when known. */
    readonly host: string | null = null,
  ) {
    super(message);
    this.name = 'HttpClientError';
  }
}

export function isHttpClientError(err: unknown, code?: HttpErrorCode): err is HttpClientError {
  return err instanceof HttpClientError && (code === undefined || err.code === code);
}
