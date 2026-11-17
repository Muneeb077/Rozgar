/**
 * "Test connection" for saved API keys (`secrets.test`, M2-4). One cheap, read-only request per
 * service through the shared `HttpClient` (allowlist, DNS checks, caps):
 *
 * | Secret | Request |
 * |---|---|
 * | `anthropic_api_key` | `GET api.anthropic.com/v1/models?limit=1` (lists models; costs no tokens) |
 * | `adzuna_app_id` / `adzuna_app_key` | `GET api.adzuna.com/v1/api/jobs/ca/search/1?results_per_page=1` (needs both) |
 * | `jooble_api_key` | `POST jooble.org/api/<key>` with `ResultOnPage: 1` |
 * | `github_token` | `GET api.github.com/rate_limit` (does not count against the limit) |
 * | `gmail_client_id` / `gmail_client_secret` | none: fixed "Use Connect Gmail" message (the OAuth flow is the test) |
 *
 * Messages are fixed text chosen from the status code: they never contain the key, the URL or the
 * response body. At most one test per service every 10 s (the Adzuna id and key share one slot).
 */
import type { HttpClient, HttpResponse } from '../../shared/contracts/job';
import type { SecretTestResult } from '../../shared/contracts/ipc';
import type { SecretName } from '../../shared/contracts/settings';
import type { Logger } from '../log/logger';
import { isHttpClientError } from '../net/errors';
import { SecretsStoreError } from '../secrets/store';

export type KeyTestService = 'anthropic' | 'adzuna' | 'jooble' | 'github';

/** The Gmail OAuth client is checked by `gmail.connect`, not by a key test. */
export const GMAIL_CLIENT_SECRET_NAMES = ['gmail_client_id', 'gmail_client_secret'] as const satisfies readonly SecretName[];
export const GMAIL_KEY_TEST_MESSAGE = 'Use Connect Gmail to test the Google client ID and secret.';

type TestableSecret = Exclude<SecretName, (typeof GMAIL_CLIENT_SECRET_NAMES)[number]>;

export const SERVICE_FOR_SECRET: Record<TestableSecret, KeyTestService> = {
  anthropic_api_key: 'anthropic',
  adzuna_app_id: 'adzuna',
  adzuna_app_key: 'adzuna',
  jooble_api_key: 'jooble',
  github_token: 'github',
};

export const SERVICE_LABEL: Record<KeyTestService, string> = {
  anthropic: 'Anthropic',
  adzuna: 'Adzuna',
  jooble: 'Jooble',
  github: 'GitHub',
};

export const KEY_TEST_INTERVAL_MS = 10_000;
export const KEY_TEST_TIMEOUT_MS = 15_000;

export const ANTHROPIC_MODELS_URL = 'https://api.anthropic.com/v1/models?limit=1';
export const ANTHROPIC_VERSION = '2023-06-01';
export const ADZUNA_SEARCH_URL = 'https://api.adzuna.com/v1/api/jobs/ca/search/1';
export const JOOBLE_API = 'https://jooble.org/api';
export const GITHUB_RATE_LIMIT_URL = 'https://api.github.com/rate_limit';

export class KeyTestRateLimitedError extends Error {
  constructor(readonly service: KeyTestService, readonly waitSeconds: number) {
    super(`Please wait ${waitSeconds} s before testing ${SERVICE_LABEL[service]} again.`);
    this.name = 'KeyTestRateLimitedError';
  }
}

export interface KeyTesterDeps {
  /** Main-process secret access (decrypts at the moment of use). */
  secrets: { getForUse(name: SecretName): Promise<string | null> };
  http: HttpClient;
  now?: () => Date;
  log?: Logger;
}

export interface KeyTester {
  /** Throws {@link KeyTestRateLimitedError} when the service was tested less than 10 s ago. */
  test(name: SecretName): Promise<SecretTestResult>;
}

type Outcome = { ok: boolean; message: string };

function describeStatus(service: KeyTestService, status: number): Outcome {
  const label = SERVICE_LABEL[service];
  if (status >= 200 && status < 300) return { ok: true, message: `Connected to ${label}. The key works.` };
  if (status === 401 || status === 403) return { ok: false, message: `${label} rejected the key. Check it and save it again.` };
  if (status === 429) return { ok: false, message: `${label} is rate-limiting requests right now. Try again in a few minutes.` };
  if (status >= 500) return { ok: false, message: `${label} is having problems (HTTP ${status}). Try again later.` };
  return { ok: false, message: `${label} answered with HTTP ${status}. Check the key and try again.` };
}

function githubDetail(res: HttpResponse<unknown>): string {
  const core = (res.body as { resources?: { core?: { remaining?: unknown; limit?: unknown } } } | null)?.resources?.core;
  const remaining = core?.remaining;
  const limit = core?.limit;
  if (typeof remaining === 'number' && typeof limit === 'number' && Number.isInteger(remaining) && Number.isInteger(limit)) {
    return ` ${remaining} of ${limit} requests left this hour.`;
  }
  return '';
}

export function createKeyTester(deps: KeyTesterDeps): KeyTester {
  const now = deps.now ?? (() => new Date());
  const lastRun = new Map<KeyTestService, number>();

  async function run(service: KeyTestService): Promise<Outcome> {
    const opts = { timeoutMs: KEY_TEST_TIMEOUT_MS };
    const label = SERVICE_LABEL[service];
    const missing = (what: string): Outcome => ({ ok: false, message: `No ${what} is saved yet.` });
    switch (service) {
      case 'anthropic': {
        const key = await deps.secrets.getForUse('anthropic_api_key');
        if (!key) return missing('Anthropic API key');
        const res = await deps.http.getJson(ANTHROPIC_MODELS_URL, {
          ...opts,
          headers: { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION },
        });
        return describeStatus(service, res.status);
      }
      case 'adzuna': {
        const appId = await deps.secrets.getForUse('adzuna_app_id');
        const appKey = await deps.secrets.getForUse('adzuna_app_key');
        if (!appId || !appKey) return { ok: false, message: 'Save both the Adzuna App ID and App Key first.' };
        const q = new URLSearchParams({ app_id: appId, app_key: appKey, results_per_page: '1', what: 'developer' });
        const res = await deps.http.getJson(`${ADZUNA_SEARCH_URL}?${q.toString()}`, opts);
        // Adzuna reports a bad id/key as 400 AUTH_FAIL as well as 401.
        const exception = (res.body as { exception?: unknown } | null)?.exception;
        if (res.status === 400 && typeof exception === 'string' && /AUTH/i.test(exception)) {
          return describeStatus(service, 401);
        }
        return describeStatus(service, res.status);
      }
      case 'jooble': {
        const key = await deps.secrets.getForUse('jooble_api_key');
        if (!key) return missing('Jooble API key');
        const res = await deps.http.postJson(
          `${JOOBLE_API}/${encodeURIComponent(key)}`,
          { keywords: 'developer', location: 'Canada', page: '1', ResultOnPage: '1' },
          opts,
        );
        return describeStatus(service, res.status);
      }
      case 'github': {
        const token = await deps.secrets.getForUse('github_token');
        if (!token) return missing('GitHub token');
        const res = await deps.http.getJson(GITHUB_RATE_LIMIT_URL, {
          ...opts,
          headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
        });
        const outcome = describeStatus(service, res.status);
        return outcome.ok ? { ok: true, message: `Connected to ${label}. The token works.${githubDetail(res)}` } : outcome;
      }
    }
  }

  return {
    async test(name) {
      if ((GMAIL_CLIENT_SECRET_NAMES as readonly string[]).includes(name)) {
        return { ok: false, message: GMAIL_KEY_TEST_MESSAGE, checkedAt: now().toISOString() };
      }
      const service = (SERVICE_FOR_SECRET as Partial<Record<SecretName, KeyTestService>>)[name];
      if (service === undefined) return { ok: false, message: 'This secret has no connection test.', checkedAt: now().toISOString() };
      const t = now().getTime();
      const last = lastRun.get(service);
      if (last !== undefined && t - last < KEY_TEST_INTERVAL_MS && t >= last) {
        throw new KeyTestRateLimitedError(service, Math.ceil((KEY_TEST_INTERVAL_MS - (t - last)) / 1000));
      }
      lastRun.set(service, t);
      let outcome: Outcome;
      try {
        outcome = await run(service);
      } catch (err) {
        const code = isHttpClientError(err) ? err.code : err instanceof SecretsStoreError ? 'secrets' : 'unknown';
        deps.log?.warn('key test failed', { service, code });
        outcome =
          code === 'secrets'
            ? { ok: false, message: `The saved ${SERVICE_LABEL[service]} key could not be read. Save it again.` }
            : code === 'TIMEOUT'
            ? { ok: false, message: `${SERVICE_LABEL[service]} did not answer in time. Check your internet connection.` }
            : { ok: false, message: `Could not reach ${SERVICE_LABEL[service]}. Check your internet connection.` };
      }
      deps.log?.info('key test', { service, ok: outcome.ok });
      return { ok: outcome.ok, message: outcome.message, checkedAt: now().toISOString() };
    },
  };
}
