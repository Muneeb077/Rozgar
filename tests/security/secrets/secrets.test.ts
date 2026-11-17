/**
 * M1-1 secrets store (SECURITY §4.2): wrapped at rest, write-only over IPC, never in logs, settings
 * output or error messages (canary secret).
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IPC_CHANNEL_NAMES, channels } from '../../../src/shared/contracts/ipc';
import { SECRET_NAMES } from '../../../src/shared/contracts/settings';
import { initDatabase, type RozgarDb } from '../../../src/main/db/client';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createLogger, type Logger } from '../../../src/main/log/logger';
import { createAppPaths, preparePrivateDirs, type AppPaths } from '../../../src/main/paths';
import { registerSecretsHandlers } from '../../../src/main/secrets/handlers';
import { createSecretsStore, toSecretsWriter, type SecretsStore } from '../../../src/main/secrets/store';
import { registerSettingsHandlers } from '../../../src/main/settings/handlers';
import { createSettingsStore } from '../../../src/main/settings/store';
import { MIGRATIONS_FOLDER, fakeKeyWrapper, tempDir, type FakeKeyWrapper } from '../../helpers/security-core';

const CANARY = 'sk-ant-CANARY-0123456789-zyxwvutsrq';
const PLAIN_CANARY = 'plain canary value 42'; // no recognizable token shape

let tmp: ReturnType<typeof tempDir>;
let paths: AppPaths;
let wrapper: FakeKeyWrapper;
let log: Logger;
let store: SecretsStore;

beforeEach(() => {
  tmp = tempDir('rozgar-secrets-');
  paths = createAppPaths(tmp.dir);
  preparePrivateDirs(paths);
  wrapper = fakeKeyWrapper();
  log = createLogger({ dir: paths.logsDir });
  store = createSecretsStore({ file: paths.secretsFile, keyWrapper: wrapper, onSecretValue: (v) => log.redactor.addSecret(v) });
});
afterEach(() => tmp.cleanup());

const allFilesText = (dir: string): string =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => readFileSync(join(d.parentPath, d.name)).toString('latin1'))
    .join('\n');

describe('secrets store', () => {
  it('set / has / getForUse / clear round-trip, wrapped at rest (0600)', async () => {
    expect(store.has('anthropic_api_key')).toBe(false);
    await store.set('anthropic_api_key', CANARY);
    expect(store.has('anthropic_api_key')).toBe(true);
    expect(await store.getForUse('anthropic_api_key')).toBe(CANARY);
    expect(readFileSync(paths.secretsFile, 'utf8')).not.toContain(CANARY);
    expect(readFileSync(paths.secretsFile, 'utf8')).not.toContain(Buffer.from(CANARY).toString('base64'));
    if (process.platform !== 'win32') expect(statSync(paths.secretsFile).mode & 0o777).toBe(0o600);
    await store.clear('anthropic_api_key');
    expect(store.has('anthropic_api_key')).toBe(false);
    expect(await store.getForUse('anthropic_api_key')).toBeNull();
  });

  it('configured() reports presence for every secret name', async () => {
    await store.set('github_token', 'ghp_x1234567');
    const c = store.configured();
    expect(Object.keys(c).sort()).toEqual([...SECRET_NAMES].sort());
    expect(c.github_token).toBe(true);
    expect(c.adzuna_app_key).toBe(false);
  });

  it('a blob from another OS user / keychain does not decrypt, and the error has no value', async () => {
    await store.set('jooble_api_key', CANARY);
    const other = createSecretsStore({ file: paths.secretsFile, keyWrapper: fakeKeyWrapper() });
    const err = await other.getForUse('jooble_api_key').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String((err as Error).message)).not.toContain(CANARY);
  });

  it('refuses to store when the keychain is unavailable (no plaintext fallback)', async () => {
    wrapper.available = false;
    await expect(store.set('github_token', CANARY)).rejects.toThrow(/keychain/);
    expect(existsSync(paths.secretsFile)).toBe(false);
  });

  it('rejects a malformed secrets file instead of guessing', () => {
    writeFileSync(paths.secretsFile, '{"version":1,"entries":{"anthropic_api_key":"not base64!!"}}');
    expect(() => store.has('anthropic_api_key')).toThrow(/malformed/);
    writeFileSync(paths.secretsFile, '{nope');
    expect(() => store.has('anthropic_api_key')).toThrow(/unreadable/);
  });

  it('concurrent sets do not lose updates', async () => {
    await Promise.all(SECRET_NAMES.map((n, i) => store.set(n, `value-${i}-abcdef`)));
    for (const [i, n] of SECRET_NAMES.entries()) expect(await store.getForUse(n)).toBe(`value-${i}-abcdef`);
  });

  it('re-wraps a value when the OS key rotated', async () => {
    await store.set('github_token', CANARY);
    const before = readFileSync(paths.secretsFile, 'utf8');
    wrapper.rotate = true;
    expect(await store.getForUse('github_token')).toBe(CANARY);
    wrapper.rotate = false;
    expect(readFileSync(paths.secretsFile, 'utf8')).not.toBe(before);
    expect(await store.getForUse('github_token')).toBe(CANARY);
  });

  it('clearAll removes the file', async () => {
    await store.set('github_token', CANARY);
    await store.clearAll();
    expect(existsSync(paths.secretsFile)).toBe(false);
    expect(store.configured().github_token).toBe(false);
  });

  it('toSecretsWriter exposes no way to read a value', () => {
    const w = toSecretsWriter(store);
    expect(Object.keys(w).sort()).toEqual(['clear', 'configured', 'has', 'set']);
    expect('getForUse' in w).toBe(false);
  });
});

describe('secrets over IPC (canary)', () => {
  const event = {} as IpcSenderEvent;
  let db: RozgarDb;
  let handlers: IpcHandlers;
  let router: ReturnType<typeof createIpcRouter>;

  beforeEach(async () => {
    db = await initDatabase({ paths, keyWrapper: wrapper, migrationsFolder: MIGRATIONS_FOLDER });
    handlers = {};
    registerSecretsHandlers(handlers, { secrets: toSecretsWriter(store), log });
    registerSettingsHandlers(handlers, {
      settings: createSettingsStore(db.orm, log),
      secrets: toSecretsWriter(store),
      log,
    });
    router = createIpcRouter({ handlers, isTrustedSender: () => true, onInternalError: (c, e) => log.error('ipc', { c, e }) });
  });
  afterEach(() => db.close());

  it('there is no channel that reads a secret', () => {
    expect(IPC_CHANNEL_NAMES).not.toContain('secrets.get');
    // `secrets.test` (M2-4, pre-approved) returns { ok, message, checkedAt } only.
    expect(IPC_CHANNEL_NAMES.filter((n) => n.startsWith('secrets.')).sort()).toEqual(['secrets.clear', 'secrets.set', 'secrets.test']);
    expect(Object.keys(handlers).filter((k) => k.startsWith('secrets.')).sort()).toEqual(['secrets.clear', 'secrets.set']);
  });

  it('secrets.set returns presence only; the value never appears in outputs, logs or files', async () => {
    for (const value of [CANARY, PLAIN_CANARY]) {
      const out = await router.dispatch('secrets.set', event, { name: 'anthropic_api_key', value });
      expect(out).toEqual({ ok: true, data: { name: 'anthropic_api_key', configured: true } });
      const view = await router.dispatch('settings.get', event, undefined);
      expect(view.ok).toBe(true);
      expect(JSON.stringify(view)).not.toContain(value);
      expect((view as { data: { status: { secretsConfigured: Record<string, boolean> } } }).data.status.secretsConfigured)
        .toMatchObject({ anthropic_api_key: true, github_token: false });
      // Every other channel, with a bogus payload: no output carries the value.
      for (const name of IPC_CHANNEL_NAMES) {
        const r = await router.dispatch(name, event, { name: 'anthropic_api_key' });
        expect(JSON.stringify(r)).not.toContain(value);
      }
      log.info('handled', { input: { name: 'anthropic_api_key', value }, note: `got ${value}` });
      db.sqlite.pragma('wal_checkpoint(TRUNCATE)');
      expect(allFilesText(tmp.dir)).not.toContain(value);
    }
  });

  it('a failing store yields a generic FAILED message without the value', async () => {
    wrapper.available = false;
    const out = await router.dispatch('secrets.set', event, { name: 'github_token', value: CANARY });
    expect(out.ok).toBe(false);
    expect(JSON.stringify(out)).not.toContain(CANARY);
    expect(allFilesText(paths.logsDir)).not.toContain(CANARY);
  });

  it('INVALID_INPUT issues never echo the rejected value', async () => {
    const out = await router.dispatch('secrets.set', event, { name: 'not_a_secret', value: CANARY });
    expect(out.ok).toBe(false);
    expect(JSON.stringify(out)).not.toContain(CANARY);
    const big = await router.dispatch('secrets.set', event, { name: 'github_token', value: `${CANARY}${'x'.repeat(5000)}` });
    expect(JSON.stringify(big)).not.toContain(CANARY);
  });

  it('secrets.clear reports configured=false', async () => {
    await router.dispatch('secrets.set', event, { name: 'github_token', value: CANARY });
    expect(await router.dispatch('secrets.clear', event, { name: 'github_token' })).toEqual({
      ok: true,
      data: { name: 'github_token', configured: false },
    });
  });

  it('secrets.set output schema has no value field', () => {
    const shape = (channels['secrets.set'].output as unknown as { shape: Record<string, unknown> }).shape;
    expect(Object.keys(shape).sort()).toEqual(['configured', 'name']);
  });
});
