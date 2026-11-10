import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import * as db from '../../src/main/db/schema';

function config(table: SQLiteTable) {
  return getTableConfig(table);
}

function uniqueIndexColumns(table: SQLiteTable): string[][] {
  return config(table)
    .indexes.filter((i) => i.config.unique)
    .map((i) => i.config.columns.map((c) => ('name' in c ? c.name : '?')));
}

function indexColumns(table: SQLiteTable): string[][] {
  return config(table).indexes.map((i) => i.config.columns.map((c) => ('name' in c ? c.name : '?')));
}

describe('DB schema (SYSTEM_DESIGN §4)', () => {
  it('defines every §4 table', () => {
    const names = Object.values(db.schema).map((t) => config(t).name);
    for (const t of [
      'company',
      'job',
      'match',
      'application',
      'artifact',
      'answer',
      'content_item',
      'profile',
    ]) {
      expect(names).toContain(t);
    }
  });

  it('has the §4 columns', () => {
    const cols = (t: SQLiteTable) => config(t).columns.map((c) => c.name);
    expect(cols(db.company)).toEqual(
      // §4 `last_polled` is stored as `last_polled_at` (ISO text, like every timestamp).
      expect.arrayContaining(['id', 'name', 'ats_type', 'board_slug', 'discovered_via', 'last_polled_at']),
    );
    expect(cols(db.job)).toEqual(
      expect.arrayContaining([
        'id',
        'company_id',
        'source',
        'external_id',
        'url',
        'title',
        'location',
        'level',
        'role_family',
        'lang',
        'description',
        'dedupe_hash',
        'posted_at',
        'apply_url',
        'ats_type',
        'remote',
      ]),
    );
    expect(cols(db.match)).toEqual(
      expect.arrayContaining(['job_id', 'score', 'matched_skills', 'missing_skills', 'model']),
    );
    expect(cols(db.application)).toEqual(
      expect.arrayContaining([
        'id',
        'job_id',
        'channel',
        'status',
        'prepared_at',
        'applied_at',
        'tracker_row_id',
        'tailored_resume',
        'grounding_issues',
        'missing_skills',
        'cover_letter',
      ]),
    );
    expect(cols(db.artifact)).toEqual(
      expect.arrayContaining(['id', 'application_id', 'kind', 'path', 'sha256', 'ats_report']),
    );
    expect(cols(db.answer)).toEqual(
      expect.arrayContaining(['id', 'application_id', 'question', 'answer', 'origin']),
    );
    expect(cols(db.contentItem)).toEqual(
      expect.arrayContaining(['id', 'parent_id', 'section', 'text', 'source_kind', 'source_ref', 'locked']),
    );
    expect(cols(db.profile)).toEqual(expect.arrayContaining(['id', 'field', 'value_encrypted']));
  });

  it('enforces the §4 unique constraints', () => {
    expect(uniqueIndexColumns(db.job)).toContainEqual(['source', 'external_id']);
    expect(uniqueIndexColumns(db.application)).toContainEqual(['job_id']);
    expect(uniqueIndexColumns(db.company)).toContainEqual(['ats_type', 'board_slug']);
  });

  it('has the §4 indexes', () => {
    expect(indexColumns(db.job)).toContainEqual(['dedupe_hash']);
    // Cooldown rule: (company_id, applied_at) via join.
    expect(indexColumns(db.job)).toContainEqual(['company_id']);
    expect(indexColumns(db.application)).toContainEqual(['applied_at']);
  });

  it('requires a source on every content item', () => {
    const cols = config(db.contentItem).columns;
    for (const name of ['source_kind', 'source_ref']) {
      expect(cols.find((c) => c.name === name)?.notNull, name).toBe(true);
    }
  });

  it('wires the foreign keys', () => {
    const fkTargets = (t: SQLiteTable) =>
      config(t).foreignKeys.map((fk) => getTableConfig(fk.reference().foreignTable).name);
    expect(fkTargets(db.job)).toContain('company');
    expect(fkTargets(db.match)).toContain('job');
    expect(fkTargets(db.application)).toContain('job');
    expect(fkTargets(db.artifact)).toContain('application');
    expect(fkTargets(db.answer)).toContain('application');
    expect(fkTargets(db.contentItem)).toContain('content_item');
  });
});
