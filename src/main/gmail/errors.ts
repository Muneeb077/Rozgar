export const GMAIL_ERROR_CODES = [
  /** No OAuth client ID/secret saved yet (docs/setup/GMAIL.md). */
  'not_configured',
  'not_connected',
  /** The refresh token was rejected (Testing apps: after ~7 days). Connect again. */
  'reconnect_needed',
  /** The user denied access or closed the flow. */
  'denied',
  'timeout',
  /** A sign-in is already waiting in the browser. */
  'busy',
  /** The user did not grant `gmail.compose`, or Google granted something else. */
  'scope',
  /** Bad draft input (address, subject, attachment). */
  'invalid_input',
  'failed',
] as const;
export type GmailErrorCode = (typeof GMAIL_ERROR_CODES)[number];

/** User-facing Gmail failure. Messages never contain tokens, codes, client secrets or URLs. */
export class GmailError extends Error {
  constructor(
    readonly code: GmailErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'GmailError';
  }
}
