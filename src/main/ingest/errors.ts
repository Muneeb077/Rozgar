/**
 * Fatal ingestion failures (nothing could be imported). Partial problems are warnings in the
 * `ImportResult` instead. Messages are user-facing: they may name a host or a GitHub user, never a
 * token, a full URL with query, or fetched content.
 */
import { isHttpClientError } from '../net/errors';

export const INGEST_ERROR_CODES = [
  'invalid_input',
  'not_found',
  'unauthorized',
  'rate_limited',
  'blocked',
  'network',
  'too_large',
  'unsupported',
  'aborted',
] as const;
export type IngestErrorCode = (typeof INGEST_ERROR_CODES)[number];

export class IngestError extends Error {
  constructor(
    readonly code: IngestErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'IngestError';
  }
}

export function isIngestError(err: unknown): err is IngestError {
  return err instanceof IngestError;
}

/** Maps an `HttpClientError` (or anything else thrown by a request) to an `IngestError`. */
export function fromHttpError(err: unknown, what: string): IngestError {
  if (isIngestError(err)) return err;
  if (isHttpClientError(err)) {
    switch (err.code) {
      case 'ABORTED':
        return new IngestError('aborted', `${what}: cancelled`);
      case 'BLOCKED_HOST':
        return new IngestError(
          'blocked',
          `${what}: blocked a request to ${err.host ?? 'another host'} (only the site's own host is allowed)`,
        );
      case 'BLOCKED_URL':
      case 'BLOCKED_ADDRESS':
        return new IngestError('blocked', `${what}: the request was blocked by the network policy`);
      case 'TOO_MANY_REDIRECTS':
        return new IngestError('blocked', `${what}: too many redirects`);
      case 'TOO_LARGE':
        return new IngestError('too_large', `${what}: the response is too large`);
      case 'TIMEOUT':
        return new IngestError('network', `${what}: the request timed out`);
      case 'DNS_FAILED':
        return new IngestError('network', `${what}: the host could not be resolved`);
      case 'NETWORK':
        return new IngestError('network', `${what}: network error`);
    }
  }
  return new IngestError('network', `${what}: request failed`);
}
