/**
 * Google OAuth 2.0 for installed apps (SECURITY §4.7) over the shared `HttpClient`; no Google SDK.
 * Endpoints are fixed constants on the allowlist (`accounts.google.com`, `oauth2.googleapis.com`).
 */
import { z } from 'zod';
import { GMAIL_COMPOSE_SCOPE } from '../../shared/contracts/ipc';
import type { HttpClient } from '../../shared/contracts/job';
import { GmailError } from './errors';

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const GMAIL_SCOPES = [GMAIL_COMPOSE_SCOPE] as const;

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

/** Desktop client IDs look like `1234-abc.apps.googleusercontent.com`. */
export const CLIENT_ID_PATTERN = /^[0-9]{6,30}-[a-z0-9]{10,64}\.apps\.googleusercontent\.com$/;
export const CLIENT_SECRET_PATTERN = /^[A-Za-z0-9_-]{10,100}$/;

export function validateOAuthClient(client: OAuthClient | null): OAuthClient {
  if (!client || !client.clientId || !client.clientSecret) {
    throw new GmailError('not_configured', 'Add your Google OAuth client ID and secret first (see the Gmail setup guide).');
  }
  const clientId = client.clientId.trim();
  const clientSecret = client.clientSecret.trim();
  if (!CLIENT_ID_PATTERN.test(clientId)) {
    throw new GmailError('not_configured', 'The Google client ID does not look right. It ends with .apps.googleusercontent.com.');
  }
  if (!CLIENT_SECRET_PATTERN.test(clientSecret)) {
    throw new GmailError('not_configured', 'The Google client secret does not look right. Copy it again from Google Cloud.');
  }
  return { clientId, clientSecret };
}

export function buildAuthUrl(p: { clientId: string; redirectUri: string; state: string; codeChallenge: string }): string {
  const q = new URLSearchParams({
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    response_type: 'code',
    scope: GMAIL_SCOPES.join(' '),
    code_challenge: p.codeChallenge,
    code_challenge_method: 'S256',
    state: p.state,
    // A refresh token, and a fresh consent screen so Google issues one again on reconnect.
    access_type: 'offline',
    prompt: 'consent',
  });
  return `${GOOGLE_AUTH_URL}?${q.toString()}`;
}

const TokenResponseSchema = z.object({
  access_token: z.string().min(1).max(4096),
  expires_in: z.number().int().positive().max(86_400),
  token_type: z.string().regex(/^bearer$/i),
  scope: z.string().max(2000).optional(),
  refresh_token: z.string().min(1).max(4096).optional(),
});
export type TokenResponse = z.infer<typeof TokenResponseSchema>;

const TokenErrorSchema = z.object({ error: z.string().max(100) }).loose();

export class TokenEndpointError extends GmailError {
  constructor(
    readonly oauthError: string,
    message: string,
  ) {
    super(oauthError === 'invalid_grant' ? 'reconnect_needed' : 'failed', message);
  }
}

async function postToken(http: HttpClient, body: Record<string, string>): Promise<TokenResponse> {
  let res;
  try {
    // RFC 6749 §4.1.3: application/x-www-form-urlencoded (B2-03).
    res = await http.postForm(GOOGLE_TOKEN_URL, body, { timeoutMs: 20_000 });
  } catch {
    throw new GmailError('failed', 'Could not reach Google. Check your internet connection.');
  }
  if (res.status !== 200) {
    const err = TokenErrorSchema.safeParse(res.body);
    const code = err.success ? err.data.error : `http_${res.status}`;
    if (code === 'invalid_grant') throw new TokenEndpointError(code, 'Google no longer accepts this sign-in. Connect Gmail again.');
    if (code === 'invalid_client' || code === 'unauthorized_client') {
      throw new TokenEndpointError(code, 'Google rejected the OAuth client ID or secret. Check them in Settings.');
    }
    throw new TokenEndpointError(code, 'Google did not accept the sign-in. Try again.');
  }
  const parsed = TokenResponseSchema.safeParse(res.body);
  if (!parsed.success) throw new GmailError('failed', 'Google sent an unexpected answer. Try again.');
  return parsed.data;
}

export function exchangeCode(
  http: HttpClient,
  p: OAuthClient & { code: string; codeVerifier: string; redirectUri: string },
): Promise<TokenResponse> {
  return postToken(http, {
    grant_type: 'authorization_code',
    code: p.code,
    code_verifier: p.codeVerifier,
    redirect_uri: p.redirectUri,
    client_id: p.clientId,
    client_secret: p.clientSecret,
  });
}

export function refreshAccessToken(http: HttpClient, p: OAuthClient & { refreshToken: string }): Promise<TokenResponse> {
  return postToken(http, {
    grant_type: 'refresh_token',
    refresh_token: p.refreshToken,
    client_id: p.clientId,
    client_secret: p.clientSecret,
  });
}

/**
 * Revokes a token at Google. Resolves true only when the token is known to be dead there: Google
 * confirmed (200), or answered 400 `invalid_token` (already revoked or expired). Every other answer
 * (another 400 such as `invalid_request`, 5xx, no network) is "not revoked" (B2-B07): the caller
 * must not tell the user the access is gone.
 */
export async function revokeToken(http: HttpClient, token: string): Promise<boolean> {
  try {
    // RFC 7009: the token goes in a form body, never in the URL.
    const res = await http.postForm(GOOGLE_REVOKE_URL, { token }, { timeoutMs: 15_000 });
    if (res.status === 200) return true;
    if (res.status !== 400) return false;
    const err = TokenErrorSchema.safeParse(res.body);
    return err.success && err.data.error === 'invalid_token';
  } catch {
    return false;
  }
}

/** True when a token response's scopes are exactly what Rozgar may hold: `gmail.compose`, nothing else. */
export function isComposeOnly(scopes: readonly string[]): boolean {
  return scopes.includes(GMAIL_COMPOSE_SCOPE) && scopes.every((s) => s === GMAIL_COMPOSE_SCOPE);
}

/** Scopes from a token response (space separated). */
export function grantedScopes(token: TokenResponse): string[] {
  return (token.scope ?? '').split(/\s+/).filter((s) => s.length > 0);
}

/**
 * `GmailServiceDeps.clientCredentials` backed by the secrets store (`gmail_client_id`,
 * `gmail_client_secret`, saved by the user through `secrets.set`). Null until both are saved.
 */
export function clientCredentialsFromSecrets(secrets: {
  getForUse(name: 'gmail_client_id' | 'gmail_client_secret'): Promise<string | null>;
}): () => Promise<OAuthClient | null> {
  return async () => {
    const clientId = await secrets.getForUse('gmail_client_id');
    const clientSecret = await secrets.getForUse('gmail_client_secret');
    return clientId && clientSecret ? { clientId, clientSecret } : null;
  };
}
