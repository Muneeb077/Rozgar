/**
 * M0 round-2 fixes (contracts & schema): B0-RA01 … B0-RA05. Complements the flipped repro tests in
 * retestA-contracts.test.ts / retestA-db-sqlite.test.ts with edge cases and no-regression checks.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from 'drizzle-kit/api';
import {
  HttpsUrlSchema,
  IPC_CHANNEL_NAMES,
  JobRecordSchema,
  JobSchema,
  PreparedApplicationSchema,
  channels,
  companyNameKey,
  isPublicHostname,
} from '../../src/shared/contracts';
import { schema } from '../../src/main/db/schema';

const job = {
  source: 'adzuna',
  externalId: '123',
  url: 'https://www.adzuna.ca/details/123',
  applyUrl: 'https://www.adzuna.ca/land/ad/123',
  atsType: 'other',
  companyName: 'Acme',
  boardSlug: null,
  title: 'Office Administrator',
  location: 'Toronto, ON',
  city: 'Toronto',
  province: 'ON',
  remote: 'onsite',
  level: 'junior',
  roleFamily: 'admin',
  lang: 'en',
  description: '',
  postedAt: null,
} as const;
const record = { ...job, id: 1, companyId: 1, dedupeHash: 'h', reviewState: 'new', discoveredAt: '2026-11-10T14:00:00.000Z' } as const;

describe('B0-RA01: applications.get', () => {
  const def = channels['applications.get'];

  it('is in the allowlist and returns a PreparedApplication', () => {
    expect(IPC_CHANNEL_NAMES).toContain('applications.get');
    expect(def.output).toBe(PreparedApplicationSchema);
  });

  it('takes exactly { applicationId }', () => {
    expect(def.input.safeParse({ applicationId: 1 }).success).toBe(true);
    for (const bad of [undefined, null, {}, { applicationId: 0 }, { applicationId: 1.5 }, { id: 1 }, { jobId: 1 }, { applicationId: 1, path: '/x' }]) {
      expect(def.input.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('B0-RA02: apply targets are nullish', () => {
  it('accepts null for one target and omission for the other, in Job and JobRecord', () => {
    for (const S of [JobSchema, JobRecordSchema]) {
      const base = S === JobSchema ? job : record;
      expect(S.safeParse({ ...base, applyUrl: null, applyEmail: 'jobs@acme.ca' }).success).toBe(true);
      expect(S.safeParse({ ...base, applyEmail: null }).success).toBe(true);
      const { applyUrl: _u, ...noUrl } = base;
      expect(S.safeParse({ ...noUrl, applyEmail: 'jobs@acme.ca' }).success).toBe(true);
    }
  });

  it('still requires at least one non-null target', () => {
    for (const S of [JobSchema, JobRecordSchema]) {
      const base = S === JobSchema ? job : record;
      const { applyUrl: _u, ...noUrl } = base;
      expect(S.safeParse({ ...base, applyUrl: null, applyEmail: null }).success).toBe(false);
      expect(S.safeParse({ ...base, applyUrl: null }).success).toBe(false);
      expect(S.safeParse(noUrl).success).toBe(false);
      expect(S.safeParse({ ...noUrl, applyEmail: null }).success).toBe(false);
    }
  });
});

describe('B0-RA03: HttpsUrlSchema rejects LAN-only names', () => {
  it.each([
    'https://nas./',
    'https://NAS/',
    'https://printer.lan./',
    'https://box.localdomain/',
    'https://localdomain/',
    'https://lan/',
    'https://ip6-loopback/',
    'https://local./',
    'https://foo.home.arpa/',
  ])('rejects %s', (url) => {
    expect(HttpsUrlSchema.safeParse(url).success).toBe(false);
  });

  it.each([
    'https://boards.greenhouse.io/acme',
    'https://jobs.lever.co/acme',
    'https://example.ca/',
    'https://xn--bcher-kva.example/',
    'https://landing.example.com/',
    'https://example.co.uk./',
  ])('still accepts %s', (url) => {
    expect(HttpsUrlSchema.safeParse(url).success).toBe(true);
  });
});

describe('B0-RA04: isPublicHostname for every IP form', () => {
  it.each([
    // unbracketed IPv6, as dns.lookup returns it
    '::1',
    '::',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:8.8.8.8',
    '::127.0.0.1',
    '64:ff9b::7f00:1',
    'fe80::1',
    'FE80::1',
    'fd00::1',
    'fc00::1',
    'ff02::1',
    '2001:db8::1',
    '2001:0db8:0000::1',
    '0:0:0:0:0:0:0:1',
    // bracketed IPv6
    '[::1]',
    '[::ffff:127.0.0.1]',
    '[fd00::1]',
    // malformed / ambiguous
    '[::1',
    '::1]',
    '[]',
    '[example.com]',
    'fe80::1%eth0',
    'gggg::1',
    'example.com:443',
    // IPv4 shorthands and alternate notations
    '2130706433',
    '127.1',
    '127.0.1',
    '0x7f.1',
    '0x7f000001',
    '0177.0.0.1',
    '017700000001',
    '10.1',
    '192.168.1',
    '0',
    '0.0.0.0',
    '169.254.169.254',
    '127.0.0.1.',
    '3232235777', // 192.168.1.1
    // names
    'localhost',
    'LOCALHOST.',
    'nas',
    'printer.local',
    'a.localhost',
    'svc.internal',
    'router.lan',
    'localhost.localdomain',
    'ip6-localhost',
    // injection-ish strings that a URL parser would reinterpret
    'example.com@127.0.0.1',
    'example.com/127.0.0.1',
    '127.0.0.1#.example.com',
    'example.com\\@10.0.0.1',
    '%31%32%37.0.0.1',
    ' example.com',
    'exa mple.com',
    '',
    '.',
    '..',
    'a..com',
    '.example.com',
  ])('isPublicHostname(%j) is false', (host) => {
    expect(isPublicHostname(host)).toBe(false);
  });

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '134744072', // 8.8.8.8 in decimal: still public once normalized
    '2606:4700:4700::1111',
    '[2606:4700:4700::1111]',
    '2a00:1450:4001:80b::200e',
    'example.com',
    'EXAMPLE.com.',
    'boards.greenhouse.io',
    'xn--bcher-kva.example',
  ])('isPublicHostname(%j) is true', (host) => {
    expect(isPublicHostname(host)).toBe(true);
  });

  it('agrees with itself on new URL().hostname for shorthand hosts', () => {
    for (const h of ['127.1', '0x7f.1', '2130706433', '[::ffff:127.0.0.1]', '[fd00::1]']) {
      expect(isPublicHostname(new URL(`https://${h}/`).hostname)).toBe(isPublicHostname(h));
    }
  });
});

describe('B0-RA05: companyNameKey keeps combining marks', () => {
  it('distinguishes names that differ only in vowel signs, in several scripts', () => {
    expect(companyNameKey('टाटा')).not.toBe(companyNameKey('टीटी'));
    expect(companyNameKey('بَنك')).not.toBe(companyNameKey('بِنك'));
    expect(companyNameKey('ไทย')).toBe('ไทย');
  });

  it('still collapses punctuation and stays idempotent', () => {
    expect(companyNameKey('Acme, Inc.')).toBe('acme inc');
    for (const n of ['टाटा कंसल्टेंसी', 'Café Ünïcode', `${'a'.repeat(299)} b`, 'ﷺ'.repeat(30)]) {
      const k = companyNameKey(n);
      expect(companyNameKey(k)).toBe(k);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// SQLite: the name-key index is partial; the board index still holds.
// ---------------------------------------------------------------------------------------------

type Db = { exec(sql: string): void };
let DatabaseSync: (new (path: string) => Db) | undefined;
try {
  ({ DatabaseSync } = (await import('node:sqlite')) as unknown as { DatabaseSync: new (path: string) => Db });
} catch {
  DatabaseSync = undefined;
}
const ddl = await generateSQLiteMigration(await generateSQLiteDrizzleJson({}), await generateSQLiteDrizzleJson(schema));
let sqlite: Db;
const tryExec = (sql: string): string | null => {
  try {
    sqlite.exec(sql);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
};
const company = (name: string, ats: string, slug: string | null) =>
  `INSERT INTO company (name, name_key, ats_type, board_slug, discovered_via) VALUES ('${name}', '${companyNameKey(name)}', '${ats}', ${slug === null ? 'NULL' : `'${slug}'`}, 'seed')`;

describe.skipIf(!DatabaseSync)('B0-RA01 / B0-RA05 in SQLite', () => {
  beforeEach(() => {
    sqlite = new DatabaseSync!(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    for (const stmt of ddl) sqlite.exec(stmt);
  });

  it('a board row and a slug-less row of the same employer coexist', () => {
    expect(tryExec(company('Acme', 'greenhouse', 'acme'))).toBeNull();
    expect(tryExec(company('Acme', 'other', null))).toBeNull();
  });

  it('two slug-less rows with the same name key still conflict', () => {
    expect(tryExec(company('Acme', 'other', null))).toBeNull();
    expect(tryExec(company('ACME', 'workday', null))).toMatch(/UNIQUE/);
  });

  it('the same board twice still conflicts', () => {
    expect(tryExec(company('Acme', 'lever', 'acme'))).toBeNull();
    expect(tryExec(company('Acme Corp', 'lever', 'acme'))).toMatch(/UNIQUE/);
  });

  it('an application row stores the draft; a new row defaults to empty lists', () => {
    expect(tryExec(company('Acme', 'other', null))).toBeNull();
    expect(
      tryExec(`INSERT INTO job (company_id, source, external_id, url, apply_email, ats_type, title, role_family, dedupe_hash)
               VALUES (1, 'adzuna', 'e1', 'https://x.ca/1', 'jobs@acme.ca', 'other', 'Dev', 'tech', 'h')`),
    ).toBeNull();
    expect(tryExec(`INSERT INTO application (job_id, channel) VALUES (1, 'email')`)).toBeNull();
    expect(
      tryExec(`UPDATE application SET tailored_resume = '{"sections":[]}', grounding_issues = '[]',
               missing_skills = '["Go"]', cover_letter = 'Dear team' WHERE id = 1`),
    ).toBeNull();
    expect(tryExec(`UPDATE application SET missing_skills = NULL WHERE id = 1`)).toMatch(/NOT NULL/);
  });
});
