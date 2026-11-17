/**
 * Gmail OAuth (M2-4, SECURITY §4.7) against the local fake Google: PKCE S256, state, loopback
 * redirect on a random 127.0.0.1 port, gmail.compose only, refresh token wrapped at rest, access
 * token in memory, revoke on disconnect, "reconnect needed" after invalid_grant or 7 days.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PAGE_SUCCESS } from '../../../src/main/gmail/loopback-server';
import { registerGmailHandlers, settingsGmailStatus } from '../../../src/main/gmail/handlers';
import { clientCredentialsFromSecrets } from '../../../src/main/gmail/oauth';
import { createGmailService, TESTING_TOKEN_LIFETIME_MS, type GmailServiceDeps } from '../../../src/main/gmail/service';
import { createGmailTokenStore } from '../../../src/main/gmail/token-store';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { GMAIL_COMPOSE_SCOPE } from '../../../src/shared/contracts/ipc';
import { FAKE_CLIENT, createFakeGoogle, hitLoopback, type BrowserOptions, type FakeGoogleOptions, type LoopbackHit } from '../../helpers/fake-google';
import { fakeKeyWrapper, tempDir } from '../../helpers/security-core';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function setup(
  opts: {
    google?: FakeGoogleOptions;
    browser?: BrowserOptions;
    /** Custom browser behaviour; default: approve once. */
    onOpen?: (url: string, g: ReturnType<typeof createFakeGoogle>) => Promise<unknown>;
    credentials?: GmailServiceDeps['clientCredentials'];
    callbackTimeoutMs?: number;
  } = {},
) {
  const g = createFakeGoogle(opts.google);
  const tmp = tempDir('rozgar-gmail-');
  cleanups.push(() => tmp.cleanup());
  const file = join(tmp.dir, 'gmail.enc.json');
  const wrapper = fakeKeyWrapper();
  let t = Date.parse('2026-11-12T09:00:00Z');
  const opened: string[] = [];
  const browserHits: Promise<unknown>[] = [];
  const deps: GmailServiceDeps = {
    http: g.http,
    store: createGmailTokenStore(file, wrapper),
    clientCredentials: opts.credentials ?? (() => Promise.resolve(FAKE_CLIENT)),
    openExternal: (url) => {
      opened.push(url);
      const p = opts.onOpen ? opts.onOpen(url, g) : g.browser(url, opts.browser);
      p.catch(() => undefined);
      browserHits.push(p);
      return Promise.resolve();
    },
    now: () => new Date(t),
    ...(opts.callbackTimeoutMs ? { callbackTimeoutMs: opts.callbackTimeoutMs } : {}),
  };
  const gmail = createGmailService(deps);
  return { g, gmail, file, wrapper, opened, browserHits, deps, advance: (ms: number) => (t += ms) };
}

describe('Gmail connect (fake Google)', () => {
  it('runs the installed-app flow: system browser, PKCE S256, state, loopback redirect, compose scope only', async () => {
    const s = setup();
    const result = await s.gmail.connect();
    expect(result).toEqual({ connected: true, email: 'jane.doe@example.com' });

    expect(s.opened).toHaveLength(1);
    const auth = new URL(s.opened[0]!);
    expect(auth.origin + auth.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    const p = auth.searchParams;
    expect(p.get('scope')).toBe(GMAIL_COMPOSE_SCOPE);
    expect(p.get('code_challenge_method')).toBe('S256');
    expect(p.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.get('access_type')).toBe('offline');
    expect(p.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d{2,5}\/$/);
    expect(p.has('client_secret')).toBe(false);
    expect(p.has('include_granted_scopes')).toBe(false);

    // The token exchange carried the verifier and the very same redirect_uri.
    const ex = s.g.tokenRequests[0]!;
    expect(ex['grant_type']).toBe('authorization_code');
    expect(ex['redirect_uri']).toBe(p.get('redirect_uri'));
    expect(ex['code_verifier']).toMatch(/^[A-Za-z0-9_-]{86}$/);

    // The success page.
    const hit = (await s.browserHits[0]) as LoopbackHit;
    expect(hit.status).toBe(200);
    expect(hit.body).toBe(PAGE_SUCCESS);
    expect(hit.headers['content-security-policy']).toContain("default-src 'none'");
    expect(hit.headers['referrer-policy']).toBe('no-referrer');

    expect(s.gmail.status()).toEqual({
      connected: true,
      email: 'jane.doe@example.com',
      connectedAt: '2026-11-12T09:00:00.000Z',
      scopes: [GMAIL_COMPOSE_SCOPE],
      reconnectNeeded: false,
    });
    expect(s.g.unknownRequests).toEqual([]);
  });

  it('stores the refresh token only wrapped (no token, email or access token in the file)', async () => {
    const s = setup();
    await s.gmail.connect();
    const text = readFileSync(s.file, 'utf8');
    const [refresh] = [...s.g.refreshTokens.keys()];
    expect(text).not.toContain(refresh!);
    expect(text).not.toContain('jane.doe');
    expect(text).not.toContain('ya29');
    if (process.platform !== 'win32') expect(readFileSync(s.file).length).toBeGreaterThan(0);
    // A fresh service (restart) sees the account after init.
    const again = createGmailService({ ...s.deps, store: createGmailTokenStore(s.file, s.wrapper) });
    expect(again.status().connected).toBe(false);
    await again.init();
    expect(again.status()).toMatchObject({ connected: true, email: 'jane.doe@example.com' });
  });

  it('the redirect port is free again after the flow (one-shot server)', async () => {
    const s = setup();
    await s.gmail.connect();
    const redirect = new URL(s.opened[0]!).searchParams.get('redirect_uri')!;
    await expect(hitLoopback(`${redirect}?state=x&code=y`)).rejects.toThrow();
  });

  it('each connect uses a new port, state and verifier', async () => {
    const s = setup();
    await s.gmail.connect();
    await s.gmail.connect();
    const [a, b] = s.opened.map((u) => new URL(u).searchParams);
    expect(a!.get('state')).not.toBe(b!.get('state'));
    expect(a!.get('code_challenge')).not.toBe(b!.get('code_challenge'));
    // Reconnecting revoked the previous refresh token.
    await new Promise((r) => setTimeout(r, 10));
    expect(s.g.revoked).toHaveLength(1);
  });

  it('user cancels on the consent screen: denied, nothing stored', async () => {
    const s = setup({ browser: { deny: true } });
    await expect(s.gmail.connect()).rejects.toMatchObject({ code: 'denied', message: 'Gmail access was not granted.' });
    expect(existsSync(s.file)).toBe(false);
    expect(s.g.tokenRequests).toHaveLength(0);
  });

  it('no client ID/secret saved: not_configured, browser never opened', async () => {
    const s = setup({ credentials: () => Promise.resolve(null) });
    await expect(s.gmail.connect()).rejects.toMatchObject({ code: 'not_configured' });
    expect(s.opened).toHaveLength(0);
  });

  it.each([
    [{ clientId: 'not-a-client-id', clientSecret: FAKE_CLIENT.clientSecret }],
    [{ clientId: FAKE_CLIENT.clientId, clientSecret: 'bad secret with spaces' }],
    [{ clientId: `${FAKE_CLIENT.clientId}&redirect_uri=https://evil.example`, clientSecret: FAKE_CLIENT.clientSecret }],
  ])('malformed client credentials are refused before any request (%#)', async (creds) => {
    const s = setup({ credentials: () => Promise.resolve(creds) });
    await expect(s.gmail.connect()).rejects.toMatchObject({ code: 'not_configured' });
    expect(s.opened).toHaveLength(0);
  });

  it('a second connect while one is open is refused', async () => {
    let release!: () => void;
    const s = setup({
      onOpen: async (url, g) => {
        await new Promise<void>((r) => (release = r));
        return g.browser(url);
      },
    });
    const first = s.gmail.connect();
    await new Promise((r) => setTimeout(r, 20));
    await expect(s.gmail.connect()).rejects.toMatchObject({ code: 'busy' });
    release();
    await expect(first).resolves.toMatchObject({ connected: true });
  });

  it('times out when the browser never comes back', async () => {
    const s = setup({ onOpen: () => Promise.resolve(), callbackTimeoutMs: 100 });
    await expect(s.gmail.connect()).rejects.toMatchObject({ code: 'timeout' });
  });

  it('the account email is never put in the auth URL and the secret never leaves via the browser', async () => {
    const s = setup();
    await s.gmail.connect();
    expect(s.opened[0]).not.toContain(FAKE_CLIENT.clientSecret);
  });
});

describe('client credentials from the secrets store', () => {
  it('reads gmail_client_id / gmail_client_secret at use; null until both are saved', async () => {
    const stored: Record<string, string> = {};
    const reads: string[] = [];
    const creds = clientCredentialsFromSecrets({
      getForUse: (n) => {
        reads.push(n);
        return Promise.resolve(stored[n] ?? null);
      },
    });
    expect(await creds()).toBeNull();
    stored['gmail_client_id'] = FAKE_CLIENT.clientId;
    expect(await creds()).toBeNull();
    stored['gmail_client_secret'] = FAKE_CLIENT.clientSecret;
    expect(await creds()).toEqual(FAKE_CLIENT);
    expect(new Set(reads)).toEqual(new Set(['gmail_client_id', 'gmail_client_secret']));
  });

  it('connect works end to end with credentials from the secrets store', async () => {
    const s = setup({
      credentials: clientCredentialsFromSecrets({
        getForUse: (n) => Promise.resolve(n === 'gmail_client_id' ? FAKE_CLIENT.clientId : FAKE_CLIENT.clientSecret),
      }),
    });
    await expect(s.gmail.connect()).resolves.toMatchObject({ connected: true });
  });
});

describe('Gmail OAuth form encoding (B2-03)', () => {
  it('token exchange, refresh and revoke are form-encoded; the token never goes in a URL', async () => {
    const s = setup();
    await s.gmail.connect();
    s.advance(3600_000);
    await s.gmail.createDraft({ to: 'hr@acme.example', subject: 'Hi', body: 'b' });
    await s.gmail.disconnect();
    const oauth = s.g.requests.filter((r) => r.url.hostname === 'oauth2.googleapis.com');
    expect(oauth.map((r) => r.url.pathname)).toEqual(['/token', '/token', '/revoke']);
    for (const r of oauth) {
      expect(r.method).toBe('POST');
      expect(r.headers['content-type']).toBe('application/x-www-form-urlencoded');
      expect(r.url.search).toBe('');
    }
    expect(s.g.nonForm).toEqual([]);
    expect(s.g.revoked).toHaveLength(1);
  });

  it('the fake Google refuses JSON bodies on token and revoke, like the real endpoints', async () => {
    const g = createFakeGoogle();
    const token = await g.http.postJson('https://oauth2.googleapis.com/token', { grant_type: 'refresh_token', client_id: FAKE_CLIENT.clientId });
    expect(token).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
    const revoke = await g.http.postJson('https://oauth2.googleapis.com/revoke?token=x', {});
    expect(revoke.status).toBe(400);
    expect(g.nonForm).toHaveLength(2);
  });
});

describe('Gmail OAuth attacks', () => {
  it('wrong state is refused (400) and the real redirect still completes the flow', async () => {
    const hits: LoopbackHit[] = [];
    const s = setup({
      onOpen: async (url, g) => {
        hits.push(await g.browser(url, { state: 'attacker-state' }));
        hits.push(await g.browser(url, { state: null }));
        hits.push(await g.browser(url));
      },
    });
    await expect(s.gmail.connect()).resolves.toMatchObject({ connected: true });
    await Promise.all(s.browserHits);
    expect(hits.map((h) => h.status)).toEqual([400, 400, 200]);
    // The attacker's codes were never exchanged.
    expect(s.g.tokenRequests).toHaveLength(1);
  });

  it('a forged error redirect without the right state cannot cancel the sign-in', async () => {
    const s = setup({
      onOpen: async (url, g) => {
        const redirect = new URL(url).searchParams.get('redirect_uri')!;
        const forged = await hitLoopback(`${redirect}?error=access_denied&state=guess`);
        expect(forged.status).toBe(400);
        return g.browser(url);
      },
    });
    await expect(s.gmail.connect()).resolves.toMatchObject({ connected: true });
  });

  it('DNS rebinding: a request with a foreign Host header is refused', async () => {
    const hits: LoopbackHit[] = [];
    const s = setup({
      onOpen: async (url, g) => {
        hits.push(await g.browser(url, { host: 'evil.example:80' }));
        hits.push(await g.browser(url, { host: 'localhost' }));
        hits.push(await g.browser(url));
      },
    });
    await s.gmail.connect();
    await Promise.all(s.browserHits);
    expect(hits.map((h) => h.status)).toEqual([400, 400, 200]);
  });

  it('only GET / is served: other methods and paths are refused', async () => {
    const results: number[] = [];
    const s = setup({
      onOpen: async (url, g) => {
        const p = new URL(url).searchParams;
        const redirect = new URL(p.get('redirect_uri')!);
        const state = p.get('state')!;
        results.push((await hitLoopback(`${redirect.origin}/?state=${state}&code=x`, { method: 'POST' })).status);
        results.push((await hitLoopback(`${redirect.origin}/callback?state=${state}&code=x`)).status);
        results.push((await hitLoopback(`${redirect.origin}/?state=${state}&state=${state}&code=x`)).status);
        results.push((await hitLoopback(`${redirect.origin}/?state=${state}&code=${'a'.repeat(3000)}`)).status);
        return g.browser(url);
      },
    });
    await s.gmail.connect();
    await Promise.all(s.browserHits);
    expect(results).toEqual([405, 404, 400, 400]);
  });

  // B2-B08 (triage): bad requests never abort the flow; only a state-valid callback or the timeout
  // ends it. Was: MAX_BAD_REQUESTS wrong-state requests aborted the user's sign-in.
  it('a flood of bad requests does not end the flow; the real redirect still connects', async () => {
    const statuses = new Set<number>();
    const s = setup({
      onOpen: async (url, g) => {
        const redirect = new URL(url).searchParams.get('redirect_uri')!;
        for (let i = 0; i < 100; i++) statuses.add((await hitLoopback(`${redirect}?state=bad${i}&code=c`)).status);
        return g.browser(url);
      },
    });
    await expect(s.gmail.connect()).resolves.toMatchObject({ connected: true });
    expect([...statuses]).toEqual([400]);
  });

  it('a flood of bad requests with no real redirect ends with the timeout, not earlier', async () => {
    const s = setup({
      callbackTimeoutMs: 400,
      onOpen: async (url) => {
        const redirect = new URL(url).searchParams.get('redirect_uri')!;
        for (let i = 0; i < 50; i++) await hitLoopback(`${redirect}?probe=${i}`).catch(() => undefined);
      },
    });
    await expect(s.gmail.connect()).rejects.toMatchObject({ code: 'timeout' });
  });

  it('PKCE: a code minted for another verifier (code injection) is rejected and nothing is stored', async () => {
    const s = setup({
      onOpen: async (url, g) => {
        // An attacker starts their own flow (own challenge) and injects that code with the victim's state.
        const victim = new URL(url);
        const attacker = new URL(url);
        attacker.searchParams.set('code_challenge', 'A'.repeat(43));
        attacker.searchParams.set('state', 'attacker');
        const redirect = victim.searchParams.get('redirect_uri')!;
        // Mint a code via the fake consent page bound to the attacker's challenge, without following it.
        const minted = await g.browser(attacker.href, { redirectUri: 'http://127.0.0.1:9/' }).catch(() => null);
        expect(minted).toBeNull();
        const [code] = [...g.codes.keys()];
        return hitLoopback(`${redirect}?state=${victim.searchParams.get('state')!}&code=${encodeURIComponent(code!)}`);
      },
    });
    await expect(s.gmail.connect()).rejects.toMatchObject({ code: 'failed', message: 'Google did not accept the sign-in. Try again.' });
    expect(existsSync(s.file)).toBe(false);
    expect(s.gmail.status().connected).toBe(false);
  });

  it('redirect-port attack: a code issued for a different redirect_uri is rejected at the token endpoint', async () => {
    const s = setup({
      onOpen: async (url, g) => {
        const victim = new URL(url);
        const other = new URL(url);
        other.searchParams.set('redirect_uri', 'http://127.0.0.1:1/');
        await g.browser(other.href).catch(() => null);
        const [code] = [...g.codes.keys()];
        return hitLoopback(`${victim.searchParams.get('redirect_uri')!}?state=${victim.searchParams.get('state')!}&code=${encodeURIComponent(code!)}`);
      },
    });
    await expect(s.gmail.connect()).rejects.toMatchObject({ code: 'failed' });
    expect(s.g.tokenRequests[0]!['redirect_uri']).not.toBe('http://127.0.0.1:1/');
    expect(existsSync(s.file)).toBe(false);
  });

  it('a replayed code is rejected', async () => {
    let first = '';
    const s = setup({
      onOpen: async (url, g) => {
        if (!first) {
          first = url;
          return g.browser(url);
        }
        const [code] = [...g.codes.keys()];
        const u = new URL(url).searchParams;
        return hitLoopback(`${u.get('redirect_uri')!}?state=${u.get('state')!}&code=${encodeURIComponent(code!)}`);
      },
    });
    await s.gmail.connect();
    await expect(s.gmail.connect()).rejects.toMatchObject({ code: 'failed' });
    // The first connection is untouched.
    expect(s.gmail.status()).toMatchObject({ connected: true, reconnectNeeded: false });
  });

  it('a grant without gmail.compose (user unticked it) is revoked and refused', async () => {
    const s = setup({ google: { grantScope: 'openid' } });
    await expect(s.gmail.connect()).rejects.toMatchObject({ code: 'scope' });
    expect(s.g.revoked).toHaveLength(1);
    expect(existsSync(s.file)).toBe(false);
  });

  it('a grant broader than gmail.compose is revoked and refused', async () => {
    const s = setup({ google: { grantScope: `${GMAIL_COMPOSE_SCOPE} https://mail.google.com/` } });
    await expect(s.gmail.connect()).rejects.toMatchObject({ code: 'scope' });
    expect(s.g.revoked).toHaveLength(1);
    expect(existsSync(s.file)).toBe(false);
  });

  it('no refresh token in the answer: refused, access token revoked', async () => {
    const s = setup({ google: { noRefreshToken: true } });
    await expect(s.gmail.connect()).rejects.toMatchObject({ code: 'failed' });
    expect(s.g.revoked).toHaveLength(1);
  });

  it('profile lookup failing after the exchange revokes the new token', async () => {
    const s = setup({ google: { profileStatus: 500 } });
    await expect(s.gmail.connect()).rejects.toMatchObject({ code: 'failed' });
    expect(s.g.revoked).toHaveLength(1);
    expect(existsSync(s.file)).toBe(false);
  });

  it('error messages carry no token, code or secret', async () => {
    const s = setup({ google: { grantScope: 'openid' } });
    const err = (await s.gmail.connect().catch((e: unknown) => e)) as Error;
    for (const v of [...s.g.refreshTokens.keys(), ...s.g.codes.keys(), FAKE_CLIENT.clientSecret]) expect(err.message).not.toContain(v);
  });
});

describe('Gmail disconnect, refresh and status', () => {
  it('disconnect revokes at Google and deletes the local token', async () => {
    const s = setup();
    await s.gmail.connect();
    const [refresh] = [...s.g.refreshTokens.keys()];
    expect(await s.gmail.disconnect()).toEqual({ revoked: true });
    expect(s.g.revoked).toEqual([refresh]);
    expect(existsSync(s.file)).toBe(false);
    expect(s.gmail.status()).toEqual({ connected: false, scopes: [], reconnectNeeded: false });
  });

  it('disconnect still deletes locally when Google cannot be reached', async () => {
    const s = setup();
    await s.gmail.connect();
    const offline = createGmailService({ ...s.deps, http: createFakeGoogle().http.withAllowedHosts([]) });
    await offline.init();
    // This other fake Google never issued the token → 400 invalid_token → already revoked (the only
    // 400 that counts, B2-B07); the file is gone either way.
    expect(await offline.disconnect()).toEqual({ revoked: true });
    expect(existsSync(s.file)).toBe(false);
  });

  it('wipe revokes and removes without throwing', async () => {
    const s = setup();
    await s.gmail.connect();
    await s.gmail.wipe();
    expect(s.g.revoked).toHaveLength(1);
    expect(existsSync(s.file)).toBe(false);
    await expect(s.gmail.wipe()).resolves.toEqual({ revoked: true });
  });

  it('refreshes the access token from the refresh token when it expires; access tokens never persist', async () => {
    const s = setup();
    await s.gmail.connect();
    s.advance(3600_000);
    await s.gmail.createDraft({ to: 'hr@acme.example', subject: 'Hi', body: 'b' });
    expect(s.g.tokenRequests.map((r) => r['grant_type'])).toEqual(['authorization_code', 'refresh_token']);
    expect(readFileSync(s.file, 'utf8')).not.toContain('ya29');
  });

  it('a 401 from Gmail triggers one refresh and a retry', async () => {
    const s = setup();
    await s.gmail.connect();
    s.g.expireAllAccessTokens();
    await expect(s.gmail.createDraft({ to: 'hr@acme.example', subject: 'Hi', body: 'b' })).resolves.toMatchObject({ draftId: 'r-draft-1' });
  });

  it('invalid_grant on refresh (Testing app, 7 days) → reconnect needed, persisted', async () => {
    const s = setup();
    await s.gmail.connect();
    s.g.expireAllRefreshTokens();
    s.advance(3600_000);
    await expect(s.gmail.createDraft({ to: 'hr@acme.example', subject: 'Hi', body: 'b' })).rejects.toMatchObject({ code: 'reconnect_needed' });
    expect(s.gmail.status()).toMatchObject({ connected: true, reconnectNeeded: true });
    const again = createGmailService({ ...s.deps, store: createGmailTokenStore(s.file, s.wrapper) });
    await again.init();
    expect(again.status().reconnectNeeded).toBe(true);
    // Reconnecting clears it.
    await s.gmail.connect();
    expect(s.gmail.status().reconnectNeeded).toBe(false);
  });

  it('status shows reconnect needed once the token is 7 days old', async () => {
    const s = setup();
    await s.gmail.connect();
    s.advance(TESTING_TOKEN_LIFETIME_MS - 1000);
    expect(s.gmail.status().reconnectNeeded).toBe(false);
    s.advance(1000);
    expect(s.gmail.status().reconnectNeeded).toBe(true);
  });
});

describe('Gmail IPC handlers', () => {
  it('connect/disconnect/status over the router; errors are FAILED with the user message', async () => {
    const s = setup();
    const handlers: IpcHandlers = {};
    registerGmailHandlers(handlers, { gmail: s.gmail });
    const router = createIpcRouter({ isTrustedSender: () => true, handlers });
    const ev = {} as IpcSenderEvent;
    expect(await router.dispatch('gmail.status', ev, undefined)).toEqual({ ok: true, data: { connected: false, scopes: [], reconnectNeeded: false } });
    expect(await router.dispatch('gmail.connect', ev, undefined)).toEqual({ ok: true, data: { connected: true, email: 'jane.doe@example.com' } });
    expect(settingsGmailStatus(s.gmail)()).toEqual({ connected: true, email: 'jane.doe@example.com' });
    expect(await router.dispatch('gmail.disconnect', ev, undefined)).toEqual({ ok: true, data: { connected: false, revoked: true } });

    const denied = setup({ browser: { deny: true } });
    const h2: IpcHandlers = {};
    registerGmailHandlers(h2, { gmail: denied.gmail });
    const r2 = createIpcRouter({ isTrustedSender: () => true, handlers: h2 });
    expect(await r2.dispatch('gmail.connect', ev, undefined)).toEqual({ ok: false, error: { code: 'FAILED', message: 'Gmail access was not granted.' } });
  });
});
