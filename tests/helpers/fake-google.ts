/**
 * A local fake of Google's OAuth 2.0 (authorization, token, revoke) and the two Gmail endpoints Rozgar
 * uses (users.getProfile, users.drafts.create). No network: token/revoke/Gmail are served through the
 * real HttpClient with a fake transport, and the "browser" step makes a real HTTP request to Rozgar's
 * loopback receiver on 127.0.0.1, like Google's redirect would.
 *
 * It enforces what Google enforces: client id/secret, exact redirect_uri match, one-time codes, PKCE
 * S256, refresh-token revocation and expiry.
 */
import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { createHttpClient, type RozgarHttpClient } from '../../src/main/net/http';
import type { TransportRequest } from '../../src/main/net/transport';
import { GMAIL_COMPOSE_SCOPE } from '../../src/shared/contracts/ipc';
import { PUBLIC_IP, fakeResolver, fakeTransport, type FakeReply } from './fake-transport';

export const FAKE_CLIENT = {
  clientId: '123456789012-abcdefghij0123456789klmnopqrstuv.apps.googleusercontent.com',
  clientSecret: 'GOCSPX-fakeSecretForTests_000',
};

interface IssuedCode {
  clientId: string;
  redirectUri: string;
  challenge: string;
  scope: string;
  used: boolean;
}

export interface FakeGoogleOptions {
  email?: string;
  /** Scopes the fake grants (default: what was asked). */
  grantScope?: string;
  /** Omit refresh_token from the code exchange. */
  noRefreshToken?: boolean;
  /** Profile endpoint fails. */
  profileStatus?: number;
}

export interface BrowserOptions {
  /** User clicks "Cancel" on the consent screen. */
  deny?: boolean;
  /** Replace the state in the redirect. */
  state?: string | null;
  /** Override the Host header (DNS-rebinding simulation). */
  host?: string;
  /** Rewrite the redirect target (e.g. another port). */
  redirectUri?: string;
}

export interface LoopbackHit {
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

/** A GET to the loopback receiver, like a browser following Google's redirect. */
export function hitLoopback(url: string, opts: { host?: string; method?: string } = {}): Promise<LoopbackHit> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = request(
      {
        host: u.hostname,
        port: Number(u.port),
        path: `${u.pathname}${u.search}`,
        method: opts.method ?? 'GET',
        headers: opts.host ? { host: opts.host } : {},
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const json = (status: number, body: unknown): FakeReply => ({
  status,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export function createFakeGoogle(options: FakeGoogleOptions = {}) {
  const email = options.email ?? 'jane.doe@example.com';
  const codes = new Map<string, IssuedCode>();
  const refreshTokens = new Map<string, { revoked: boolean; expired: boolean }>();
  const accessTokens = new Set<string>();
  const revoked: string[] = [];
  const drafts: { raw: string; mime: string }[] = [];
  const authRequests: URL[] = [];
  const tokenRequests: Record<string, string>[] = [];
  const unknownRequests: string[] = [];
  let seq = 0;

  const bearer = (req: TransportRequest) => /^Bearer (.+)$/.exec(req.headers['authorization'] ?? '')?.[1] ?? '';
  /** Google's OAuth endpoints take form bodies only (B2-03): anything else is null → 400. */
  const formOf = (req: TransportRequest): Record<string, string> | null => {
    if (req.method !== 'POST' || req.headers['content-type'] !== 'application/x-www-form-urlencoded') return null;
    const text = req.body?.toString('utf8') ?? '';
    if (text.trimStart().startsWith('{')) return null;
    return Object.fromEntries(new URLSearchParams(text));
  };
  const nonForm: string[] = [];
  const issueAccess = () => {
    const t = `ya29.fake-access-${++seq}-${randomBytes(6).toString('hex')}`;
    accessTokens.add(t);
    return t;
  };

  const routes = {
    'oauth2.googleapis.com/token': (req: TransportRequest): FakeReply => {
      const form = formOf(req);
      if (form === null) {
        nonForm.push(`token ${req.headers['content-type'] ?? ''}`);
        return json(400, { error: 'invalid_request', error_description: 'Expected a form body.' });
      }
      const b = form;
      tokenRequests.push(b);
      if (b['client_id'] !== FAKE_CLIENT.clientId || b['client_secret'] !== FAKE_CLIENT.clientSecret) return json(401, { error: 'invalid_client' });
      if (b['grant_type'] === 'authorization_code') {
        const c = codes.get(b['code'] ?? '');
        if (!c || c.used) return json(400, { error: 'invalid_grant', error_description: 'Malformed auth code.' });
        c.used = true;
        if (c.clientId !== b['client_id']) return json(400, { error: 'invalid_grant' });
        if (c.redirectUri !== b['redirect_uri']) return json(400, { error: 'redirect_uri_mismatch' });
        const verifier = b['code_verifier'] ?? '';
        if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return json(400, { error: 'invalid_request' });
        if (createHash('sha256').update(verifier).digest('base64url') !== c.challenge) {
          return json(400, { error: 'invalid_grant', error_description: 'Invalid code verifier.' });
        }
        const refresh = `1//fake-refresh-${++seq}-${randomBytes(6).toString('hex')}`;
        refreshTokens.set(refresh, { revoked: false, expired: false });
        return json(200, {
          access_token: issueAccess(),
          expires_in: 3599,
          token_type: 'Bearer',
          scope: options.grantScope ?? c.scope,
          ...(options.noRefreshToken ? {} : { refresh_token: refresh }),
        });
      }
      if (b['grant_type'] === 'refresh_token') {
        const r = refreshTokens.get(b['refresh_token'] ?? '');
        if (!r || r.revoked || r.expired) return json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
        return json(200, { access_token: issueAccess(), expires_in: 3599, token_type: 'Bearer', scope: GMAIL_COMPOSE_SCOPE });
      }
      return json(400, { error: 'unsupported_grant_type' });
    },
    'oauth2.googleapis.com/revoke': (req: TransportRequest): FakeReply => {
      const form = formOf(req);
      if (form === null || req.url.search !== '') {
        nonForm.push(`revoke ${req.headers['content-type'] ?? ''}`);
        return json(400, { error: 'invalid_request' });
      }
      const token = form['token'] ?? '';
      const r = refreshTokens.get(token);
      if (r && !r.revoked) {
        r.revoked = true;
        revoked.push(token);
        return json(200, {});
      }
      if (accessTokens.delete(token)) {
        revoked.push(token);
        return json(200, {});
      }
      return json(400, { error: 'invalid_token' });
    },
    'gmail.googleapis.com/gmail/v1/users/me/profile': (req: TransportRequest): FakeReply => {
      if (!accessTokens.has(bearer(req))) return json(401, { error: { code: 401 } });
      if (options.profileStatus) return json(options.profileStatus, { error: {} });
      return json(200, { emailAddress: email, messagesTotal: 1, threadsTotal: 1, historyId: '1' });
    },
    'gmail.googleapis.com/gmail/v1/users/me/drafts': (req: TransportRequest): FakeReply => {
      if (req.method !== 'POST') return json(405, {});
      if (!accessTokens.has(bearer(req))) return json(401, { error: { code: 401 } });
      const raw = (JSON.parse(req.body!.toString('utf8')) as { message: { raw: string } }).message.raw;
      drafts.push({ raw, mime: Buffer.from(raw, 'base64url').toString('utf8') });
      return json(200, { id: `r-draft-${drafts.length}`, message: { id: `msg-${drafts.length}`, threadId: 't1', labelIds: ['DRAFT'] } });
    },
  };

  const fake = fakeTransport(routes);
  const transport: typeof fake.transport = (req) => {
    const key = `${req.url.hostname}${req.url.pathname}`;
    if (!(key in routes)) unknownRequests.push(`${req.method} ${key}`);
    return fake.transport(req);
  };
  const http: RozgarHttpClient = createHttpClient({
    version: '0.0.0-test',
    transport,
    resolver: fakeResolver({ 'oauth2.googleapis.com': PUBLIC_IP, 'gmail.googleapis.com': PUBLIC_IP, 'accounts.google.com': PUBLIC_IP }),
  });

  /** The user's browser: shows consent at accounts.google.com, then follows the redirect. */
  async function browser(authUrl: string, b: BrowserOptions = {}): Promise<LoopbackHit> {
    const u = new URL(authUrl);
    authRequests.push(u);
    if (u.origin + u.pathname !== 'https://accounts.google.com/o/oauth2/v2/auth') throw new Error(`not Google: ${u.origin}`);
    const p = u.searchParams;
    if (p.get('client_id') !== FAKE_CLIENT.clientId) throw new Error('unknown client');
    if (p.get('response_type') !== 'code' || p.get('code_challenge_method') !== 'S256') throw new Error('bad request');
    const redirectUri = p.get('redirect_uri') ?? '';
    if (!/^http:\/\/127\.0\.0\.1:\d+\/$/.test(redirectUri)) throw new Error('redirect_uri not loopback');
    const target = new URL(b.redirectUri ?? redirectUri);
    const state = b.state === undefined ? p.get('state') : b.state;
    if (state !== null) target.searchParams.set('state', state);
    if (b.deny) {
      target.searchParams.set('error', 'access_denied');
    } else {
      const code = `4/fake-code-${++seq}-${randomBytes(8).toString('hex')}`;
      codes.set(code, { clientId: p.get('client_id')!, redirectUri, challenge: p.get('code_challenge') ?? '', scope: p.get('scope') ?? '', used: false });
      target.searchParams.set('code', code);
      target.searchParams.set('scope', p.get('scope') ?? '');
    }
    return hitLoopback(target.href, b.host ? { host: b.host } : {});
  }

  return {
    http,
    transport,
    requests: fake.requests,
    browser,
    authRequests,
    tokenRequests,
    unknownRequests,
    /** Requests to token/revoke that were not form-encoded (must stay empty). */
    nonForm,
    revoked,
    drafts,
    refreshTokens,
    codes,
    expireAllRefreshTokens() {
      for (const r of refreshTokens.values()) r.expired = true;
    },
    expireAllAccessTokens() {
      accessTokens.clear();
    },
  };
}
export type FakeGoogle = ReturnType<typeof createFakeGoogle>;
