/**
 * M4-3, SECURITY §5 "Manual: open DB file without key, inspect logs, inspect Tracker.xlsx", automated
 * on a real temp profile after a full mocked flow (tests/integration/m4-3/seed.ts):
 *
 *   (a) the database files cannot be opened without the key (no key, wrong key) and contain none of the
 *       fixture's personal data in plaintext; neither do the wrapped keys, the secrets file or the Gmail
 *       token file; every file is owner-only;
 *   (b) the log files contain no fixture PII, tokens or keys (and the flow did log);
 *   (c) Tracker.xlsx has exactly the allowed columns (SECURITY §4.3) and none of the fixture's PII.
 *
 * Synthetic data only, no network (the fake Google answers over an in-process transport).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initCore } from '../../../src/main/db/bootstrap';
import { GMAIL_TOKEN_FILE } from '../../../src/main/gmail';
import { createProfileStore } from '../../../src/main/profile';
import { TRACKER_COLUMNS, TRACKER_FILE_NAME } from '../../../src/main/tracker';
import { fakeKeyWrapper, MIGRATIONS_FOLDER } from '../../helpers/security-core';
import { FIXTURE, findNeedles, piiNeedles, seedProfile, type SeededProfile } from './seed';

let s: SeededProfile;
let needles: string[];

const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));

beforeAll(async () => {
  s = await seedProfile();
  // The tokens Google issued are secrets too.
  needles = piiNeedles(s.tokens());
  expect(s.tokens().length).toBeGreaterThan(0);
  // Close the core: SQLite checkpoints the WAL into the main file (what a copied backup holds).
  s.core.close();
}, 60_000);
afterAll(() => s?.cleanup());

describe('(a) the database at rest', () => {
  const dbFiles = () => walk(s.core.paths.dataDir);

  it('the flow really stored the fixture data (reopened with the right key)', async () => {
    const core = await initCore({ userData: s.userData, keyWrapper: s.wrapper, migrationsFolder: MIGRATIONS_FOLDER, version: '0.0.0-m4-3' });
    try {
      const p = createProfileStore({ orm: core.db.orm, cipher: core.fieldCipher }).get();
      expect(p.contact.email).toBe(FIXTURE.email);
      expect(p.salary?.min).toBe(FIXTURE.salaryMin);
      expect(p.selfId.genderSelfDescribe).toBe(FIXTURE.genderSelfDescribe);
      const statuses = core.db.sqlite.prepare('SELECT status FROM application ORDER BY id').all() as { status: string }[];
      expect(statuses.map((r) => r.status)).toEqual(['Applied', 'Applied']);
    } finally {
      core.close();
    }
  });

  it('is not a plain SQLite file and contains no fixture PII, token or key in any database file', () => {
    const files = dbFiles();
    expect(files.map((f) => relative(s.core.paths.dataDir, f))).toContain('rozgar.db');
    for (const f of files) {
      const bytes = readFileSync(f);
      if (bytes.length === 0) continue;
      expect(bytes.subarray(0, 16).toString('latin1'), f).not.toBe('SQLite format 3\0');
      expect(findNeedles(bytes, needles), f).toEqual([]);
    }
  });

  it('cannot be opened without the key, or with another key', () => {
    const file = s.core.paths.dbFile;
    const noKey = new Database(file, { readonly: true, fileMustExist: true });
    try {
      expect(() => noKey.prepare('SELECT count(*) FROM sqlite_master').get()).toThrow(/not a database|encrypted/i);
    } finally {
      noKey.close();
    }
    const wrongKey = new Database(file, { readonly: true, fileMustExist: true });
    try {
      wrongKey.pragma(`key = "x'${'ab'.repeat(32)}'"`);
      expect(() => wrongKey.prepare('SELECT count(*) FROM sqlite_master').get()).toThrow(/not a database|encrypted/i);
    } finally {
      wrongKey.close();
    }
  });

  it('a different OS keychain cannot unwrap the database key (copied profile, another user)', async () => {
    await expect(initCore({ userData: s.userData, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER, version: '0.0.0-m4-3' })).rejects.toThrow();
  });

  it('the wrapped keys, the secrets file and the Gmail token file hold no plaintext secret or PII', () => {
    for (const f of [s.core.paths.dbKeyFile, s.core.paths.fieldKeyFile, s.core.paths.secretsFile, join(s.userData, GMAIL_TOKEN_FILE)]) {
      expect(findNeedles(readFileSync(f), needles), f).toEqual([]);
    }
  });

  it('no file in the profile outside the generated documents holds fixture PII, a token or a key', () => {
    const artifacts = join(s.userData, 'artifacts');
    const files = walk(s.userData).filter((f) => !f.startsWith(artifacts));
    expect(files.length).toBeGreaterThan(5);
    const leaks = files.flatMap((f) => findNeedles(readFileSync(f), needles).map((n) => `${relative(s.userData, f)}: ${n}`));
    expect(leaks).toEqual([]);
  });

  it('every file is owner-only (0600) and every directory 0700, generated documents included', () => {
    if (process.platform === 'win32') return;
    const bad: string[] = [];
    const check = (d: string): void => {
      if ((statSync(d).mode & 0o777) !== 0o700) bad.push(`${relative(s.dir, d)}/ ${(statSync(d).mode & 0o777).toString(8)}`);
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) check(p);
        else if ((statSync(p).mode & 0o777) !== 0o600) bad.push(`${relative(s.dir, p)} ${(statSync(p).mode & 0o777).toString(8)}`);
      }
    };
    check(s.userData);
    expect(bad).toEqual([]);
    // The documents exist (resume PDFs, letters): they hold the user's name by design (§4.1). This
    // is also the positive control for the byte search used above.
    const docs = walk(join(s.userData, 'artifacts'));
    expect(docs.length).toBeGreaterThan(0);
    expect(docs.some((f) => findNeedles(readFileSync(f), [FIXTURE.fullName]).length === 1)).toBe(true);
  });
});

describe('(b) the logs after the flow', () => {
  const logFiles = () => walk(s.core.paths.logsDir);

  it('were written by the flow (startup, Gmail, applications, tracker)', () => {
    const text = logFiles()
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    expect(text).toMatch(/starting/);
    expect(text).toMatch(/gmail draft created/);
    expect(text).toMatch(/fixture: provider error/);
    expect(text.split('\n').filter(Boolean).length).toBeGreaterThan(8);
  });

  it('contain no fixture PII, Gmail token, API key or wrapped-key material', () => {
    const keyMaterial = [s.core.paths.dbKeyFile, s.core.paths.fieldKeyFile].map((f) => readFileSync(f).toString('base64').slice(8, 40));
    const leaks = logFiles().flatMap((f) => findNeedles(readFileSync(f), [...needles, ...keyMaterial, FIXTURE.firstName + ' ' + FIXTURE.lastName]).map((n) => `${relative(s.userData, f)}: ${n}`));
    expect(leaks).toEqual([]);
  });

  it('the masked events kept their shape (the redactor replaced the values, the lines stayed)', () => {
    const text = logFiles()
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    const line = text.split('\n').find((l) => l.includes('fixture: contact'));
    expect(line).toBeDefined();
    expect(line).not.toContain(FIXTURE.email);
  });

  it('log files are owner-only', () => {
    if (process.platform === 'win32') return;
    for (const f of logFiles()) expect((statSync(f).mode & 0o777).toString(8), f).toBe('600');
  });
});

describe('(c) Tracker.xlsx (plaintext by design, SECURITY §4.3)', () => {
  const file = () => join(s.trackerDir, TRACKER_FILE_NAME);

  async function sheet(): Promise<{ parts: Record<string, string>; rows: string[][] }> {
    const zip = await JSZip.loadAsync(readFileSync(file()));
    const parts: Record<string, string> = {};
    for (const name of Object.keys(zip.files)) if (!zip.files[name]!.dir) parts[name] = await zip.files[name]!.async('string');
    const shared = [...(parts['xl/sharedStrings.xml'] ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
      [...m[1]!.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(''),
    );
    const sheetName = Object.keys(parts).find((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))!;
    const rows = [...parts[sheetName]!.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((r) =>
      [...r[1]!.matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => {
        const ref = c[1]!;
        const attrs = c[2] ?? '';
        const inner = c[3] ?? '';
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? /<t[^>]*>([\s\S]*?)<\/t>/.exec(inner)?.[1] ?? '';
        return `${ref}=${/t="s"/.test(attrs) ? shared[Number(v)] : v}`;
      }),
    );
    return { parts, rows };
  }

  it('has exactly the seven allowed columns, in order, and nothing beyond column G', async () => {
    const { rows } = await sheet();
    const header = rows[0]!.map((c) => c.replace(/^[A-Z]+=/, ''));
    expect(header).toEqual(TRACKER_COLUMNS.map((c) => c.header));
    expect(header).toEqual(['Date', 'Company', 'Position', 'Job Link', 'Job Description', 'Status', 'Rozgar ID']);
    const cols = new Set(rows.flatMap((r) => r.map((c) => /^([A-Z]+)=/.exec(c)![1]!)));
    expect([...cols].every((c) => c.length === 1 && c <= 'G'), [...cols].join(',')).toBe(true);
  });

  it('holds the applied rows and only their allowed values', async () => {
    const { rows } = await sheet();
    const body = rows.slice(1).filter((r) => r.some((c) => /^G=RZ-/.test(c)));
    expect(body.map((r) => r.find((c) => c.startsWith('G='))).sort()).toEqual(s.applicationIds.map((id) => `G=RZ-${id}`).sort());
    for (const r of body) {
      expect(r.find((c) => c.startsWith('B='))).toBe('B=Northwind');
      expect(r.find((c) => c.startsWith('F='))).toBe('F=Applied');
    }
  });

  it('contains none of the fixture PII, tokens or keys in any part of the workbook', async () => {
    const { parts } = await sheet();
    const leaks = Object.entries(parts).flatMap(([name, xml]) => findNeedles(Buffer.from(xml, 'utf8'), needles).map((n) => `${name}: ${n}`));
    expect(leaks).toEqual([]);
    expect(findNeedles(readFileSync(file()), needles)).toEqual([]);
  });
});
