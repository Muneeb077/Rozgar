/**
 * M4-F3 / B4-X01: screening answers are field-encrypted (SECURITY §4.1) and migration
 * `0008_m4_f3_answer_crypto` + the one-time startup step (`encryptPlaintextAnswers`) convert the
 * plaintext rows of a database made by the M3/M4 schema (migrations 0000–0007): no row lost, every
 * value ciphertext, idempotent, ciphertext never encrypted twice.
 */
import { randomBytes } from 'node:crypto';
import { copyFileSync, cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApplicationRepo } from '../../../src/main/applications';
import { answerAad, encryptPlaintextAnswers } from '../../../src/main/db/answer-crypto';
import { initCore, type Core } from '../../../src/main/db/bootstrap';
import { initDatabase } from '../../../src/main/db/client';
import { createFieldCipher } from '../../../src/main/db/field-crypto';
import { createAppPaths, preparePrivateDirs } from '../../../src/main/paths';
import { createDiscoveryRepos, createJobRepo } from '../../../src/main/repos';
import type { DraftSentence } from '../../../src/shared/contracts';
import { makeJob } from '../../helpers/discovery-db';
import { fakeKeyWrapper, MIGRATIONS_FOLDER, tempDir, type FakeKeyWrapper } from '../../helpers/security-core';

const SALARY = 'ANSWER-SALARY-91357 CAD per year';
const SELFID = 'ANSWER-SELFID-c41e';
const AI_TEXT = 'ANSWER-AI-built a parser at Acme.';
const SENTENCES: DraftSentence[] = [{ text: AI_TEXT, cites: 'exp-acme.b1', citeLabel: 'Acme' }];

interface RawRow {
  id: number;
  application_id: number;
  question: string;
  answer: unknown;
  answer_type: string;
  origin: string;
  sentences: unknown;
  sentences_type: string;
}

const rawRows = (core: Core): RawRow[] =>
  core.db.sqlite
    .prepare('SELECT id, application_id, question, answer, typeof(answer) AS answer_type, origin, sentences, typeof(sentences) AS sentences_type FROM answer ORDER BY id')
    .all() as RawRow[];

/** The migrations folder as it was before this card (0000–0007). */
function m3Migrations(dir: string): string {
  const out = join(dir, 'migrations-m3');
  mkdirSync(join(out, 'meta'), { recursive: true });
  for (const f of readdirSync(MIGRATIONS_FOLDER).filter((n) => /^000[0-7]_.*\.sql$/.test(n))) copyFileSync(join(MIGRATIONS_FOLDER, f), join(out, f));
  const journal = JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')) as { entries: Array<{ idx: number; tag: string }> };
  expect(journal.entries.map((e) => e.tag)).toContain('0008_m4_f3_answer_crypto');
  journal.entries = journal.entries.filter((e) => e.idx <= 7);
  writeFileSync(join(out, 'meta', '_journal.json'), JSON.stringify(journal));
  return out;
}

let tmp: { dir: string; cleanup(): void };
let wrapper: FakeKeyWrapper;
const open: Core[] = [];

beforeEach(() => {
  tmp = tempDir('rozgar-m4f3-');
  wrapper = fakeKeyWrapper();
});
afterEach(() => {
  for (const c of open.splice(0)) c.close();
  tmp.cleanup();
});

async function core(userData: string): Promise<Core> {
  const c = await initCore({ userData, keyWrapper: wrapper, migrationsFolder: MIGRATIONS_FOLDER, version: '0.0.0-test' });
  open.push(c);
  return c;
}

/** A database made by the M3/M4 schema with two applications and plaintext answers. */
async function m3Database(userData: string): Promise<void> {
  const paths = createAppPaths(userData);
  preparePrivateDirs(paths);
  const db = await initDatabase({ paths, keyWrapper: wrapper, migrationsFolder: m3Migrations(tmp.dir) });
  try {
    const cols = db.sqlite.prepare("SELECT lower(type) AS type FROM pragma_table_info('answer') WHERE name IN ('answer', 'sentences') ORDER BY name").all() as Array<{ type: string }>;
    expect(cols.map((c) => c.type)).toEqual(['text', 'text']);
    const repos = { jobs: createJobRepo(db.orm) };
    // Raw SQL: the current company repo reads the M5 columns (0010), which this M3 schema lacks.
    const companyId = Number(
      db.sqlite.prepare("INSERT INTO company (name, name_key, ats_type, board_slug, discovered_via) VALUES ('Acme', 'acme', 'greenhouse', 'acme', 'seed')").run().lastInsertRowid,
    );
    const jobs = ['a1', 'a2'].map((x) => makeJob({ externalId: x, url: `https://boards.greenhouse.io/acme/jobs/${x}`, applyUrl: `https://boards.greenhouse.io/acme/jobs/${x}` }));
    const ids = repos.jobs.upsertMany(jobs.map((job) => ({ job, companyId })), new Date().toISOString()).inserted.map((r) => r.id);
    // The application table is unchanged by 0008, so the current repo can create the rows.
    const apps = ids.map((jobId) => createApplicationRepo(db.orm, createFieldCipher(randomBytes(32))).ensureForJob(jobId, 'ats_form').id);
    const ins = db.sqlite.prepare('INSERT INTO answer (application_id, question, answer, origin, sentences) VALUES (?, ?, ?, ?, ?)');
    ins.run(apps[0], 'What are your salary expectations?', SALARY, 'profile', null);
    ins.run(apps[0], 'What is your gender?', SELFID, 'profile', null);
    ins.run(apps[0], 'Why do you want to work here?', AI_TEXT, 'ai_draft', JSON.stringify(SENTENCES));
    ins.run(apps[1], 'Anything else?', '', 'user', null);
    ins.run(apps[1], 'What is your gender?', SELFID, 'user', null);
  } finally {
    db.close();
  }
}

describe('B4-X01: answers are field-encrypted; migration 0008 converts M3/M4 databases', () => {
  it('converts every plaintext row of a pre-0008 database copy (no row lost, values unchanged when read)', async () => {
    const original = join(tmp.dir, 'original');
    await m3Database(original);
    const copy = join(tmp.dir, 'copy');
    cpSync(original, copy, { recursive: true });

    // The untouched original: plaintext rows as the M3/M4 schema stored them.
    const before = await (async () => {
      const db = await initDatabase({ paths: createAppPaths(original), keyWrapper: wrapper, migrationsFolder: m3Migrations(tmp.dir) });
      try {
        return db.sqlite.prepare('SELECT id, application_id, question, answer, origin, sentences FROM answer ORDER BY id').all() as Array<Record<string, unknown>>;
      } finally {
        db.close();
      }
    })();
    expect(before).toHaveLength(5);

    const c = await core(copy);
    const cols = c.db.sqlite.prepare("SELECT name, lower(type) AS type FROM pragma_table_info('answer') WHERE name IN ('answer', 'sentences') ORDER BY name").all();
    expect(cols).toEqual([
      { name: 'answer', type: 'blob' },
      { name: 'sentences', type: 'blob' },
    ]);
    const rows = rawRows(c);
    expect(rows.map((r) => r.id)).toEqual(before.map((r) => r['id']));
    for (const r of rows) {
      expect(r.answer_type).toBe('blob');
      // The plaintext must not appear in the ciphertext. (An empty answer has nothing to look for: the
      // old `|| '\0'` fallback searched random ciphertext for a zero byte, which fails ~1 run in 8.)
      const plain = String(before.find((b) => b['id'] === r.id)!['answer']);
      if (plain !== '') expect(Buffer.from(r.answer as Uint8Array).includes(Buffer.from(plain))).toBe(false);
      expect(r.sentences_type === 'null' || r.sentences_type === 'blob').toBe(true);
    }
    for (const needle of [SALARY, SELFID, AI_TEXT]) {
      const hits = c.db.sqlite.prepare('SELECT count(*) AS n FROM answer WHERE instr(answer, ?) > 0 OR instr(sentences, ?) > 0').get(needle, needle) as { n: number };
      expect(hits.n, needle).toBe(0);
    }

    const repo = createApplicationRepo(c.db.orm, c.fieldCipher);
    const read = [...new Set(before.map((b) => b['application_id'] as number))].flatMap((id) => repo.draft(id)!.answers);
    expect(read.map((a) => ({ id: a.id, applicationId: a.applicationId, question: a.question, answer: a.answer, origin: a.origin }))).toEqual(
      before.map((b) => ({ id: b['id'], applicationId: b['application_id'], question: b['question'], answer: b['answer'], origin: b['origin'] })),
    );
    expect(read.find((a) => a.origin === 'ai_draft')!.sentences).toEqual(SENTENCES);
  });

  it('is idempotent: a second start converts nothing and leaves the ciphertext byte for byte', async () => {
    const userData = join(tmp.dir, 'u');
    await m3Database(userData);
    const first = await core(userData);
    const blobs = rawRows(first).map((r) => [Buffer.from(r.answer as Uint8Array).toString('hex'), r.sentences === null ? null : Buffer.from(r.sentences as Uint8Array).toString('hex')]);
    expect(encryptPlaintextAnswers(first.db.sqlite, first.fieldCipher)).toBe(0);
    first.close();
    open.splice(open.indexOf(first), 1);

    const second = await core(userData);
    expect(rawRows(second).map((r) => [Buffer.from(r.answer as Uint8Array).toString('hex'), r.sentences === null ? null : Buffer.from(r.sentences as Uint8Array).toString('hex')])).toEqual(blobs);
    const repo = createApplicationRepo(second.db.orm, second.fieldCipher);
    expect(repo.draft(1)!.answers.map((a) => a.answer)).toEqual([SALARY, SELFID, AI_TEXT]);
  });

  it('a mixed table: only plaintext values are encrypted, existing ciphertext is never encrypted twice', async () => {
    const c = await core(join(tmp.dir, 'mixed'));
    const repos = createDiscoveryRepos(c.db.orm);
    const { id: companyId } = repos.companies.upsertBoard({ name: 'Acme', atsType: 'greenhouse', boardSlug: 'acme', discoveredVia: 'seed' });
    const jobId = repos.jobs.upsertMany([{ job: makeJob({ externalId: 'm1' }), companyId }], new Date().toISOString()).inserted[0]!.id;
    const repo = createApplicationRepo(c.db.orm, c.fieldCipher);
    const appId = repo.ensureForJob(jobId, 'ats_form').id;
    repo.writeDraft(appId, {
      resume: { sections: [] } as never,
      groundingIssues: [],
      missingSkills: [],
      coverLetter: '',
      answers: [
        { question: 'What are your salary expectations?', answer: SALARY, origin: 'profile' },
        { question: 'Why us?', answer: AI_TEXT, origin: 'ai_draft', sentences: SENTENCES },
      ],
    });
    const sealed = rawRows(c);
    expect(sealed.map((r) => [r.answer_type, r.sentences_type])).toEqual([
      ['blob', 'null'],
      ['blob', 'blob'],
    ]);
    // A plaintext row as an M3 build would have left it.
    c.db.sqlite.prepare('INSERT INTO answer (application_id, question, answer, origin, sentences) VALUES (?, ?, ?, ?, ?)').run(appId, 'What is your gender?', SELFID, 'user', null);

    expect(encryptPlaintextAnswers(c.db.sqlite, c.fieldCipher)).toBe(1);
    const after = rawRows(c);
    expect(after).toHaveLength(3);
    expect(after.slice(0, 2)).toEqual(sealed);
    expect(after[2]!.answer_type).toBe('blob');
    expect(c.fieldCipher.decrypt(after[2]!.answer as Uint8Array, answerAad(appId))).toBe(SELFID);
    expect(encryptPlaintextAnswers(c.db.sqlite, c.fieldCipher)).toBe(0);
    expect(repo.draft(appId)!.answers.map((a) => a.answer)).toEqual([SALARY, AI_TEXT, SELFID]);
  });

  it('writes and edits store ciphertext bound to the application; a blob moved to another application does not open', async () => {
    const c = await core(join(tmp.dir, 'bind'));
    const repos = createDiscoveryRepos(c.db.orm);
    const { id: companyId } = repos.companies.upsertBoard({ name: 'Acme', atsType: 'greenhouse', boardSlug: 'acme', discoveredVia: 'seed' });
    const ids = repos.jobs.upsertMany(['b1', 'b2'].map((x) => ({ job: makeJob({ externalId: x, url: `https://boards.greenhouse.io/acme/jobs/${x}` }), companyId })), new Date().toISOString()).inserted.map((r) => r.id);
    const repo = createApplicationRepo(c.db.orm, c.fieldCipher);
    const [a, b] = ids.map((j) => repo.ensureForJob(j, 'ats_form').id) as [number, number];
    const base = { resume: { sections: [] } as never, groundingIssues: [], missingSkills: [], coverLetter: '' };
    repo.writeDraft(a, { ...base, answers: [{ question: 'What is your gender?', answer: SELFID, origin: 'profile' }] });
    repo.writeDraft(b, { ...base, answers: [{ question: 'Anything else?', answer: 'no', origin: 'user' }] });
    const answerId = repo.draft(a)!.answers[0]!.id;
    repo.editAnswers(a, [{ id: answerId, answer: SALARY }]);
    const row = rawRows(c).find((r) => r.id === answerId)!;
    expect(row.answer_type).toBe('blob');
    expect(Buffer.from(row.answer as Uint8Array).includes(Buffer.from(SALARY))).toBe(false);
    expect(repo.draft(a)!.answers[0]).toMatchObject({ answer: SALARY, origin: 'user' });

    // Copy application a's blob into application b's row: the AAD no longer matches.
    const bId = repo.draft(b)!.answers[0]!.id;
    c.db.sqlite.prepare('UPDATE answer SET answer = ? WHERE id = ?').run(row.answer, bId);
    expect(repo.draft(b)!.answers[0]!.answer).toBe('');
    // A different field key cannot open it either.
    expect(createApplicationRepo(c.db.orm, createFieldCipher(randomBytes(32))).draft(a)!.answers[0]!.answer).toBe('');
  });
});
