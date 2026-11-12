import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeStartupError, initCore, wipeLocalData, type Core } from '../../../src/main/db/bootstrap';
import { DatabaseOpenError } from '../../../src/main/db/client';
import { KeyWrapperError } from '../../../src/main/secrets/key-wrapper';
import { SecretsStoreError } from '../../../src/main/secrets/store';
import { MIGRATIONS_FOLDER, fakeKeyWrapper, tempDir, type FakeKeyWrapper } from '../../helpers/security-core';

let tmp: ReturnType<typeof tempDir>;
let wrapper: FakeKeyWrapper;
const cores: Core[] = [];
const start = async (w: FakeKeyWrapper = wrapper) => {
  const c = await initCore({ userData: tmp.dir, keyWrapper: w, migrationsFolder: MIGRATIONS_FOLDER, version: '0.1.0' });
  cores.push(c);
  return c;
};

beforeEach(() => {
  tmp = tempDir('rozgar-core-');
  wrapper = fakeKeyWrapper();
});
afterEach(() => {
  for (const c of cores.splice(0)) {
    try {
      c.close();
    } catch {
      /* closed */
    }
  }
  tmp.cleanup();
});

describe('initCore', () => {
  it('creates private dirs, keys, DB, logger, secrets, settings and the HttpClient', async () => {
    const core = await start();
    for (const f of [core.paths.dbFile, core.paths.dbKeyFile, core.paths.fieldKeyFile]) expect(existsSync(f), f).toBe(true);
    expect(core.settings.get().latex.compiler).toBe('tectonic');
    expect(core.secrets.configured().github_token).toBe(false);
    expect(core.http.allowedHosts()).toContain('api.anthropic.com');
    const blob = core.fieldCipher.encrypt('x', 'f');
    expect(core.fieldCipher.decrypt(blob, 'f')).toBe('x');
    const log = readFileSync(join(core.paths.logsDir, 'rozgar.log'), 'utf8');
    expect(log).toContain('"msg":"database opened"');
  });

  it('known secret values are masked in later log lines', async () => {
    const core = await start();
    await core.secrets.set('jooble_api_key', 'plain-jooble-value');
    core.log.info('oops plain-jooble-value');
    expect(readFileSync(join(core.paths.logsDir, 'rozgar.log'), 'utf8')).not.toContain('plain-jooble-value');
  });

  it('a second start reuses the keys (field-encrypted values stay readable)', async () => {
    const a = await start();
    const blob = a.fieldCipher.encrypt('salary', 'salary');
    a.close();
    const b = await start();
    expect(b.fieldCipher.decrypt(blob, 'salary')).toBe('salary');
  });

  it('fails with a typed error for a foreign keychain, and logs it', async () => {
    (await start()).close();
    const err = await start(fakeKeyWrapper()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(readFileSync(join(tmp.dir, 'logs', 'rozgar.log'), 'utf8')).toContain('database open failed');
  });

  it('a corrupt secrets file fails startup and closes the DB', async () => {
    (await start()).close();
    writeFileSync(join(tmp.dir, 'secrets.enc.json'), 'nope');
    await expect(start()).rejects.toBeInstanceOf(SecretsStoreError);
  });
});

describe('describeStartupError', () => {
  it.each([
    new DatabaseOpenError('wrong_key', 'x'),
    new DatabaseOpenError('key_missing', 'x'),
    new DatabaseOpenError('migration_failed', 'x'),
    new DatabaseOpenError('corrupt', 'x'),
    new KeyWrapperError('x'),
    new SecretsStoreError('x'),
    new Error('/Users/someone/secret path sk-ant-123'),
    'weird',
  ])('gives a clear message without internals (%s)', (err) => {
    const m = describeStartupError(err);
    expect(m.title).toBe('Rozgar could not start');
    expect(m.detail.length).toBeGreaterThan(20);
    expect(m.detail).not.toMatch(/\/Users|sk-ant|[0-9a-f]{32}/);
  });
});

describe('wipeLocalData', () => {
  it('removes DB, keys, secrets and logs; the next start is a fresh profile', async () => {
    const core = await start();
    await core.secrets.set('github_token', 'ghp_wipe_me_123456');
    core.settings.set({ latex: { compiler: 'pdflatex' } });
    core.close();
    const removed = await wipeLocalData(core.paths, core.secrets);
    expect(removed).toEqual(['secrets', 'database', 'database key', 'field key', 'logs']);
    for (const p of [core.paths.dataDir, core.paths.dbKeyFile, core.paths.fieldKeyFile, core.paths.secretsFile, core.paths.logsDir]) {
      expect(existsSync(p), p).toBe(false);
    }
    const fresh = await start();
    expect(fresh.settings.get().latex.compiler).toBe('tectonic');
    expect(fresh.secrets.has('github_token')).toBe(false);
  });
});
