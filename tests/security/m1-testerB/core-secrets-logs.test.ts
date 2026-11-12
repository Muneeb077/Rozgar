/**
 * M1 tester B — secrets, keys, logs and wipe (SECURITY §4.1, §4.2, §4.11, §4.12).
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initCore, wipeLocalData, type Core } from '../../../src/main/db/bootstrap';
import { createFieldCipher } from '../../../src/main/db/field-crypto';
import { createLogger } from '../../../src/main/log/logger';
import { createRedactor } from '../../../src/main/log/redact';
import { registerSecretsHandlers } from '../../../src/main/secrets/handlers';
import { registerSettingsHandlers } from '../../../src/main/settings/handlers';
import { toSecretsWriter } from '../../../src/main/secrets/store';
import type { IpcHandlers } from '../../../src/main/ipc/router';
import { MIGRATIONS_FOLDER, fakeKeyWrapper, tempDir } from '../../helpers/security-core';

let tmp: ReturnType<typeof tempDir>;
const cores: Core[] = [];
beforeEach(() => {
  tmp = tempDir('rozgar-tb-core-');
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
async function start(): Promise<Core> {
  const c = await initCore({ userData: tmp.dir, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER, version: '0.1.0' });
  cores.push(c);
  return c;
}

function allFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...allFiles(p));
    else out.push(p);
  }
  return out;
}

const CANARY = 'sk-ant-api03-CANARYtesterB-0123456789abcdef';

describe('canary secret never leaves through IPC outputs, settings, logs or files', () => {
  it('secrets.set → settings.get → secrets.clear: no output, log line or file contains the value', async () => {
    const core = await start();
    const handlers = {} as IpcHandlers;
    const log = core.log.child('ipc');
    registerSecretsHandlers(handlers, { secrets: toSecretsWriter(core.secrets), log });
    registerSettingsHandlers(handlers, { settings: core.settings, secrets: toSecretsWriter(core.secrets), log });
    const call = (name: string, input: unknown) =>
      (handlers as Record<string, (i: unknown, ctx: unknown) => unknown>)[name]!(input, { event: {} });
    const outputs = [
      await call('secrets.set', { name: 'anthropic_api_key', value: CANARY }),
      await call('settings.get', undefined),
      await call('secrets.set', { name: 'jooble_api_key', value: CANARY.slice(0, 20) }),
    ];
    // Use it the way a provider would, and log an error that echoes it.
    const used = await core.secrets.getForUse('anthropic_api_key');
    expect(used).toBe(CANARY);
    core.log.error('provider said', { error: new Error(`401 for key ${CANARY}`), headers: { 'x-api-key': CANARY } });
    core.log.warn(`url https://jooble.org/api/${CANARY.slice(0, 20)}`);
    outputs.push(await call('secrets.clear', { name: 'anthropic_api_key' }));
    expect(JSON.stringify(outputs)).not.toContain(CANARY.slice(0, 20));
    core.close();
    for (const f of allFiles(tmp.dir)) {
      const bytes = readFileSync(f);
      expect(bytes.includes(Buffer.from(CANARY.slice(0, 20))), f).toBe(false);
    }
  });

  it('every file the core creates is 0600 and every dir 0700 (WAL/SHM included)', async () => {
    if (process.platform === 'win32') return;
    const core = await start();
    core.settings.set({ latex: { compiler: 'pdflatex' } });
    await core.secrets.set('github_token', 'ghp_' + 'a'.repeat(36));
    core.log.info('hello');
    for (const f of allFiles(tmp.dir)) expect(statSync(f).mode & 0o777, f).toBe(0o600);
    for (const d of [tmp.dir, core.paths.dataDir, core.paths.logsDir]) expect(statSync(d).mode & 0o777, d).toBe(0o700);
    expect(existsSync(`${core.paths.dbFile}-wal`)).toBe(true);
  });
});

describe('field encryption', () => {
  it('a blob encrypted for one field never opens as another, and 10k encryptions never reuse an IV', () => {
    const key = Buffer.alloc(32, 7);
    const c = createFieldCipher(key);
    const blob = c.encrypt('Requires sponsorship', 'requiresSponsorship');
    expect(() => c.decrypt(blob, 'salaryExpectation')).toThrow();
    expect(() => c.decrypt(blob, 'requiresSponsorship\u0000')).toThrow();
    const ivs = new Set<string>();
    for (let i = 0; i < 10_000; i++) ivs.add(c.encrypt('x', 'f').subarray(1, 13).toString('hex'));
    expect(ivs.size).toBe(10_000);
    // Wrong key: generic error, no plaintext, no key bytes.
    const other = createFieldCipher(Buffer.alloc(32, 8));
    try {
      other.decrypt(blob, 'requiresSponsorship');
      expect.unreachable();
    } catch (err) {
      expect(String((err as Error).message)).not.toMatch(/sponsorship|0707/i);
    }
  });
});

describe('wipe completeness', () => {
  it('removes the DB with its WAL/SHM, both keys, secrets and every log', async () => {
    const core = await start();
    await core.secrets.set('github_token', 'ghp_' + 'b'.repeat(36));
    core.log.info('x');
    core.close();
    await wipeLocalData(core.paths, core.secrets);
    for (const p of [core.paths.dbFile, `${core.paths.dbFile}-wal`, `${core.paths.dbFile}-shm`, core.paths.dbKeyFile, core.paths.fieldKeyFile, core.paths.secretsFile, core.paths.logsDir]) {
      expect(existsSync(p), p).toBe(false);
    }
  });

  it('B1-B04: wipe leaves crash-orphaned atomic-write temp files (wrapped keys/secrets) and other userData content behind', async () => {
    const core = await start();
    core.close();
    // What a crash between write and rename in writePrivateFileAtomic leaves, plus what Chromium keeps
    // in the same userData folder (renderer storage, caches).
    writeFileSync(`${core.paths.secretsFile}.4242.1731300000000.tmp`, 'wrapped-secrets');
    writeFileSync(`${core.paths.dbKeyFile}.4242.1731300000000.tmp`, 'wrapped-db-key');
    mkdirSync(join(tmp.dir, 'Local Storage', 'leveldb'), { recursive: true });
    writeFileSync(join(tmp.dir, 'Local Storage', 'leveldb', '000003.log'), 'renderer data');
    await wipeLocalData(core.paths, core.secrets);
    expect(allFiles(tmp.dir)).toEqual([]);
  });
});

describe('logger redaction gaps', () => {
  const r = createRedactor();
  it('baseline: Bearer tokens, sk-ant keys, +tag emails, Jooble path keys, fragments', () => {
    const out = r.redact(
      'Authorization: Bearer abcdefgh12345678 sk-ant-api03-zzzzzzzzzz jo.hn+jobs@sub.example.co.uk https://jooble.org/api/abcd-1234 https://x.example/#access_token=abcdef',
    );
    expect(out).not.toMatch(/abcdefgh12345678|zzzzzzzzzz|jo\.hn|abcd-1234|access_token/);
  });

  const GAPS = [
    ['national-format phone (PK)', 'call 0300 1234567', '1234567'],
    ['national-format phone (UK)', 'call 020 7946 0958', '7946'],
    ['en-dash phone', 'call 416–555–0199', '555'],
    ['non-ASCII digits', 'call ٤١٦٥٥٥٠١٩٩', '٤١٦٥٥٥٠١٩٩'],
    ['IDN email', 'from jöhn@exämple.ca', 'jöhn'],
    ['credential in escaped JSON (JSON-in-a-string)', 'body {\\"apiKey\\":\\"abc12345\\"}', 'abc12345'],
    ['env-style name with a prefix', 'ADZUNA_APP_ID=1a2b3c4d', '1a2b3c4d'],
    ['short bearer token', 'Authorization: Bearer abc.def', 'abc.def'],
  ] as const;
  for (const [label, input, secret] of GAPS) {
    it(`B1-B05: ${label} is masked`, () => {
      expect(r.redact(input)).not.toContain(secret);
    });
  }

  it('B1-B05: object keys are written verbatim (only values are redacted)', () => {
    const t = tempDir('rozgar-tb-log-');
    try {
      const log = createLogger({ dir: t.dir });
      log.warn('dedupe', { byEmail: { 'canary.person@example.org': 1 } });
      expect(readFileSync(join(t.dir, 'rozgar.log'), 'utf8')).not.toContain('canary.person@example.org');
    } finally {
      t.cleanup();
    }
  });

  it('Error.cause chains and AggregateError members are not serialized at all (nothing to leak)', () => {
    const t = tempDir('rozgar-tb-log-');
    try {
      const log = createLogger({ dir: t.dir });
      const inner = new Error(`token=${CANARY}`);
      log.error('x', { error: new Error('outer', { cause: inner }), agg: new AggregateError([inner], 'agg') });
      expect(readFileSync(join(t.dir, 'rozgar.log'), 'utf8')).not.toContain('CANARYtesterB');
    } finally {
      t.cleanup();
    }
  });
});
