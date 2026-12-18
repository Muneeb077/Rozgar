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
  APP_NOTICE_KINDS,
  APPLICATION_STATUSES,
  ARTIFACT_KINDS,
  ATS_TYPES,
  CHANNELS,
  COMPANY_DISCOVERY_ORIGINS,
  DISCOVERY_SOURCE_IDS,
  CONTENT_SECTIONS,
  JOB_LANGS,
  JOB_REVIEW_STATES,
  LEVELS,
  LLM_PROVIDER_IDS,
  LLM_TASKS,
  PROVINCES,
  REMOTE_TYPES,
  ROLE_FAMILIES,
  SCREENING_QUESTION_KINDS,
  SOURCE_IDS,
  SOURCE_REF_KINDS,
  POLLED_ATS_TYPES,
  WATCH_MODES,
  WATCH_STATUS_REASONS,
  WATCH_STATUSES,
  type AtsReport,
  type ContentFields,
  type DiscoveryError,
  type DiscoverySourceRun,
  type DraftSentence,
  type GroundingIssue,
  type GroundingIssueArea,
  type TailoredResume,
} from '../../shared/contracts';

/** SQLite expression producing the current time as ISO-8601 UTC with milliseconds. */
const nowIso = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

/** `'a', 'b', ...` for a CHECK over a contract enum (constant identifiers only, never user input). */
function inList(values: readonly string[]) {
  return sql.raw(values.map((v) => `'${v.replace(/'/g, "''")}'`).join(', '));
}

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
    // M5 company watchlist (0010). Defaults keep every older row valid: board / enabled / ok.
    // 0010 adds these with `ALTER TABLE ... ADD` and column CHECKs (same names as below), hand-edited
    // from drizzle-kit's table rebuild: that rebuild copied columns the old table lacks, and `company`
    // is a FK parent of `job` while migrations run in one transaction (PRAGMA foreign_keys is a no-op
    // there), so a DROP of a company with jobs would fail. 0011 (B5-B02, 'unconfirmed_board') swaps
    // `watch_status_reason` through a temporary column for the same reason, so it is now the last column.
    /** Original-case API identifier (Workday site, SmartRecruiters company); see the board identity table in `company.ts`. */
    boardRef: text('board_ref'),
    careersUrl: text('careers_url'),
    website: text('website'),
    province: text('province', { enum: PROVINCES }),
    city: text('city'),
    /** The spreadsheet's raw "Link Type" (a hint, never trusted). */
    linkTypeHint: text('link_type_hint'),
    watchMode: text('watch_mode', { enum: WATCH_MODES }).notNull().default('board'),
    /** The user's on/off switch (separate from `archived_at`). */
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    watchStatus: text('watch_status', { enum: WATCH_STATUSES }).notNull().default('ok'),
    watchStatusReason: text('watch_status_reason', { enum: WATCH_STATUS_REASONS }),
    /** The `import_batch` that added the company (no FK: batches are never deleted). */
    importBatchId: integer('import_batch_id'),
    /**
     * The user removed the company from the watchlist (0012). Kept as a marker, not deleted: jobs
     * restrict, and discovery must not add the board back. Removed companies are never polled or
     * watched and their postings are hidden (except jobs already applied to). A re-import restores it.
     */
    removedAt: text('removed_at'),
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
    // M5: discovery's board query and the watcher's page query.
    index('company_enabled_mode_idx').on(t.enabled, t.watchMode),
    check('company_watch_mode', sql`${t.watchMode} IN (${inList(WATCH_MODES)})`),
    check('company_watch_status', sql`${t.watchStatus} IN (${inList(WATCH_STATUSES)})`),
    check('company_watch_status_reason', sql`${t.watchStatusReason} IS NULL OR ${t.watchStatusReason} IN (${inList(WATCH_STATUS_REASONS)})`),
    check('company_enabled_bool', sql`${t.enabled} IN (0, 1)`),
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
    /** M2-1: when discovery moved the job into the review queue (daily soft cap counts these). */
    queuedAt: text('queued_at'),
    /** M2-1: last run that saw the posting (fetched 200, or kept by a 304). */
    lastSeenAt: text('last_seen_at'),
    /**
     * M3-0b (B2-04): consecutive successful full polls of the posting's board that did not list it.
     * At 2 the job is `closed`; a poll that lists it again resets it.
     */
    missedPolls: integer('missed_polls').notNull().default(0),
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
    index('job_queued_at_idx').on(t.queuedAt),
    // A board's postings (304 "still live" refresh, per-board lookups).
    index('job_source_board_idx').on(t.source, t.boardSlug),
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
    /**
     * M2-5: first time automation acted on the application (browser form filled or Gmail draft
     * created). The daily soft cap and the company cooldown (SECURITY §4.6) count these.
     */
    filledAt: text('filled_at'),
    /** "Rozgar ID" column in Tracker.xlsx. */
    trackerRowId: text('tracker_row_id'),
    // The stored draft (B0-RA01), so `applications.get` re-opens it without re-tailoring. Null until
    // `prepare` has run; `saveDraft` overwrites them with the user's verified edits.
    tailoredResume: text('tailored_resume', { mode: 'json' }).$type<TailoredResume>(),
    // M3-0c: each issue carries its draft area; rows written before 0007 have none (read as `resume`).
    groundingIssues: text('grounding_issues', { mode: 'json' })
      .$type<Array<GroundingIssue & { area?: GroundingIssueArea }>>()
      .notNull()
      .default(sql`'[]'`),
    missingSkills: text('missing_skills', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
    coverLetter: text('cover_letter'),
    /** M3-0c: the kept AI body sentences of the letter with their citations; `[]` after a user edit. */
    letterSentences: text('letter_sentences', { mode: 'json' }).$type<DraftSentence[]>().notNull().default(sql`'[]'`),
    /** M3-0b approval gate: draft revision (+1 per prepare / saveDraft) and the approved one. */
    revision: integer('revision').notNull().default(0),
    approvedRevision: integer('approved_revision'),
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
    /**
     * B4-X01 (migration 0008): the answer text, field-encrypted like the Profile (SECURITY §4.1;
     * `field-crypto.ts`, AAD `answer.answer:<applicationId>`). Only `applications/repo.ts` reads and
     * writes it. A row stored before 0008 holds plain text until `encryptPlaintextAnswers` runs at startup.
     */
    answer: blob('answer', { mode: 'buffer' }).notNull(),
    origin: text('origin', { enum: ANSWER_ORIGINS }).notNull(),
    /**
     * M3-0c: the kept AI sentences of an `ai_draft` answer with their citations (JSON); null otherwise /
     * after a user edit. B4-X01: field-encrypted too (AAD `answer.sentences:<applicationId>`).
     */
    sentences: blob('sentences', { mode: 'buffer' }),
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
    /** "Always include" on every tailored resume (see ContentItem.pinned). */
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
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

// ---------------------------------------------------------------------------------------------
// M2-1 discovery bookkeeping (additive)
// ---------------------------------------------------------------------------------------------

/** HTTP cache validators per polled board, sent back as If-None-Match / If-Modified-Since. */
export const boardValidator = sqliteTable('board_validator', {
  companyId: integer('company_id')
    .primaryKey()
    .references(() => company.id, { onDelete: 'cascade' }),
  etag: text('etag'),
  lastModified: text('last_modified'),
  updatedAt: text('updated_at').notNull().default(nowIso),
});

/**
 * Per-source request accounting and back-off: requests used in the current UTC day (aggregator
 * quotas), the last quota the provider reported, and a pause after 429 / quota exhaustion.
 */
export const sourceQuota = sqliteTable(
  'source_quota',
  {
    source: text('source', { enum: DISCOVERY_SOURCE_IDS }).primaryKey(),
    /** UTC day (`YYYY-MM-DD`) that `requestsUsed` counts. */
    day: text('day').notNull(),
    requestsUsed: integer('requests_used').notNull().default(0),
    quotaRemaining: integer('quota_remaining'),
    /** The source is skipped until this time (Retry-After, or the next quota window). */
    pausedUntil: text('paused_until'),
    /** Last successful fetch (Job Bank CSV is fetched at most weekly). */
    lastFetchedAt: text('last_fetched_at'),
    updatedAt: text('updated_at').notNull().default(nowIso),
  },
  (t) => [check('source_quota_used_nonneg', sql`${t.requestsUsed} >= 0`)],
);

/** Job Bank employers probed for a Greenhouse/Lever/Ashby board; negative results are cached. */
export const boardProbe = sqliteTable(
  'board_probe',
  {
    /** `companyNameKey` of the employer. */
    nameKey: text('name_key').primaryKey(),
    probedAt: text('probed_at').notNull(),
    found: integer('found', { mode: 'boolean' }).notNull(),
    atsType: text('ats_type', { enum: ATS_TYPES }),
    boardSlug: text('board_slug'),
  },
  (t) => [index('board_probe_probed_at_idx').on(t.probedAt)],
);

/**
 * B2-B11: boards named in aggregator / Job Bank data that did not fit this run's growth budget. They
 * join the registry first-in first-out in later runs (bounded; see `src/main/discovery/registry.ts`).
 */
export const boardBacklog = sqliteTable(
  'board_backlog',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** Any API board type (M5 widened it from Greenhouse/Lever/Ashby). */
    atsType: text('ats_type', { enum: POLLED_ATS_TYPES }).notNull(),
    boardSlug: text('board_slug').notNull(),
    name: text('name').notNull(),
    discoveredVia: text('discovered_via', { enum: COMPANY_DISCOVERY_ORIGINS }).notNull(),
    queuedAt: text('queued_at').notNull(),
    /** M5: the board's `boardRef` (Workday site, SmartRecruiters company), carried into `company`. */
    boardRef: text('board_ref'),
  },
  (t) => [
    uniqueIndex('board_backlog_ats_board_uq').on(t.atsType, t.boardSlug),
    check('board_backlog_slug_lower', sql`${t.boardSlug} = lower(${t.boardSlug})`),
  ],
);

// ---------------------------------------------------------------------------------------------
// M2-2 tailoring (additive)
// ---------------------------------------------------------------------------------------------

/**
 * The master resume layout (`ResumeTemplateSchema` JSON) imported by `content.importTex`. One row
 * (`id = 1`); a re-import replaces it.
 */
export const resumeTemplate = sqliteTable(
  'resume_template',
  {
    id: integer('id').primaryKey(),
    /** `ResumeTemplate` (validated with `ResumeTemplateSchema` on read). */
    template: text('template', { mode: 'json' }).$type<unknown>().notNull(),
    /** File name of the imported `.tex` (never a full path). */
    sourceName: text('source_name').notNull(),
    importedAt: text('imported_at').notNull().default(nowIso),
  },
  (t) => [check('resume_template_singleton', sql`${t.id} = 1`)],
);

/**
 * Match-scoring cache: the skills the `score` task extracted from a posting. Keyed by job and a hash
 * of the posting text, so a re-score after a content-pool change needs no AI call.
 */
export const jobSkills = sqliteTable('job_skills', {
  jobId: integer('job_id')
    .primaryKey()
    .references(() => job.id, { onDelete: 'cascade' }),
  /** sha256 of the text sent to the model (title, company, description). */
  jobHash: text('job_hash').notNull(),
  required: text('required', { mode: 'json' }).$type<string[]>().notNull(),
  niceToHave: text('nice_to_have', { mode: 'json' }).$type<string[]>().notNull(),
  model: text('model').notNull(),
  extractedAt: text('extracted_at').notNull().default(nowIso),
});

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

// ---------------------------------------------------------------------------------------------
// M3-0b app notices (additive)
// ---------------------------------------------------------------------------------------------

/**
 * Messages shown to the user until dismissed (`app.notices`). `id` is a stable key for the condition
 * (e.g. `tracker_cloud_folder:<hash>`), so a condition raises its notice once; a resolved condition
 * removes it, and a dismissed one stays dismissed until the condition changes.
 */
export const appNotice = sqliteTable('app_notice', {
  id: text('id').primaryKey(),
  kind: text('kind', { enum: APP_NOTICE_KINDS }).notNull(),
  message: text('message').notNull(),
  at: text('at').notNull(),
  dismissedAt: text('dismissed_at'),
});

/**
 * M3-0a: the screening questions captured from a posting's application form before prepare (B2-11),
 * in form order. Replaced on every prepare; deleted with the application.
 */
export const applicationQuestion = sqliteTable(
  'application_question',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    applicationId: integer('application_id')
      .notNull()
      .references(() => application.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    label: text('label').notNull(),
    kind: text('kind', { enum: SCREENING_QUESTION_KINDS }).notNull(),
    required: integer('required', { mode: 'boolean' }).notNull(),
    options: text('options', { mode: 'json' }).$type<string[]>(),
  },
  (t) => [uniqueIndex('application_question_position_uq').on(t.applicationId, t.position)],
);

// ---------------------------------------------------------------------------------------------
// M5 company watchlist (additive, migration 0010)
// ---------------------------------------------------------------------------------------------

/** One confirmed spreadsheet import (`watchlist.importCommit`). File base name only, never a path. */
export const importBatch = sqliteTable('import_batch', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  fileName: text('file_name').notNull(),
  importedAt: text('imported_at').notNull().default(nowIso),
  /** `WatchlistImportResult` counts (and whatever else M5-1 records), as JSON. */
  countsJson: text('counts_json', { mode: 'json' }).$type<unknown>().notNull(),
});

/**
 * The careers-page watcher's state per `page` company (M5-3). Never raw HTML: only the normalized
 * lines (capped in code) and their hash.
 */
export const watchPage = sqliteTable('watch_page', {
  companyId: integer('company_id')
    .primaryKey()
    .references(() => company.id, { onDelete: 'cascade' }),
  /** The URL that was checked (the company's `careers_url`, upgraded to https). */
  url: text('url').notNull(),
  etag: text('etag'),
  lastModified: text('last_modified'),
  contentHash: text('content_hash'),
  linesJson: text('lines_json', { mode: 'json' }).$type<string[]>(),
  lastCheckedAt: text('last_checked_at'),
  /** HTTP status of the last check; null when it never got a response (network error, refused). */
  lastStatus: integer('last_status'),
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  /** An API board the page redirects to or embeds (`watchlist.acceptSuggestion`). */
  suggestedAts: text('suggested_ats', { enum: POLLED_ATS_TYPES }),
  suggestedSlug: text('suggested_slug'),
  suggestedRef: text('suggested_ref'),
});

/** "New tech mentions on a careers page" (M5-3). Lines are plain text, at most 10 x 200 chars. */
export const watchAlert = sqliteTable(
  'watch_alert',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    companyId: integer('company_id')
      .notNull()
      .references(() => company.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    detectedAt: text('detected_at').notNull(),
    linesJson: text('lines_json', { mode: 'json' }).$type<string[]>().notNull(),
    dismissedAt: text('dismissed_at'),
  },
  (t) => [
    index('watch_alert_dismissed_detected_idx').on(t.dismissedAt, t.detectedAt),
    index('watch_alert_company_idx').on(t.companyId),
  ],
);

/** robots.txt per host, cached by the watcher (M5-3; 7 days). */
export const robotsCache = sqliteTable('robots_cache', {
  host: text('host').primaryKey(),
  fetchedAt: text('fetched_at').notNull(),
  /** Parsed rules (shape owned by the M5-3 robots parser). */
  rulesJson: text('rules_json', { mode: 'json' }).$type<unknown>().notNull(),
});

export const schema = {
  importBatch,
  watchPage,
  watchAlert,
  robotsCache,
  company,
  job,
  match,
  application,
  artifact,
  answer,
  applicationQuestion,
  contentItem,
  profile,
  appSetting,
  discoveryRun,
  llmUsage,
  boardValidator,
  sourceQuota,
  boardProbe,
  resumeTemplate,
  jobSkills,
  appNotice,
};
