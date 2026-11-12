/** M1-1 redacting logger (SECURITY §4.11). */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../../../src/main/log/logger';
import { createRedactor } from '../../../src/main/log/redact';
import { tempDir } from '../../helpers/security-core';

describe('redactor', () => {
  const r = createRedactor();
  it.each([
    ['mail me at jane.doe+jobs@example.co.uk now', 'mail me at [email] now'],
    ['call (416) 555-0199 today', 'call [phone] today'],
    ['call 416-555-0199', 'call [phone]'],
    ['call +1 416 555 0199', 'call [phone]'],
    ['intl +44 20 7946 0958', 'intl [phone]'],
    ['key sk-ant-api03-abcdefghijklmnop_QRSTUV', 'key [api-key]'],
    ['gh ghp_abcdefghijklmnopqrstuvwxyz0123', 'gh [token]'],
    ['pat github_pat_11ABCDEFG0123456789_abcdefghij', 'pat [token]'],
    ['Authorization: Bearer abc.def-ghi_jkl', 'Authorization: [redacted]'],
    ['bearer abcdefgh12345678', 'bearer [redacted]'],
    ['jwt eyJhbGciOi.eyJzdWIiOi.SflKxwRJSM', 'jwt [jwt]'],
    ['app_key=0123456789abcdef0123456789abcdef&x', 'app_key=[redacted]&x'],
    ['{"api_key": "abc123"}', '{"api_key": "[redacted]"}'],
    ['hex 0123456789abcdef0123456789abcdef01', 'hex [hex]'],
  ])('%s', (input, expected) => {
    expect(r.redact(input)).toBe(expected);
  });

  it('strips URL queries and key-bearing paths (Jooble), keeps host and path', () => {
    expect(r.redact('GET https://jooble.org/api/1234-abcd-SECRET then')).toBe('GET https://jooble.org/api/[redacted] then');
    expect(r.redact('https://api.adzuna.com/v1/api/jobs/ca/search/1?app_id=abc&app_key=def.')).toBe(
      'https://api.adzuna.com/v1/api/jobs/ca/search/1?[redacted].',
    );
    expect(r.redact('see https://boards-api.greenhouse.io/v1/boards/acme/jobs')).toBe(
      'see https://boards-api.greenhouse.io/v1/boards/acme/jobs',
    );
    expect(r.redact('https://u:pw@example.com/a')).toBe('https://example.com/a');
    expect(r.redact('https://x.example.com/t/abcdefghijklmnop1234567890')).toBe('https://x.example.com/t/[redacted]');
  });

  it('masks known secret values verbatim, even without a recognizable shape', () => {
    const rr = createRedactor();
    rr.addSecret('plain-looking-value');
    rr.addSecret('abc'); // too short to mask safely: ignored
    expect(rr.redact('x plain-looking-value y abc')).toBe('x [secret] y abc');
  });

  it('leaves ordinary text, ISO dates and small numbers alone', () => {
    const s = 'run 2026-11-10T22:08:53.123Z found 42 jobs in 1.3s from lever';
    expect(r.redact(s)).toBe(s);
  });
});

describe('logger', () => {
  let tmp: ReturnType<typeof tempDir>;
  beforeEach(() => {
    tmp = tempDir('rozgar-log-');
  });
  afterEach(() => tmp.cleanup());
  const lines = (file = 'rozgar.log') =>
    readFileSync(join(tmp.dir, file), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);

  it('writes redacted JSON lines with level, scope and time', () => {
    const log = createLogger({ dir: tmp.dir, now: () => new Date('2026-11-10T00:00:00Z') });
    log.child('net').info('fetched https://jooble.org/api/KEY-123456 for me@x.ca', { status: 200 });
    expect(lines()).toEqual([
      {
        t: '2026-11-10T00:00:00.000Z',
        level: 'info',
        scope: 'net',
        msg: 'fetched https://jooble.org/api/[redacted] for [email]',
        status: 200,
      },
    ]);
  });

  it('always masks credential-named fields, recursively', () => {
    const log = createLogger({ dir: tmp.dir });
    log.warn('x', { value: 'hunter2', nested: { apiKey: 'k', api_key: 'k2', ok: 'fine' }, list: [{ token: 't' }] });
    const [l] = lines();
    expect(l).toMatchObject({
      value: '[redacted]',
      nested: { apiKey: '[redacted]', api_key: '[redacted]', ok: 'fine' },
      list: [{ token: '[redacted]' }],
    });
  });

  it('omits job descriptions / resume text / prompts unless debug mode is on, and debug expires', () => {
    let now = new Date('2026-11-10T00:00:00Z');
    const log = createLogger({ dir: tmp.dir, now: () => now });
    log.info('scored', { description: 'Senior dev at Acme…', resumeText: 'My resume', prompt: 'p' });
    expect(lines()[0]).toMatchObject({
      description: '[omitted 19 chars]',
      resumeText: '[omitted 9 chars]',
      prompt: '[omitted 1 chars]',
    });
    log.setDebugUntil(new Date('2026-11-10T01:00:00Z'));
    expect(log.isDebug()).toBe(true);
    log.info('scored', { description: 'Senior dev at Acme, email hr@acme.ca' });
    expect(lines().at(-1)).toMatchObject({ description: 'Senior dev at Acme, email [email]' });
    now = new Date('2026-11-10T02:00:00Z');
    expect(log.isDebug()).toBe(false);
    log.info('scored', { description: 'again' });
    expect(lines().at(-1)).toMatchObject({ description: '[omitted 5 chars]' });
  });

  it('debug mode is capped at 24 h', () => {
    const now = new Date('2026-11-10T00:00:00Z');
    const log = createLogger({ dir: tmp.dir, now: () => now });
    log.setDebugUntil(new Date('2030-01-01T00:00:00Z'));
    expect(lines().at(-1)).toMatchObject({ until: '2026-11-11T00:00:00.000Z' });
  });

  it('logs errors as name + redacted message (no stack outside debug), and shortens the home dir', () => {
    const log = createLogger({ dir: tmp.dir, homeDir: '/Users/someone' });
    const err = Object.assign(new Error('failed for bob@example.com at /Users/someone/x'), { code: 'EACCES' });
    log.error('boom', { error: err });
    expect(lines()[0]!['error']).toEqual({ name: 'Error', message: 'failed for [email] at ~/x', code: 'EACCES' });
  });

  it('debug-level lines are dropped outside debug mode', () => {
    const log = createLogger({ dir: tmp.dir });
    log.debug('hidden');
    log.info('shown');
    expect(lines().map((l) => l['msg'])).toEqual(['shown']);
  });

  it('rotates at maxBytes and keeps at most maxFiles files', () => {
    const log = createLogger({ dir: tmp.dir, maxBytes: 1000, maxFiles: 5 });
    for (let i = 0; i < 200; i++) log.info(`line ${i} ${'x'.repeat(50)}`);
    const files = readdirSync(tmp.dir).sort();
    expect(files).toEqual(['rozgar.1.log', 'rozgar.2.log', 'rozgar.3.log', 'rozgar.4.log', 'rozgar.log']);
    for (const f of files) expect(statSync(join(tmp.dir, f)).size).toBeLessThanOrEqual(1000);
    expect(lines().at(-1)!['msg']).toMatch(/^line 199 /);
    expect(lines('rozgar.1.log').at(-1)!['msg']).not.toMatch(/^line 199 /);
  });

  it.skipIf(process.platform === 'win32')('log files are 0600', () => {
    const log = createLogger({ dir: join(tmp.dir, 'logs') });
    log.info('x');
    expect(statSync(join(tmp.dir, 'logs', 'rozgar.log')).mode & 0o777).toBe(0o600);
    expect(statSync(join(tmp.dir, 'logs')).mode & 0o777).toBe(0o700);
  });

  it('never throws, even when the directory is unusable', () => {
    const log = createLogger({ dir: join(tmp.dir, 'f', '\u0000bad') });
    expect(() => log.error('x', { a: 1 })).not.toThrow();
    expect(existsSync(join(tmp.dir, 'f'))).toBe(false);
  });

  it('handles cycles, deep objects, big arrays, buffers and long strings', () => {
    const log = createLogger({ dir: tmp.dir });
    const cyc: Record<string, unknown> = { a: 1 };
    cyc['self'] = cyc;
    log.info('x', { cyc, arr: Array.from({ length: 50 }, (_, i) => i), buf: Buffer.alloc(10), s: 'y'.repeat(5000) });
    const [l] = lines();
    expect((l!['arr'] as unknown[]).length).toBe(21);
    expect(l!['buf']).toBe('[10 bytes]');
    expect((l!['s'] as string).length).toBeLessThan(2100);
  });
});
