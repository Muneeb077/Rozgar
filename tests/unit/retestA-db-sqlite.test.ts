/**
 * M0 round-1 RETEST, tester A: the fixed schema applied to a real in-memory SQLite (node:sqlite +
 * drizzle-kit DDL). `it.fails` cases reproduce bugs in docs/loop/M0/bugs-retestA.md.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from 'drizzle-kit/api';
import { schema } from '../../src/main/db/schema';
import { companyNameKey } from '../../src/shared/contracts';

type Db = { exec(sql: string): void };

let DatabaseSync: (new (path: string) => Db) | undefined;
try {
  ({ DatabaseSync } = (await import('node:sqlite')) as unknown as { DatabaseSync: new (path: string) => Db });
} catch {
  DatabaseSync = undefined;
}

const ddl = await generateSQLiteMigration(
  await generateSQLiteDrizzleJson({}),
  await generateSQLiteDrizzleJson(schema),
);

let db: Db;
function tryExec(sql: string): string | null {
  try {
    db.exec(sql);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}
const company = (name: string, ats: string, slug: string | null) =>
  `INSERT INTO company (name, name_key, ats_type, board_slug, discovered_via) VALUES ('${name}', '${companyNameKey(name)}', '${ats}', ${slug === null ? 'NULL' : `'${slug}'`}, 'seed')`;
const job = (cols: string, vals: string) =>
  `INSERT INTO job (company_id, source, external_id, url, ats_type, title, role_family, dedupe_hash${cols})
   VALUES (1, 'adzuna', 'e1', 'https://x.ca/1', 'other', 'Dev', 'tech', 'h'${vals})`;

describe.skipIf(!DatabaseSync)('retest: fixed schema in SQLite', () => {
  beforeEach(() => {
    db = new DatabaseSync!(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    for (const stmt of ddl) db.exec(stmt);
  });

  it('B0-A01: job_apply_target CHECK is enforced; email-only rows insert', () => {
    expect(tryExec(company('Acme', 'other', null))).toBeNull();
    expect(tryExec(job('', ''))).toMatch(/CHECK/);
    expect(tryExec(job(', apply_email', ", 'jobs@acme.ca'"))).toBeNull();
  });

  it('B0-A07: an archived company keeps its jobs; deleting it is refused', () => {
    expect(tryExec(company('Acme', 'other', null))).toBeNull();
    expect(tryExec(job(', apply_email', ", 'jobs@acme.ca'"))).toBeNull();
    expect(tryExec(`UPDATE company SET archived_at = '2026-11-10T00:00:00.000Z' WHERE id = 1`)).toBeNull();
    expect(tryExec('DELETE FROM company WHERE id = 1')).toMatch(/FOREIGN KEY/);
  });

  // The name-key unique index applies to every company, not just slug-less ones, so one employer can
  // never be registered with a second public board (e.g. after moving from Lever to Greenhouse, or a
  // regional board), and distinct employers with the same normalized name collide.
  it.fails('B0-RA05: the same employer can be registered on two different boards', () => {
    expect(tryExec(company('Acme', 'lever', 'acme'))).toBeNull();
    expect(tryExec(company('Acme', 'greenhouse', 'acme'))).toBeNull();
  });
});
