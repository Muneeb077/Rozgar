/**
 * Gmail integration (SYSTEM_DESIGN §3.3, SECURITY §4.7): connect with OAuth (system browser, PKCE,
 * loopback redirect, state), create drafts, disconnect with revoke.
 *
 * Rozgar never sends mail. The only Gmail API calls in this codebase are `users.getProfile` (the
 * connected address) and `users.drafts.create`; a test and a lint rule fail on any send endpoint.
 *
 * Tokens: the refresh token lives in the keychain-wrapped token store; the access token only in this
 * object's memory, refreshed on demand.
 */
import { z } from 'zod';
import { GMAIL_COMPOSE_SCOPE, type GmailStatus } from '../../shared/contracts/ipc';
import type { HttpClient } from '../../shared/contracts/job';
import type { Logger } from '../log/logger';
import { GmailError } from './errors';
import { DEFAULT_CALLBACK_TIMEOUT_MS, startLoopbackReceiver } from './loopback-server';
import { buildMimeMessage, toGmailRaw, type DraftInput } from './mime';
import {
  buildAuthUrl,
  exchangeCode,
  grantedScopes,
  isComposeOnly,
  refreshAccessToken,
  revokeToken,
  TokenEndpointError,
  validateOAuthClient,
  type OAuthClient,
} from './oauth';
import { codeChallengeS256, createCodeVerifier, createState } from './pkce';
import { MAX_UNREVOKED_TOKENS, type GmailTokenStore, type StoredGmailAccount } from './token-store';

export const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
export const GMAIL_PROFILE_URL = `${GMAIL_API}/profile`;
export const GMAIL_DRAFTS_URL = `${GMAIL_API}/drafts`;

/** Google expires refresh tokens of apps in "Testing" status 7 days after they are issued. */
export const TESTING_TOKEN_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
/** Refresh the access token this long before it expires. */
const ACCESS_TOKEN_MARGIN_MS = 60_000;

export interface GmailServiceDeps {
  http: HttpClient;
  store: GmailTokenStore;
  /** The user's own Desktop OAuth client (docs/setup/GMAIL.md); null when not saved. */
  clientCredentials: () => Promise<OAuthClient | null>;
  /** Opens the system browser (production: `shell.openExternal`). */
  openExternal: (url: string) => Promise<void>;
  now?: () => Date;
  callbackTimeoutMs?: number;
  log?: Logger;
}

export interface CreatedDraft {
  draftId: string;
  messageId: string | null;
}

export interface GmailService {
  /** Loads the stored account (call once at startup, after the core). */
  init(): Promise<void>;
  status(): GmailStatus;
  connect(options?: { signal?: AbortSignal }): Promise<{ connected: true; email: string }>;
  /**
   * Revokes at Google and deletes the local token (always). `revoked` is false when Google did not
   * confirm for the current token or for an older one still waiting for a revoke retry; the caller
   * must tell the user (Google Account, Security, Third-party access).
   */
  disconnect(): Promise<{ revoked: boolean }>;
  /** `users.drafts.create` only. */
  createDraft(input: DraftInput): Promise<CreatedDraft>;
  /** For the data wipe: revoke and delete; never throws. `revoked` as in {@link disconnect}. */
  wipe(): Promise<{ revoked: boolean }>;
}

const ProfileSchema = z.object({ emailAddress: z.string().min(3).max(320) }).loose();
const DraftSchema = z.object({ id: z.string().min(1).max(200), message: z.object({ id: z.string().max(200) }).loose().optional() }).loose();

export function createGmailService(deps: GmailServiceDeps): GmailService {
  const now = deps.now ?? (() => new Date());
  let account: StoredGmailAccount | null = null;
  let access: { token: string; expiresAt: number } | null = null;
  let connecting = false;

  async function credentials(): Promise<OAuthClient> {
    return validateOAuthClient(await deps.clientCredentials());
  }

  async function fetchEmail(accessToken: string): Promise<string> {
    let res;
    try {
      res = await deps.http.getJson(GMAIL_PROFILE_URL, { headers: { authorization: `Bearer ${accessToken}` }, timeoutMs: 20_000 });
    } catch {
      throw new GmailError('failed', 'Could not reach Gmail. Check your internet connection.');
    }
    const parsed = ProfileSchema.safeParse(res.body);
    if (res.status !== 200 || !parsed.success) throw new GmailError('failed', 'Gmail did not return your account address. Try again.');
    return parsed.data.emailAddress;
  }

  /** Revokes each token at Google; returns the ones Google did not confirm. */
  async function revokeAll(tokens: readonly string[]): Promise<string[]> {
    const left: string[] = [];
    for (const t of new Set(tokens)) if (!(await revokeToken(deps.http, t))) left.push(t);
    return left;
  }

  async function markReconnectNeeded(): Promise<void> {
    access = null;
    if (!account || account.reconnectNeeded) return;
    account = { ...account, reconnectNeeded: true };
    try {
      await deps.store.save(account);
    } catch {
      /* status still shows it for this session */
    }
  }

  async function accessToken(forceRefresh = false): Promise<string> {
    if (!account) throw new GmailError('not_connected', 'Gmail is not connected.');
    if (!forceRefresh && access && access.expiresAt - ACCESS_TOKEN_MARGIN_MS > now().getTime()) return access.token;
    const client = await credentials();
    try {
      const refreshToken = account.refreshToken;
      const t = await refreshAccessToken(deps.http, { ...client, refreshToken });
      // The grant is re-checked on every refresh, like at sign-in: Rozgar holds gmail.compose and
      // nothing else. (RFC 6749 §6: `scope` may be left out when unchanged.)
      if (t.scope !== undefined && !isComposeOnly(grantedScopes(t))) {
        deps.log?.warn('gmail refresh returned unexpected scopes');
        // Hand the grant back; if that fails the token stays stored for the retry on disconnect.
        await revokeToken(deps.http, refreshToken);
        await markReconnectNeeded();
        throw new GmailError('scope', 'Google changed the access Rozgar has to Gmail, so Rozgar stopped using it. Connect Gmail again.');
      }
      access = { token: t.access_token, expiresAt: now().getTime() + t.expires_in * 1000 };
      return t.access_token;
    } catch (err) {
      if (err instanceof GmailError && err.code === 'reconnect_needed') {
        deps.log?.warn('gmail refresh token rejected');
        await markReconnectNeeded();
        throw new GmailError('reconnect_needed', 'Gmail needs to be connected again (Google ends test-app sign-ins after 7 days).');
      }
      throw err;
    }
  }

  const service: GmailService = {
    async init() {
      account = await deps.store.load();
    },

    status() {
      if (!account) return { connected: false, scopes: [], reconnectNeeded: false };
      const age = now().getTime() - Date.parse(account.connectedAt);
      return {
        connected: true,
        email: account.email,
        connectedAt: account.connectedAt,
        scopes: [...account.scopes],
        reconnectNeeded: account.reconnectNeeded || age >= TESTING_TOKEN_LIFETIME_MS,
      };
    },

    async connect(options = {}) {
      if (connecting) throw new GmailError('busy', 'A Gmail sign-in is already open in your browser.');
      connecting = true;
      try {
        const client = await credentials();
        const state = createState();
        const verifier = createCodeVerifier();
        const receiver = await startLoopbackReceiver({
          state,
          timeoutMs: deps.callbackTimeoutMs ?? DEFAULT_CALLBACK_TIMEOUT_MS,
          ...(options.signal ? { signal: options.signal } : {}),
        });
        let code: string;
        try {
          const url = buildAuthUrl({ clientId: client.clientId, redirectUri: receiver.redirectUri, state, codeChallenge: codeChallengeS256(verifier) });
          try {
            await deps.openExternal(url);
          } catch {
            throw new GmailError('failed', 'Rozgar could not open your web browser.');
          }
          ({ code } = await receiver.result);
        } finally {
          receiver.close();
        }

        let token;
        try {
          token = await exchangeCode(deps.http, { ...client, code, codeVerifier: verifier, redirectUri: receiver.redirectUri });
        } catch (err) {
          // A rejected code (wrong verifier, replayed, other redirect_uri) is a failed sign-in, not an expired one.
          if (err instanceof TokenEndpointError && err.oauthError === 'invalid_grant') {
            throw new GmailError('failed', 'Google did not accept the sign-in. Try again.');
          }
          throw err;
        }
        const scopes = grantedScopes(token);
        const extra = scopes.filter((s) => s !== GMAIL_COMPOSE_SCOPE);
        if (!isComposeOnly(scopes) || !token.refresh_token) {
          // Hand back whatever was granted: Rozgar holds gmail.compose and nothing else.
          await revokeToken(deps.http, token.refresh_token ?? token.access_token);
          if (!token.refresh_token) throw new GmailError('failed', 'Google did not issue a long-lived sign-in. Try connecting again.');
          throw new GmailError(
            'scope',
            extra.length > 0
              ? 'Google granted more access than Rozgar asks for, so Rozgar did not keep it. Try again.'
              : 'Rozgar needs permission to create Gmail drafts. Connect again and tick the Gmail box.',
          );
        }
        let email: string;
        try {
          email = await fetchEmail(token.access_token);
        } catch (err) {
          await revokeToken(deps.http, token.refresh_token);
          throw err;
        }
        const previous = account;
        // Earlier sign-ins that are not known to be revoked yet: the token being replaced plus any
        // left over from a failed revoke. Saved with the new account before revoking, so a crash or
        // a failed revoke never forgets a token that is still live at Google (B2-B07).
        const old = previous ? [...previous.unrevoked, previous.refreshToken].filter((t) => t !== token.refresh_token) : [];
        const next: StoredGmailAccount = {
          refreshToken: token.refresh_token,
          email,
          connectedAt: now().toISOString(),
          scopes,
          reconnectNeeded: false,
          unrevoked: [...new Set(old)].slice(-MAX_UNREVOKED_TOKENS),
        };
        await deps.store.save(next);
        account = next;
        access = { token: token.access_token, expiresAt: now().getTime() + token.expires_in * 1000 };
        if (next.unrevoked.length > 0) {
          const left = await revokeAll(next.unrevoked);
          if (left.length > 0) deps.log?.warn('gmail: an earlier sign-in could not be revoked; will retry', { pending: left.length });
          // Unless a disconnect or another sign-in replaced the account meanwhile.
          if (account === next) {
            account = { ...next, unrevoked: left };
            try {
              await deps.store.save(account);
            } catch {
              /* the longer list stays on disk and is retried */
            }
          }
        }
        deps.log?.info('gmail connected', { scopes: scopes.length });
        return { connected: true as const, email };
      } finally {
        connecting = false;
      }
    },

    async disconnect() {
      const current = account;
      account = null;
      access = null;
      // Local deletion always happens; `revoked` tells the caller whether Google confirmed for every
      // token of this account (the current one and any still waiting for a revoke retry).
      const revoked = current ? (await revokeAll([...current.unrevoked, current.refreshToken])).length === 0 : true;
      deps.store.remove();
      deps.log?.info('gmail disconnected', { revoked });
      return { revoked };
    },

    async createDraft(input) {
      // Validate before any network call.
      const raw = toGmailRaw(buildMimeMessage(input));
      if (account?.reconnectNeeded) throw new GmailError('reconnect_needed', 'Gmail needs to be connected again.');
      const post = async (token: string) => {
        try {
          return await deps.http.postJson(GMAIL_DRAFTS_URL, { message: { raw } }, { headers: { authorization: `Bearer ${token}` }, timeoutMs: 60_000 });
        } catch {
          throw new GmailError('failed', 'Could not reach Gmail. Check your internet connection.');
        }
      };
      let res = await post(await accessToken());
      if (res.status === 401) res = await post(await accessToken(true));
      if (res.status === 403) throw new GmailError('scope', 'Gmail refused to create the draft. Connect Gmail again.');
      const parsed = DraftSchema.safeParse(res.body);
      if (res.status !== 200 || !parsed.success) throw new GmailError('failed', `Gmail could not create the draft (HTTP ${res.status}).`);
      deps.log?.info('gmail draft created');
      return { draftId: parsed.data.id, messageId: parsed.data.message?.id ?? null };
    },

    async wipe() {
      try {
        return await service.disconnect();
      } catch {
        try {
          deps.store.remove();
        } catch {
          /* the wipe deletes userData anyway */
        }
        return { revoked: false };
      }
    },
  };
  return service;
}
