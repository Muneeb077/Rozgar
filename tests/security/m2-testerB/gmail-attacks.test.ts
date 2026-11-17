/**
 * M2 Tester B: Gmail OAuth loopback, token handling, revoke completeness, MIME, no-send.
 * Everything runs against the local fake Google (tests/helpers/fake-google.ts); no network.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { registerGmailHandlers } from '../../../src/main/gmail/handlers';
import { startLoopbackReceiver } from '../../../src/main/gmail/loopback-server';
import { revokeToken } from '../../../src/main/gmail/oauth';
import type { HttpClient } from '../../../src/shared/contracts/job';
import { GMAIL_COMPOSE_SCOPE } from '../../../src/shared/contracts/ipc';

/** Was `MAX_BAD_REQUESTS` (20), removed by the B2-B08 fix; the flood is now well above it. */
const FLOOD = 60;
import { buildMimeMessage, MAX_ATTACHMENT_BYTES } from '../../../src/main/gmail/mime';
import { createGmailService, type GmailServiceDeps } from '../../../src/main/gmail/service';
import { createGmailTokenStore } from '../../../src/main/gmail/token-store';
import type { IpcHandlers } from '../../../src/main/ipc/router';
import type { Logger } from '../../../src/main/log/logger';
import { FAKE_CLIENT, createFakeGoogle, hitLoopback } from '../../helpers/fake-google';
import { fakeKeyWrapper, tempDir } from '../../helpers/security-core';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function captureLogger(): { log: Logger; lines: string[] } {
  const lines: string[] = [];
  const make = (scope: string): Logger =>
    ({
      debug: (m: string, f?: unknown) => void lines.push(`${scope} ${m} ${JSON.stringify(f ?? {})}`),
      info: (m: string, f?: unknown) => void lines.push(`${scope} ${m} ${JSON.stringify(f ?? {})}`),
      warn: (m: string, f?: unknown) => void lines.push(`${scope} ${m} ${JSON.stringify(f ?? {})}`),
      error: (m: string, f?: unknown) => void lines.push(`${scope} ${m} ${JSON.stringify(f ?? {})}`),
      child: (s: string) => make(`${scope}.${s}`),
      setDebugUntil: () => undefined,
      isDebug: () => true,
      redactor: undefined as never,
    });
  return { log: make('root'), lines };
}

function setup(over: Partial<GmailServiceDeps> = {}) {
  const g = createFakeGoogle();
  const tmp = tempDir('rozgar-gmail-b-');
  cleanups.push(() => tmp.cleanup());
  const file = join(tmp.dir, 'gmail.enc.json');
  const { log, lines } = captureLogger();
  const deps: GmailServiceDeps = {
    http: g.http,
    store: createGmailTokenStore(file, fakeKeyWrapper()),
    clientCredentials: () => Promise.resolve(FAKE_CLIENT),
    openExternal: (url) => {
      g.browser(url).catch(() => undefined);
      return Promise.resolve();
    },
    log,
    ...over,
  };
  return { g, gmail: createGmailService(deps), file, deps, lines };
}

const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(200, 0x41)]);

describe('loopback receiver against a hostile local page / process', () => {
  it('refuses Host-header variants (DNS rebinding through localhost, no port, trailing dot, other port)', async () => {
    const r = await startLoopbackReceiver({ state: 's'.repeat(43), timeoutMs: 10_000 });
    try {
      const url = `${r.redirectUri}?state=${'s'.repeat(43)}&code=abc`;
      for (const host of [`localhost:${r.port}`, '127.0.0.1', `127.0.0.1.:${r.port}`, `127.0.0.1:${r.port + 1}`, `evil.example:${r.port}`, `[::1]:${r.port}`]) {
        expect((await hitLoopback(url, { host })).status, host).toBe(400);
      }
      // The real redirect still works afterwards.
      expect((await hitLoopback(url)).status).toBe(200);
      await expect(r.result).resolves.toEqual({ code: 'abc' });
    } finally {
      r.close();
    }
  });

  it('refuses state tricks: duplicate, empty, prefix, case-changed, percent-encoded padding', async () => {
    const state = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd';
    const r = await startLoopbackReceiver({ state, timeoutMs: 10_000 });
    try {
      const base = r.redirectUri;
      for (const q of [
        `state=${state}&state=${state}&code=x`,
        'state=&code=x',
        `state=${state.slice(0, -1)}&code=x`,
        `state=${state.toLowerCase()}&code=x`,
        `state=${state}%00&code=x`,
        `code=x#state=${state}`,
        `state=${state}&error=access_denied&state=x`,
      ]) {
        expect((await hitLoopback(`${base}?${q}`)).status, q).toBe(400);
      }
      // Code tricks with the right state: two codes, control chars, oversize.
      for (const q of [`state=${state}&code=a&code=b`, `state=${state}&code=a%0d%0aSet-Cookie:x`, `state=${state}&code=${'a'.repeat(2049)}`]) {
        expect((await hitLoopback(`${base}?${q}`)).status, q).toBe(400);
      }
    } finally {
      r.close();
    }
  });

  it('pages never reflect input and carry a strict CSP', async () => {
    const r = await startLoopbackReceiver({ state: 'x'.repeat(43), timeoutMs: 10_000 });
    try {
      const hit = await hitLoopback(`${r.redirectUri}?state=<script>alert(1)</script>&code=<img>`);
      expect(hit.body).not.toContain('<script>alert');
      expect(hit.body).not.toContain('<img>');
      expect(String(hit.headers['content-security-policy'])).toContain("default-src 'none'");
    } finally {
      r.close();
    }
  });

  it('another process cannot take over the redirect port while the flow waits', async () => {
    const r = await startLoopbackReceiver({ state: 'y'.repeat(43), timeoutMs: 10_000 });
    try {
      const err = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
        const s = createServer();
        s.once('error', (e) => resolve(e));
        s.listen({ host: '127.0.0.1', port: r.port }, () => s.close(() => resolve(null)));
      });
      expect(err?.code).toBe('EADDRINUSE');
    } finally {
      r.close();
    }
  });

  // B2-B08: any web page in the user's browser can reach 127.0.0.1:<port> (no-cors GET, correct
  // Host header) and scan the ephemeral range. Requests without the state are counted, and after
  // MAX_BAD_REQUESTS the user's sign-in is aborted.
  it('B2-B08: requests that do not know the state cannot end the user\'s sign-in', async () => {
    const state = 'z'.repeat(43);
    const r = await startLoopbackReceiver({ state, timeoutMs: 10_000 });
    try {
      for (let i = 0; i < FLOOD; i++) {
        // No state, wrong state, other path, other method, wrong Host: all answered, none counted.
        const variants = [`?probe=${i}`, `?state=w${i}&code=c`, `x${i}`];
        expect((await hitLoopback(`${r.redirectUri}${variants[i % 3]}`)).status).toBeGreaterThanOrEqual(400);
        if (i % 10 === 0) {
          expect((await hitLoopback(r.redirectUri, { method: 'POST' })).status).toBe(405);
          expect((await hitLoopback(`${r.redirectUri}?state=${state}&code=x`, { host: `localhost:${r.port}` })).status).toBe(400);
        }
      }
      const hit = await hitLoopback(`${r.redirectUri}?state=${state}&code=real`);
      expect(hit.status).toBe(200);
      await expect(r.result).resolves.toEqual({ code: 'real' });
    } finally {
      r.close();
    }
  });
});

describe('tokens never leak', () => {
  it('no token, code, client secret or address in logs, errors or IPC results across connect/draft/refresh/disconnect', async () => {
    const s = setup();
    const handlers: IpcHandlers = {};
    registerGmailHandlers(handlers, { gmail: s.gmail, log: s.deps.log! });
    const connected = await (handlers['gmail.connect'] as (i: unknown, c: unknown) => Promise<unknown>)(undefined, {});
    await s.gmail.createDraft({ to: 'hr@example.com', subject: 'Application', body: 'Hello', attachment: { filename: 'resume.pdf', data: PDF } });
    s.g.expireAllAccessTokens();
    await s.gmail.createDraft({ to: 'hr@example.com', subject: 'Application 2', body: 'Hello' });
    const status = (handlers['gmail.status'] as (i: unknown, c: unknown) => unknown)(undefined, {});
    await (handlers['gmail.disconnect'] as (i: unknown, c: unknown) => Promise<unknown>)(undefined, {});
    const secrets = [...s.g.refreshTokens.keys(), ...s.g.codes.keys(), FAKE_CLIENT.clientSecret, 'ya29.'];
    const surfaces = [s.lines.join('\n'), JSON.stringify(status), JSON.stringify(connected)];
    for (const v of secrets) for (const text of surfaces) expect(text).not.toContain(v);
    expect(s.lines.join('\n')).not.toContain('jane.doe@example.com');
    expect(s.lines.join('\n')).not.toContain('hr@example.com');
  });

  it('the token file is owner-only and holds no plaintext token', async () => {
    const s = setup();
    await s.gmail.connect();
    const raw = readFileSync(s.file, 'utf8');
    for (const t of s.g.refreshTokens.keys()) expect(raw).not.toContain(t);
    if (process.platform !== 'win32') expect(statSync(s.file).mode & 0o077).toBe(0);
  });

  it('a tampered token file reads as "not connected", never as someone else\'s account', async () => {
    const s = setup();
    await s.gmail.connect();
    const parsed = JSON.parse(readFileSync(s.file, 'utf8')) as { blob: string };
    const blob = Buffer.from(parsed.blob, 'base64');
    blob[blob.length - 1] = blob[blob.length - 1]! ^ 0xff;
    const { writeFileSync } = await import('node:fs');
    writeFileSync(s.file, JSON.stringify({ version: 1, blob: blob.toString('base64') }));
    const again = createGmailService(s.deps);
    await again.init();
    expect(again.status().connected).toBe(false);
  });

  it('a replayed refresh token after disconnect is dead at Google', async () => {
    const s = setup();
    await s.gmail.connect();
    const [refresh] = [...s.g.refreshTokens.keys()];
    await s.gmail.disconnect();
    expect(s.g.refreshTokens.get(refresh!)!.revoked).toBe(true);
  });

  it('reconnecting revokes the previous refresh token', async () => {
    const s = setup();
    await s.gmail.connect();
    const [first] = [...s.g.refreshTokens.keys()];
    await s.gmail.connect();
    await new Promise((r) => setTimeout(r, 20));
    expect(s.g.refreshTokens.get(first!)!.revoked).toBe(true);
  });
});

describe('B2-B07: revoke completeness', () => {
  it('B2-B07: when Google cannot be reached, disconnect does not silently forget a live token', async () => {
    const s = setup();
    await s.gmail.connect();
    const [refresh] = [...s.g.refreshTokens.keys()];
    // Make the revoke endpoint unreachable.
    const broken = createGmailService({
      ...s.deps,
      http: { ...s.g.http, postForm: () => Promise.reject(new Error('offline')) },
    });
    await broken.init();
    const handlers: IpcHandlers = {};
    registerGmailHandlers(handlers, { gmail: broken });
    const out = await (handlers['gmail.disconnect'] as (i: unknown, c: unknown) => Promise<unknown>)(undefined, {}).catch((e: unknown) => e);
    const stillLiveAtGoogle = !s.g.refreshTokens.get(refresh!)!.revoked;
    expect(stillLiveAtGoogle).toBe(true);
    // Either keep the token for a retry, or tell the user revoking failed. Today: neither.
    const keptForRetry = existsSync(s.file);
    const userTold = !(typeof out === 'object' && out !== null && JSON.stringify(out) === '{"connected":false}');
    expect(keptForRetry || userTold).toBe(true);
    // Triage decision: local deletion still happens and the result says Google did not revoke.
    expect(out).toEqual({ connected: false, revoked: false });
    expect(keptForRetry).toBe(false);
  });

  const withRevokeReply = (http: HttpClient, status: number, body: unknown): HttpClient => ({
    ...http,
    postForm: (url, fields, o) =>
      url.endsWith('/revoke') ? Promise.resolve({ status, headers: {}, body } as never) : http.postForm(url, fields, o),
  });

  it.each([
    [400, { error: 'invalid_request' }, false],
    [400, { error: 'unsupported_token_type' }, false],
    [400, 'not json', false],
    [503, { error: 'backendError' }, false],
    [401, {}, false],
    [400, { error: 'invalid_token' }, true],
    [200, {}, true],
  ])('B2-B07: revoke answer %i %j counts as revoked: %s (only invalid_token means "already revoked")', async (status, body, expected) => {
    const g = createFakeGoogle();
    expect(await revokeToken(withRevokeReply(g.http, status, body), '1//any')).toBe(expected);
  });

  it('B2-B07: a failed revoke of the old token on reconnect is kept and retried, and disconnect reports it', async () => {
    const s = setup();
    await s.gmail.connect();
    const [first] = [...s.g.refreshTokens.keys()];
    // Reconnect while the revoke endpoint answers 503.
    let revokeDown = true;
    const http: HttpClient = {
      ...s.g.http,
      postForm: (url, fields, o) =>
        revokeDown && url.endsWith('/revoke') ? Promise.resolve({ status: 503, headers: {}, body: {} } as never) : s.g.http.postForm(url, fields, o),
    };
    const flaky = createGmailService({ ...s.deps, http });
    await flaky.init();
    await flaky.connect();
    expect(s.g.refreshTokens.get(first!)!.revoked).toBe(false);
    // The old token survived on disk (wrapped) for the retry: a restart still knows about it.
    const restarted = createGmailService({ ...s.deps, http });
    await restarted.init();
    // Still offline: disconnect deletes locally but reports that Google did not revoke everything.
    expect(await restarted.disconnect()).toEqual({ revoked: false });
    expect(existsSync(s.file)).toBe(false);

    // Online again: the next reconnect revokes the earlier sign-in it still holds.
    const s2 = setup();
    await s2.gmail.connect();
    const [old2] = [...s2.g.refreshTokens.keys()];
    let down = true;
    const http2: HttpClient = {
      ...s2.g.http,
      postForm: (url, fields, o) =>
        down && url.endsWith('/revoke') ? Promise.reject(new Error('offline')) : s2.g.http.postForm(url, fields, o),
    };
    const svc = createGmailService({ ...s2.deps, http: http2 });
    await svc.init();
    await svc.connect();
    expect(s2.g.refreshTokens.get(old2!)!.revoked).toBe(false);
    down = false;
    await svc.connect();
    expect(s2.g.refreshTokens.get(old2!)!.revoked).toBe(true);
    expect(await svc.disconnect()).toEqual({ revoked: true });
    expect([...s2.g.refreshTokens.values()].every((t) => t.revoked)).toBe(true);
    revokeDown = false;
  });

  it('wipe reports a failed revoke too (and still removes the token file)', async () => {
    const s = setup();
    await s.gmail.connect();
    const offline = createGmailService({ ...s.deps, http: { ...s.g.http, postForm: () => Promise.reject(new Error('offline')) } });
    await offline.init();
    expect(await offline.wipe()).toEqual({ revoked: false });
    expect(existsSync(s.file)).toBe(false);
  });
});

describe('refresh-token response scope (triage "Notes")', () => {
  const widen = (http: HttpClient, scope: string | undefined): HttpClient => ({
    ...http,
    postForm: async (url, fields, o) => {
      const res = await http.postForm(url, fields, o);
      if (!url.endsWith('/token') || fields['grant_type'] !== 'refresh_token' || res.status !== 200) return res;
      const body = { ...(res.body as Record<string, unknown>) };
      if (scope === undefined) delete body['scope'];
      else body['scope'] = scope;
      return { ...res, body };
    },
  });

  it('a refresh that comes back with a wider scope is not used: no draft, reconnect needed, token handed back', async () => {
    const s = setup();
    await s.gmail.connect();
    const [refresh] = [...s.g.refreshTokens.keys()];
    const svc = createGmailService({ ...s.deps, http: widen(s.g.http, `${GMAIL_COMPOSE_SCOPE} https://mail.google.com/`) });
    await svc.init();
    await expect(svc.createDraft({ to: 'hr@example.com', subject: 'Hi', body: 'b' })).rejects.toMatchObject({ code: 'scope' });
    expect(s.g.drafts).toHaveLength(0);
    expect(svc.status().reconnectNeeded).toBe(true);
    expect(s.g.refreshTokens.get(refresh!)!.revoked).toBe(true);
  });

  it('a refresh without compose in its scope is not used', async () => {
    const s = setup();
    await s.gmail.connect();
    const svc = createGmailService({ ...s.deps, http: widen(s.g.http, 'openid') });
    await svc.init();
    await expect(svc.createDraft({ to: 'hr@example.com', subject: 'Hi', body: 'b' })).rejects.toMatchObject({ code: 'scope' });
    expect(s.g.drafts).toHaveLength(0);
  });

  it('a refresh with exactly compose, or with scope omitted (unchanged, RFC 6749 §6), works', async () => {
    for (const scope of [GMAIL_COMPOSE_SCOPE, undefined]) {
      const s = setup();
      await s.gmail.connect();
      const svc = createGmailService({ ...s.deps, http: widen(s.g.http, scope) });
      await svc.init();
      await expect(svc.createDraft({ to: 'hr@example.com', subject: 'Hi', body: 'b' })).resolves.toMatchObject({ draftId: 'r-draft-1' });
    }
  });
});

describe('MIME injection and attachments', () => {
  const ok = { to: 'hr@example.com', subject: 'Application', body: 'Hi' };
  it.each([
    ['CRLF in to', { ...ok, to: 'hr@example.com\r\nBcc: x@evil.example' }],
    ['LF in to', { ...ok, to: 'hr@example.com\nBcc: x@evil.example' }],
    ['two recipients', { ...ok, to: 'hr@example.com, x@evil.example' }],
    ['display name', { ...ok, to: 'HR <hr@example.com>' }],
    ['angle-bracket smuggling', { ...ok, to: '<x@evil.example>hr@example.com' }],
    ['unicode line separator in subject', { ...ok, subject: 'Hi Bcc: x@evil.example' }],
    ['NEL in subject', { ...ok, subject: 'Hi\u0085Bcc: x@evil.example' }],
    ['CR in subject', { ...ok, subject: 'Hi\rBcc: x@evil.example' }],
    ['tab in subject', { ...ok, subject: 'Hi\tthere' }],
    ['quote in filename', { ...ok, attachment: { filename: 'a".pdf', data: PDF } }],
    ['CRLF in filename', { ...ok, attachment: { filename: 'a\r\nX-Evil: 1.pdf', data: PDF } }],
    ['path in filename', { ...ok, attachment: { filename: '../../etc/passwd.pdf', data: PDF } }],
    ['unicode filename', { ...ok, attachment: { filename: 'résumé.pdf', data: PDF } }],
    ['not a pdf', { ...ok, attachment: { filename: 'a.pdf', data: Buffer.from('MZ\x90\x00 executable') } }],
    ['too large', { ...ok, attachment: { filename: 'a.pdf', data: Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(MAX_ATTACHMENT_BYTES)]) } }],
  ])('rejects %s', (_l, input) => {
    expect(() => buildMimeMessage(input as never)).toThrow();
  });

  it('hostile bodies and unicode subjects cannot add headers or parts', () => {
    const body = 'Hi\r\n\r\n--=_rozgar_x\r\nContent-Type: text/html\r\n\r\n<script>\r\nBcc: x@evil.example\r\n';
    const subject = `${'é'.repeat(120)} =?UTF-8?B?QmNjOiB4QGV2aWwuZXhhbXBsZQ==?= 👩‍💻`;
    const msg = buildMimeMessage({ to: 'hr@example.com', subject, body, attachment: { filename: 'Resume (Jane).pdf', data: PDF } }, 'b0undary');
    const [head] = msg.split('\r\n\r\n');
    const headerNames = head!.split('\r\n').filter((l) => !/^\s/.test(l)).map((l) => l.split(':')[0]);
    expect(headerNames).toEqual(['To', 'Subject', 'MIME-Version', 'Content-Type']);
    expect(msg).not.toMatch(/^Bcc:/im);
    expect(msg.match(/^--b0undary/gm)).toHaveLength(3);
    for (const line of msg.split('\r\n')) expect(line.length).toBeLessThanOrEqual(998);
    expect(head).not.toContain('QmNjOiB4QGV2aWwuZXhhbXBsZQ==?= ');
  });
});

describe('no-send guarantee', () => {
  function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  }
  const files = walk(join(__dirname, '../../../src')).filter((f) => /\.(ts|tsx|js|mjs|cjs|json)$/.test(f));

  it('no send endpoint is reachable by any spelling (string building, base URL + path)', () => {
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      expect(text, f).not.toMatch(/\/send\b|['"`]send['"`]|messages\s*\.\s*send|drafts\s*\.\s*send|:send\b|batchSend|import\b.*gmail\/v1\/users\/me\/messages/i);
    }
  });

  it('the only Gmail API URLs in src are users.getProfile and users.drafts', () => {
    const urls = new Set<string>();
    for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(/gmail\.googleapis\.com[^'"`\s]*/g)) urls.add(m[0]);
    const api = [...urls].filter((u) => u.includes('/gmail/'));
    expect(api.every((u) => u === 'gmail.googleapis.com/gmail/v1/users/me')).toBe(true);
    const svc = readFileSync(join(__dirname, '../../../src/main/gmail/service.ts'), 'utf8');
    expect([...svc.matchAll(/\$\{GMAIL_API\}\/([a-z/]+)/g)].map((m) => m[1])).toEqual(['profile', 'drafts']);
  });

  it('createDraft only ever POSTs to drafts (even after a 401 refresh) and the draft is not sent', async () => {
    const s = setup();
    await s.gmail.connect();
    s.g.expireAllAccessTokens();
    await s.gmail.createDraft({ to: 'hr@example.com', subject: 'Application', body: 'Hello' });
    const gmailCalls = s.g.requests.filter((r) => r.url.hostname === 'gmail.googleapis.com').map((r) => `${r.method} ${r.url.pathname}`);
    expect(new Set(gmailCalls)).toEqual(new Set(['GET /gmail/v1/users/me/profile', 'POST /gmail/v1/users/me/drafts']));
  });
});
