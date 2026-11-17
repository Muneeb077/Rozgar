/**
 * `secrets.test` (M2-4): one read-only request per service through the real HttpClient (fake
 * transport, no network); the result never carries the key; ≤ 1 test per service per 10 s.
 */
import { describe, expect, it } from 'vitest';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createKeyTester, registerKeyTestHandlers, KEY_TEST_INTERVAL_MS } from '../../../src/main/keytest';
import { createHttpClient } from '../../../src/main/net/http';
import { SecretsStoreError } from '../../../src/main/secrets/store';
import { SECRET_NAMES, type SecretName } from '../../../src/shared/contracts/settings';
import { PUBLIC_IP, fakeResolver, fakeTransport, type FakeReply } from '../../helpers/fake-transport';

const KEYS: Record<SecretName, string> = {
  anthropic_api_key: 'sk-ant-api03-CANARYanthropic0000000000',
  adzuna_app_id: 'CANARYadzunaid',
  adzuna_app_key: 'CANARYadzunakey00000000',
  jooble_api_key: 'CANARY-jooble-0000-1111',
  github_token: 'ghp_CANARYgithub000000000000000000000000',
  gmail_client_id: '123456789012-canaryclientid0000000000.apps.googleusercontent.com',
  gmail_client_secret: 'GOCSPX-CANARYgmailSecret0000',
};

const HOSTS = { 'api.anthropic.com': PUBLIC_IP, 'api.adzuna.com': PUBLIC_IP, 'jooble.org': PUBLIC_IP, 'api.github.com': PUBLIC_IP };

function setup(opts: { status?: number; body?: unknown; stored?: Partial<Record<SecretName, string>>; throwOnRead?: boolean } = {}) {
  const reply = (): FakeReply => ({
    status: opts.status ?? 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(opts.body ?? { echo: Object.values(KEYS) }),
  });
  const routes = {
    'api.anthropic.com/v1/models': reply,
    'api.adzuna.com/v1/api/jobs/ca/search/1': reply,
    [`jooble.org/api/${KEYS.jooble_api_key}`]: reply,
    'api.github.com/rate_limit': reply,
  };
  const fake = fakeTransport(routes);
  const http = createHttpClient({ version: '0.0.0-test', transport: fake.transport, resolver: fakeResolver(HOSTS) });
  const stored = opts.stored ?? KEYS;
  let t = Date.parse('2026-11-12T10:00:00Z');
  const tester = createKeyTester({
    http,
    now: () => new Date(t),
    secrets: {
      getForUse: (name) => {
        if (opts.throwOnRead) return Promise.reject(new SecretsStoreError(`The stored ${name} could not be decrypted; set it again in Settings`));
        return Promise.resolve(stored[name] ?? null);
      },
    },
  });
  const handlers: IpcHandlers = {};
  registerKeyTestHandlers(handlers, { tester });
  const router = createIpcRouter({ isTrustedSender: () => true, handlers });
  const event = {} as IpcSenderEvent;
  const call = (name: SecretName) => router.dispatch('secrets.test', event, { name });
  return { fake, call, advance: (ms: number) => (t += ms) };
}

const noKeys = (s: string) => {
  for (const v of Object.values(KEYS)) expect(s).not.toContain(v);
};

describe('secrets.test', () => {
  it('Anthropic: GET /v1/models?limit=1 with x-api-key, read-only', async () => {
    const s = setup();
    const r = await s.call('anthropic_api_key');
    expect(r).toMatchObject({ ok: true, data: { ok: true } });
    const req = s.fake.requests[0]!;
    expect(req.method).toBe('GET');
    expect(req.url.href).toBe('https://api.anthropic.com/v1/models?limit=1');
    expect(req.headers['x-api-key']).toBe(KEYS.anthropic_api_key);
    expect(req.headers['anthropic-version']).toBe('2023-06-01');
    noKeys(JSON.stringify(r));
  });

  it('Adzuna: one 1-result search with both id and key; either name tests the pair', async () => {
    const s = setup();
    const r = await s.call('adzuna_app_key');
    expect(r).toMatchObject({ ok: true, data: { ok: true } });
    const url = s.fake.requests[0]!.url;
    expect(url.pathname).toBe('/v1/api/jobs/ca/search/1');
    expect(url.searchParams.get('results_per_page')).toBe('1');
    expect(url.searchParams.get('app_id')).toBe(KEYS.adzuna_app_id);
    expect(url.searchParams.get('app_key')).toBe(KEYS.adzuna_app_key);
    noKeys(JSON.stringify(r));
    // Same service: the other name is rate-limited too.
    const again = await s.call('adzuna_app_id');
    expect(again).toMatchObject({ ok: false, error: { code: 'FAILED' } });
  });

  it('Adzuna: missing half of the pair makes no request', async () => {
    const s = setup({ stored: { adzuna_app_id: KEYS.adzuna_app_id } });
    const r = await s.call('adzuna_app_id');
    expect(r).toMatchObject({ ok: true, data: { ok: false, message: 'Save both the Adzuna App ID and App Key first.' } });
    expect(s.fake.requests).toHaveLength(0);
  });

  it('Adzuna: 400 AUTH_FAIL is reported as a rejected key', async () => {
    const s = setup({ status: 400, body: { exception: 'AUTH_FAIL' } });
    const r = await s.call('adzuna_app_id');
    expect(r).toMatchObject({ ok: true, data: { ok: false, message: 'Adzuna rejected the key. Check it and save it again.' } });
  });

  it('Jooble: POST with ResultOnPage 1', async () => {
    const s = setup();
    const r = await s.call('jooble_api_key');
    expect(r).toMatchObject({ ok: true, data: { ok: true } });
    const req = s.fake.requests[0]!;
    expect(req.method).toBe('POST');
    expect(JSON.parse(req.body!.toString('utf8'))).toMatchObject({ ResultOnPage: '1' });
    noKeys(JSON.stringify(r));
  });

  it('GitHub: GET /rate_limit with a bearer token; shows remaining quota only', async () => {
    const s = setup({ body: { resources: { core: { remaining: 4990, limit: 5000 } }, token: KEYS.github_token } });
    const r = await s.call('github_token');
    expect(r).toMatchObject({ ok: true, data: { ok: true, message: 'Connected to GitHub. The token works. 4990 of 5000 requests left this hour.' } });
    expect(s.fake.requests[0]!.headers['authorization']).toBe(`Bearer ${KEYS.github_token}`);
    noKeys(JSON.stringify(r));
  });

  it.each([
    [401, 'rejected the key'],
    [403, 'rejected the key'],
    [429, 'rate-limiting'],
    [503, 'having problems'],
    [404, 'HTTP 404'],
  ])('HTTP %i -> ok:false with a fixed message, never echoing the body', async (status, text) => {
    for (const name of ['anthropic_api_key', 'adzuna_app_id', 'jooble_api_key', 'github_token'] as const) {
      const s = setup({ status });
      const r = await s.call(name);
      expect(r.ok).toBe(true);
      if (r.ok) {
        const data = r.data as { ok: boolean; message: string; checkedAt: string };
        expect(data.ok).toBe(false);
        expect(data.message).toContain(text);
        expect(data.checkedAt).toBe('2026-11-12T10:00:00.000Z');
      }
      noKeys(JSON.stringify(r));
    }
  });

  it.each(['gmail_client_id', 'gmail_client_secret'] as const)('%s: fixed "Use Connect Gmail" message, no request, no rate limit', async (name) => {
    const s = setup();
    for (let i = 0; i < 3; i++) {
      const r = await s.call(name);
      expect(r).toMatchObject({ ok: true, data: { ok: false, message: 'Use Connect Gmail to test the Google client ID and secret.' } });
      noKeys(JSON.stringify(r));
    }
    expect(s.fake.requests).toHaveLength(0);
  });

  it('no saved key: ok:false, no request', async () => {
    const s = setup({ stored: {} });
    for (const name of SECRET_NAMES) {
      s.advance(KEY_TEST_INTERVAL_MS);
      const r = await s.call(name);
      expect(r).toMatchObject({ ok: true, data: { ok: false } });
    }
    expect(s.fake.requests).toHaveLength(0);
  });

  it('network failure: a generic message, nothing from the error', async () => {
    const s = setup();
    const r = await createKeyTester({
      http: createHttpClient({ version: '0', transport: s.fake.transport, resolver: fakeResolver({}) }),
      secrets: { getForUse: () => Promise.resolve(KEYS.jooble_api_key) },
    }).test('jooble_api_key');
    expect(r).toMatchObject({ ok: false, message: 'Could not reach Jooble. Check your internet connection.' });
  });

  it('an undecryptable stored key gives a fixed message', async () => {
    const s = setup({ throwOnRead: true });
    const r = await s.call('github_token');
    expect(r).toMatchObject({ ok: true, data: { ok: false, message: 'The saved GitHub key could not be read. Save it again.' } });
  });

  it('rate limit: one test per service per 10 s; other services are independent', async () => {
    const s = setup();
    expect((await s.call('github_token')).ok).toBe(true);
    const blocked = await s.call('github_token');
    expect(blocked).toEqual({ ok: false, error: { code: 'FAILED', message: 'Please wait 10 s before testing GitHub again.' } });
    expect((await s.call('anthropic_api_key')).ok).toBe(true);
    s.advance(9_000);
    expect(await s.call('github_token')).toMatchObject({ ok: false, error: { message: 'Please wait 1 s before testing GitHub again.' } });
    s.advance(1_000);
    expect((await s.call('github_token')).ok).toBe(true);
    expect(s.fake.requests.filter((r) => r.url.hostname === 'api.github.com')).toHaveLength(2);
  });

  it('a clock jump backwards does not lock a service out', async () => {
    const s = setup();
    await s.call('github_token');
    s.advance(-60_000);
    expect(await s.call('github_token')).toMatchObject({ ok: true, data: { ok: true } });
  });
});
