/**
 * Drizzle schema for the local SQLite (SQLCipher) database — SYSTEM_DESIGN §4.
 * Types only in M0: no driver, no migrations are run yet.
 *
 * Conventions: timestamps are ISO-8601 UTC text (matching the contracts); JSON columns are text with
 * `mode: 'json'`; booleans are integers with `mode: 'boolean'`.
 */
import { sql } from 'drizzle-orm';
import {
  blob,
  check,
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';
import {
  ANSWER_ORIGINS,
  APPLICATION_STATUSES,
  ARTIFACT_KINDS,
  ATS_TYPES,
  CHANNELS,
  COMPANY_DISCOVERY_ORIGINS,
  CONTENT_SECTIONS,
  JOB_LANGS,
  JOB_REVIEW_STATES,
  LEVELS,
  LLM_PROVIDER_IDS,
  LLM_TASKS,
  PROVINCES,
  REMOTE_TYPES,
  ROLE_FAMILIES,
  SOURCE_IDS,
  SOURCE_REF_KINDS,
  type AtsReport,
  type ContentFields,
  type DiscoveryError,
  type DiscoverySourceRun,
  type GroundingIssue,
  type TailoredResume,
} from '../../shared/contracts';

/** SQLite expression producing the current time as ISO-8601 UTC with milliseconds. */
const nowIso = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export const company = sqliteTable(
  'company',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    /**
     * `companyNameKey(name)`: one slug-less (aggregator) row per employer. Board companies dedupe on
     * `(ats_type, board_slug)`, so one employer may have several boards (B0-RA05).
     */
    nameKey: text('name_key').notNull(),
    atsType: text('ats_type', { enum: ATS_TYPES }).notNull(),
    /** Always lower case (`BoardSlugSchema` normalizes; the CHECK below enforces it). */
    boardSlug: text('board_slug'),
    discoveredVia: text('discovered_via', { enum: COMPANY_DISCOVERY_ORIGINS }).notNull(),
    lastPolledAt: text('last_polled_at'),
    /** Soft delete: companies with history are archived, never hard-deleted (jobs restrict). */
    archivedAt: text('archived_at'),
    createdAt: text('created_at').notNull().default(nowIso),
  },
  (t) => [
    // The registry never double-polls a board.
    uniqueIndex('company_ats_board_uq').on(t.atsType, t.boardSlug),
    // NULL slugs are distinct in a UNIQUE index, so slug-less employers dedupe on the name key. Partial
    // (B0-RA05): an employer with a second board, or a board plus a slug-less row, is not a conflict.
    uniqueIndex('company_name_key_uq')
      .on(t.nameKey)
      .where(sql`${t.boardSlug} IS NULL`),
    check('company_board_slug_lower', sql`${t.boardSlug} IS NULL OR ${t.boardSlug} = lower(${t.boardSlug})`),
    check('company_name_key_nonempty', sql`length(${t.nameKey}) > 0`),
  ],
);

export const job = sqliteTable(
  'job',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    companyId: integer('company_id')
      .notNull()
      // Restrict, like application -> job: a company with postings is archived, not deleted.
      .references(() => company.id, { onDelete: 'restrict' }),
    source: text('source', { enum: SOURCE_IDS }).notNull(),
    externalId: text('external_id').notNull(),
    url: text('url').notNull(),
    /** Null for email-only postings; at least one of apply_url / apply_email is set. */
    applyUrl: text('apply_url'),
    applyEmail: text('apply_email'),
    atsType: text('ats_type', { enum: ATS_TYPES }).notNull(),
    boardSlug: text('board_slug'),
    title: text('title').notNull(),
    location: text('location').notNull().default(''),
    city: text('city'),
    province: text('province', { enum: PROVINCES }),
    remote: text('remote', { enum: REMOTE_TYPES }).notNull().default('unknown'),
    level: text('level', { enum: LEVELS }).notNull().default('unknown'),
    roleFamily: text('role_family', { enum: ROLE_FAMILIES }).notNull(),
    lang: text('lang', { enum: JOB_LANGS }).notNull().default('unknown'),
    description: text('description').notNull().default(''),
    dedupeHash: text('dedupe_hash').notNull(),
    postedAt: text('posted_at'),
    discoveredAt: text('discovered_at').notNull().default(nowIso),
    reviewState: text('review_state', { enum: JOB_REVIEW_STATES }).notNull().default('new'),
  },
  (t) => [
    check('job_apply_target', sql`${t.applyUrl} IS NOT NULL OR ${t.applyEmail} IS NOT NULL`),
    uniqueIndex('job_source_external_uq').on(t.source, t.externalId),
    // Cross-source dedupe.
    index('job_dedupe_hash_idx').on(t.dedupeHash),
    index('job_url_idx').on(t.url),
    // Cooldown rule joins application -> job -> company.
    index('job_company_idx').on(t.companyId),
    index('job_review_state_idx').on(t.reviewState),
  ],
);

export const match = sqliteTable(
  'match',
  {
    jobId: integer('job_id')
      .primaryKey()
      .references(() => job.id, { onDelete: 'cascade' }),
    score: integer('score').notNull(),
    matchedSkills: text('matched_skills', { mode: 'json' }).$type<string[]>().notNull(),
    missingSkills: text('missing_skills', { mode: 'json' }).$type<string[]>().notNull(),
    model: text('model').notNull(),
    scoredAt: text('scored_at').notNull().default(nowIso),
  },
  (t) => [
    check('match_score_range', sql`${t.score} BETWEEN 0 AND 100`),
    index('match_score_idx').on(t.score),
  ],
);

export const application = sqliteTable(
  'application',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    jobId: integer('job_id')
      .notNull()
      .references(() => job.id, { onDelete: 'restrict' }),
    channel: text('channel', { enum: CHANNELS }).notNull(),
    status: text('status', { enum: APPLICATION_STATUSES }).notNull().default('queued'),
    preparedAt: text('prepared_at'),
    appliedAt: text('applied_at'),
    /** "Rozgar ID" column in Tracker.xlsx. */
    trackerRowId: text('tracker_row_id'),
    // The stored draft (B0-RA01), so `applications.get` re-opens it without re-tailoring. Null until
    // `prepare` has run; `saveDraft` overwrites them with the user's verified edits.
    tailoredResume: text('tailored_resume', { mode: 'json' }).$type<TailoredResume>(),
    groundingIssues: text('grounding_issues', { mode: 'json' })
      .$type<GroundingIssue[]>()
      .notNull()
      .default(sql`'[]'`),
    missingSkills: text('missing_skills', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
    coverLetter: text('cover_letter'),
    createdAt: text('created_at').notNull().default(nowIso),
    updatedAt: text('updated_at').notNull().default(nowIso),
  },
  (t) => [
    // One application per job.
    uniqueIndex('application_job_uq').on(t.jobId),
    uniqueIndex('application_tracker_row_uq').on(t.trackerRowId),
    // Cooldown rule: (company_id, applied_at) via join on job.company_id.
    index('application_applied_at_idx').on(t.appliedAt),
    index('application_status_idx').on(t.status),
  ],
);

export const artifact = sqliteTable(
  'artifact',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    applicationId: integer('application_id')
      .notNull()
      .references(() => application.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ARTIFACT_KINDS }).notNull(),
    path: text('path').notNull(),
    sha256: text('sha256').notNull(),
    atsReport: text('ats_report', { mode: 'json' }).$type<AtsReport>(),
    createdAt: text('created_at').notNull().default(nowIso),
  },
  (t) => [index('artifact_application_idx').on(t.applicationId)],
);

export const answer = sqliteTable(
  'answer',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    applicationId: integer('application_id')
      .notNull()
      .references(() => application.id, { onDelete: 'cascade' }),
    question: text('question').notNull(),
    answer: text('answer').notNull(),
    origin: text('origin', { enum: ANSWER_ORIGINS }).notNull(),
  },
  (t) => [index('answer_application_idx').on(t.applicationId)],
);

export const contentItem = sqliteTable(
  'content_item',
  {
    /** Stable id (survives re-import), e.g. `exp-acme-2024.b3`. */
    id: text('id').primaryKey(),
    parentId: text('parent_id').references((): AnySQLiteColumn => contentItem.id, {
      onDelete: 'cascade',
    }),
    section: text('section', { enum: CONTENT_SECTIONS }).notNull(),
    text: text('text').notNull(),
    fields: text('fields', { mode: 'json' }).$type<ContentFields>().notNull().default(sql`'{}'`),
    /** Required: the grounding verifier depends on it (SourceRef.kind / SourceRef.ref). */
    sourceKind: text('source_kind', { enum: SOURCE_REF_KINDS }).notNull(),
    sourceRef: text('source_ref').notNull(),
    locked: integer('locked', { mode: 'boolean' }).notNull().default(false),
    order: integer('order').notNull().default(0),
    updatedAt: text('updated_at').notNull().default(nowIso),
  },
  (t) => [
    index('content_item_parent_idx').on(t.parentId),
    index('content_item_section_idx').on(t.section),
  ],
);

export const profile = sqliteTable(
  'profile',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** Profile field key, e.g. `salary`, `selfId`. */
    field: text('field').notNull(),
    /** Field-level encrypted JSON (second layer on top of the encrypted DB). */
    valueEncrypted: blob('value_encrypted', { mode: 'buffer' }).notNull(),
    updatedAt: text('updated_at').notNull().default(nowIso),
  },
  (t) => [uniqueIndex('profile_field_uq').on(t.field)],
);

// ---------------------------------------------------------------------------------------------
// Supporting tables (not drawn in §4 but required by §2: settings, scheduler lock, run history)
// ---------------------------------------------------------------------------------------------

/** Key/value app settings (JSON). Secrets never go here; they live in the OS keychain. */
export const appSetting = sqliteTable('app_setting', {
  key: text('key').primaryKey(),
  value: text('value', { mode: 'json' }).$type<unknown>().notNull(),
  updatedAt: text('updated_at').notNull().default(nowIso),
});

/** Discovery run history; a row with state `running` and an unexpired lease is the run lock. */
export const discoveryRun = sqliteTable(
  'discovery_run',
  {
    id: text('id').primaryKey(),
    state: text('state', { enum: ['running', 'succeeded', 'failed'] }).notNull(),
    trigger: text('trigger', { enum: ['schedule', 'manual', 'catch_up'] }).notNull(),
    startedAt: text('started_at').notNull().default(nowIso),
    finishedAt: text('finished_at'),
    leaseExpiresAt: text('lease_expires_at').notNull(),
    jobsFound: integer('jobs_found').notNull().default(0),
    jobsNew: integer('jobs_new').notNull().default(0),
    /** Per-source counters for the run history screen (SYSTEM_DESIGN §6). */
    perSource: text('per_source', { mode: 'json' })
      .$type<DiscoverySourceRun[]>()
      .notNull()
      .default(sql`'[]'`),
    errors: text('errors', { mode: 'json' }).$type<DiscoveryError[]>(),
  },
  (t) => [
    // At most one running run at a time.
    uniqueIndex('discovery_run_single_running_uq')
      .on(t.state)
      .where(sql`${t.state} = 'running'`),
    index('discovery_run_started_idx').on(t.startedAt),
  ],
);

/** One LLM call (SYSTEM_DESIGN §6 "AI usage"). Token counts and cost only, never prompt content. */
export const llmUsage = sqliteTable(
  'llm_usage',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: text('at').notNull().default(nowIso),
    task: text('task', { enum: LLM_TASKS }).notNull(),
    provider: text('provider', { enum: LLM_PROVIDER_IDS }).notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
    cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
    estimatedCostUsd: real('estimated_cost_usd').notNull().default(0),
  },
  (t) => [index('llm_usage_at_idx').on(t.at)],
);

export const schema = {
  company,
  job,
  match,
  application,
  artifact,
  answer,
  contentItem,
  profile,
  appSetting,
  discoveryRun,
  llmUsage,
};
