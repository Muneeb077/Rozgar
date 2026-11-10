/**
 * M0 tester A: applies the Drizzle schema to a real (in-memory) SQLite database and exercises the
 * SYSTEM_DESIGN §4 constraints. Uses drizzle-kit's programmatic API to generate the DDL and Node's
 * built-in `node:sqlite` (no new dependency). Skipped when `node:sqlite` is unavailable.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from 'drizzle-kit/api';
import { schema } from '../../src/main/db/schema';
import { companyNameKey } from '../../src/shared/contracts';

type Db = {
  exec(sql: string): void;
  prepare(sql: string): { get(...params: unknown[]): unknown; all(...params: unknown[]): unknown[] };
};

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
function ok(sql: string): void {
  db.exec(sql);
}
function fails(sql: string): string {
  try {
    db.exec(sql);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error(`expected failure: ${sql}`);
}

const insertCompany = (slug: string | null, ats = 'greenhouse', name = 'Acme') =>
  `INSERT INTO company (name, name_key, ats_type, board_slug, discovered_via) VALUES ('${name}', '${companyNameKey(name)}', '${ats}', ${slug === null ? 'NULL' : `'${slug}'`}, 'seed')`;
const insertJob = (companyId: number, externalId: string) =>
  `INSERT INTO job (company_id, source, external_id, url, apply_url, ats_type, title, role_family, dedupe_hash)
   VALUES (${companyId}, 'greenhouse', '${externalId}', 'https://x.ca/${externalId}', 'https://x.ca/${externalId}', 'greenhouse', 'Dev', 'tech', 'h')`;

describe.skipIf(!DatabaseSync)('DB schema applied to SQLite', () => {
  beforeEach(() => {
    db = new DatabaseSync!(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    for (const stmt of ddl) db.exec(stmt);
  });

  it('the generated DDL applies cleanly and creates every table', () => {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as {
      name: string;
    }[]).map((r) => r.name);
    expect(tables).toEqual(
      expect.arrayContaining([
        'company',
        'job',
        'match',
        'application',
        'artifact',
        'answer',
        'content_item',
        'profile',
        'app_setting',
        'discovery_run',
      ]),
    );
  });

  it('JOB(source, external_id) is unique', () => {
    ok(insertCompany('acme'));
    ok(insertJob(1, 'g1'));
    expect(fails(insertJob(1, 'g1'))).toMatch(/UNIQUE/);
  });

  it('APPLICATION(job_id) is unique — one application per job', () => {
    ok(insertCompany('acme'));
    ok(insertJob(1, 'g1'));
    ok(`INSERT INTO application (job_id, channel) VALUES (1, 'ats_form')`);
    expect(fails(`INSERT INTO application (job_id, channel) VALUES (1, 'email')`)).toMatch(/UNIQUE/);
  });

  it('COMPANY(ats_type, board_slug) is unique', () => {
    ok(insertCompany('acme', 'greenhouse', 'Acme'));
    expect(fails(insertCompany('acme', 'greenhouse', 'Acme Two'))).toMatch(/UNIQUE/);
  });

  // B0-A06: slug-less companies (aggregator employers) and case variants are never deduplicated.
  it('B0-A06: the same slug-less employer cannot be registered twice', () => {
    ok(insertCompany(null, 'workday', 'Acme Corp'));
    expect(fails(insertCompany(null, 'workday', 'Acme Corp'))).toMatch(/UNIQUE/);
    // Spelling variants share the normalized name key.
    expect(fails(insertCompany(null, 'other', 'ACME  corp.'))).toMatch(/UNIQUE/);
  });

  it('B0-A06: board slugs are unique case-insensitively', () => {
    ok(insertCompany('stripe', 'greenhouse', 'Stripe'));
    // Mixed-case slugs are rejected outright (stored lower-case), so `Stripe` cannot shadow `stripe`.
    expect(fails(insertCompany('Stripe', 'greenhouse', 'Stripe Payments'))).toMatch(/CHECK/);
  });

  it('match.score is range-checked', () => {
    ok(insertCompany('acme'));
    ok(insertJob(1, 'g1'));
    expect(fails(`INSERT INTO match (job_id, score, matched_skills, missing_skills, model) VALUES (1, 101, '[]', '[]', 'm')`)).toMatch(/CHECK/);
  });

  it('allows only one running discovery run (scheduler lock)', () => {
    const run = (id: string, state: string) =>
      `INSERT INTO discovery_run (id, state, "trigger", lease_expires_at) VALUES ('${id}', '${state}', 'manual', '2026-11-10T00:00:00Z')`;
    ok(run('a', 'running'));
    expect(fails(run('b', 'running'))).toMatch(/UNIQUE/);
    ok(run('c', 'succeeded'));
    ok(run('d', 'succeeded'));
  });

  it('content_item.source_kind / source_ref are NOT NULL and bullets cascade with their parent', () => {
    expect(fails(`INSERT INTO content_item (id, section, text) VALUES ('x', 'summary', 't')`)).toMatch(/NOT NULL/);
    ok(`INSERT INTO content_item (id, section, text, source_kind, source_ref) VALUES ('exp', 'experience', '', 'tex', 'r.tex:1')`);
    ok(`INSERT INTO content_item (id, parent_id, section, text, source_kind, source_ref) VALUES ('exp.b1', 'exp', 'experience', 'b', 'tex', 'r.tex:2')`);
    ok(`DELETE FROM content_item WHERE id = 'exp'`);
    expect(db.prepare('SELECT count(*) AS n FROM content_item').get()).toEqual({ n: 0 });
  });

  it('deleting an application cascades to its artifacts and answers', () => {
    ok(insertCompany('acme'));
    ok(insertJob(1, 'g1'));
    ok(`INSERT INTO application (job_id, channel) VALUES (1, 'ats_form')`);
    ok(`INSERT INTO artifact (application_id, kind, path, sha256) VALUES (1, 'resume_pdf', 'a.pdf', '${'a'.repeat(64)}')`);
    ok(`INSERT INTO answer (application_id, question, answer, origin) VALUES (1, 'q', 'a', 'profile')`);
    ok('DELETE FROM application WHERE id = 1');
    expect(db.prepare('SELECT (SELECT count(*) FROM artifact) + (SELECT count(*) FROM answer) AS n').get()).toEqual({ n: 0 });
  });

  it('timestamp defaults are ISO-8601 UTC strings accepted by the contracts', () => {
    ok(insertCompany('acme'));
    const row = db.prepare('SELECT created_at FROM company').get() as { created_at: string };
    expect(row.created_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  });

  // B0-A07: job→company was ON DELETE CASCADE while application→job is RESTRICT, so removing a company
  // with an application failed half-way. Decision: one rule (restrict) + soft delete via archived_at.
  it('B0-A07: company -> job restricts like job -> application; companies are archived instead', () => {
    ok(insertCompany('acme'));
    ok(insertJob(1, 'g1'));
    // A company with postings cannot be hard-deleted, with or without applications.
    expect(fails('DELETE FROM company WHERE id = 1')).toMatch(/FOREIGN KEY/);
    ok(`INSERT INTO application (job_id, channel) VALUES (1, 'ats_form')`);
    expect(fails('DELETE FROM company WHERE id = 1')).toMatch(/FOREIGN KEY/);
    ok(`UPDATE company SET archived_at = '2026-11-10T00:00:00.000Z' WHERE id = 1`);
    expect(db.prepare('SELECT count(*) AS n FROM job').get()).toEqual({ n: 1 });
    // A company without history can still be removed.
    ok(insertCompany('other', 'lever', 'Other'));
    ok('DELETE FROM company WHERE id = 2');
  });

  it('B0-A01: a job needs an apply URL or an apply email', () => {
    ok(insertCompany('acme'));
    ok(`INSERT INTO job (company_id, source, external_id, url, apply_email, ats_type, title, role_family, dedupe_hash)
        VALUES (1, 'adzuna', 'e1', 'https://x.ca/e1', 'jobs@acme.ca', 'other', 'Clerk', 'admin', 'h')`);
    expect(
      fails(`INSERT INTO job (company_id, source, external_id, url, ats_type, title, role_family, dedupe_hash)
             VALUES (1, 'adzuna', 'e2', 'https://x.ca/e2', 'other', 'Clerk', 'admin', 'h')`),
    ).toMatch(/CHECK/);
  });

  it('enum columns are TypeScript-only: SQLite accepts any text (documented in Notes)', () => {
    ok(insertCompany('acme'));
    ok(`INSERT INTO job (company_id, source, external_id, url, apply_url, ats_type, title, role_family, dedupe_hash)
        VALUES (1, 'monster', 'm1', 'u', 'u', 'nope', 't', 'astronaut', 'h')`);
  });
});
