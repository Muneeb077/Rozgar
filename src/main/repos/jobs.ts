/**
 * Job repository (SYSTEM_DESIGN §4 JOB + MATCH). Rows join `company` for `companyName`, so callers get
 * contract `JobRecord`s. Batch writes run in one transaction.
 *
 * Upsert rules:
 * - `(source, external_id)` identifies a posting: a re-fetch updates its content and `last_seen_at`,
 *   never its review state, discovery time or company.
 * - A new posting whose dedupe hash or URL is already stored under another source/id is a cross-run
 *   duplicate and is not inserted (the stored row wins; it may already be queued or applied to).
 */
import { and, desc, eq, gte, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import {
  DEFAULT_JOB_LANGUAGES,
  JobFilterSchema,
  jobAgeCutoff,
  type Job,
  type JobFilter,
  type JobListResult,
  type JobMatch,
  type JobRecord,
  type JobReviewState,
  type ReviewItem,
  type SourceId,
} from '../../shared/contracts';
import type { RozgarOrm } from '../db/client';
import { company, job, match } from '../db/schema';
import { dedupeHash } from '../pipeline/dedupe';
import { fold } from '../pipeline/text';

export interface JobUpsertInput {
  job: Job;
  companyId: number;
}

export interface JobUpsertResult {
  /** Newly inserted rows, in input order. */
  inserted: Array<{ id: number; source: SourceId }>;
  /** Existing `(source, external_id)` rows refreshed. */
  updated: number;
  /** New postings dropped because an equal posting (hash or URL) is already stored. */
  duplicatesOfStored: number;
}

export interface QueueCandidate {
  record: JobRecord;
  match: JobMatch | null;
}

export interface JobRepo {
  upsertMany(items: readonly JobUpsertInput[], now: string): JobUpsertResult;
  /** A board answered 304: its stored postings are still live. */
  touchBoard(source: SourceId, boardSlug: string, now: string): number;
  /**
   * B2-04 (M3-0b): one successful poll of a board. `listed` = the external ids of its full listing,
   * or null for a 304 (the listing did not change since the last poll). Stored postings of the board
   * that are listed get their miss count reset (a `closed` one returns to `new`); `new`/`queued`
   * postings that are not listed count one more miss and become `closed` at `closeAfter` misses.
   */
  recordBoardListing(source: SourceId, boardSlug: string, listed: ReadonlySet<string> | null, closeAfter: number): { closed: number[]; reopened: number[] };
  /** M5-2: the stored external ids of these boards, by board slug (detail requests skip them). */
  externalIdsByBoard(source: SourceId, boardSlugs: readonly string[]): Map<string, Set<string>>;
  get(id: number): JobRecord | null;
  getMany(ids: readonly number[]): JobRecord[];
  /** `jobs.list` (contract `JobFilterSchema` semantics, like `applyFilter`), best match first. */
  list(filter?: JobFilter): JobListResult;
  /** `jobs.skip`: false when the job does not exist. Applied jobs stay applied. */
  skip(id: number): boolean;
  /** `jobs.remove`: a skipped job becomes `removed`; other states are left alone. False when the job does not exist. */
  remove(id: number): boolean;
  /** `jobs.removeSkipped`: every skipped job becomes `removed`; returns how many. */
  removeSkipped(): number;
  /** `new` jobs discovered since `since`, most recent first, with their match if scored. */
  queueCandidates(since: string, limit: number): QueueCandidate[];
  upsertMatches(matches: readonly JobMatch[], now: string): void;
  /** Moves `new` jobs into the review queue; returns how many moved. */
  enqueue(ids: readonly number[], now: string): number;
  /** Jobs moved into the queue at or after `since` (the daily soft cap). */
  queuedSince(since: string): number;
  count(): number;
}

type Row = { job: typeof job.$inferSelect; companyName: string };

export function toJobRecord({ job: j, companyName }: Row): JobRecord {
  return {
    id: j.id,
    companyId: j.companyId,
    source: j.source,
    externalId: j.externalId,
    url: j.url,
    applyUrl: j.applyUrl,
    applyEmail: j.applyEmail,
    atsType: j.atsType,
    companyName,
    boardSlug: j.boardSlug,
    title: j.title,
    location: j.location,
    city: j.city,
    province: j.province,
    remote: j.remote,
    level: j.level,
    roleFamily: j.roleFamily,
    lang: j.lang,
    description: j.description,
    dedupeHash: j.dedupeHash,
    postedAt: j.postedAt,
    reviewState: j.reviewState,
    discoveredAt: j.discoveredAt,
  };
}

function toMatch(m: typeof match.$inferSelect | null): JobMatch | null {
  if (!m) return null;
  return { jobId: m.jobId, score: m.score, matchedSkills: m.matchedSkills, missingSkills: m.missingSkills, model: m.model };
}

const CHUNK = 500;

export function createJobRepo(orm: RozgarOrm, options: { now?: () => Date } = {}): JobRepo {
  const now = options.now ?? (() => new Date());
  const bySourceId = orm
    .select({ id: job.id })
    .from(job)
    .where(and(eq(job.source, sql.placeholder('source')), eq(job.externalId, sql.placeholder('externalId'))))
    .prepare();
  const byHashOrUrl = orm
    .select({ id: job.id })
    .from(job)
    .where(or(eq(job.dedupeHash, sql.placeholder('hash')), eq(job.url, sql.placeholder('url'))))
    .limit(1)
    .prepare();

  const fullSelect = () =>
    orm.select({ job, companyName: company.name, match }).from(job).innerJoin(company, eq(company.id, job.companyId)).leftJoin(match, eq(match.jobId, job.id));

  function getMany(ids: readonly number[]): JobRecord[] {
    const out = new Map<number, JobRecord>();
    for (let i = 0; i < ids.length; i += CHUNK) {
      const rows = orm
        .select({ job, companyName: company.name })
        .from(job)
        .innerJoin(company, eq(company.id, job.companyId))
        .where(inArray(job.id, ids.slice(i, i + CHUNK)))
        .all();
      for (const r of rows) out.set(r.job.id, toJobRecord(r));
    }
    return ids.flatMap((id) => {
      const r = out.get(id);
      return r ? [r] : [];
    });
  }

  return {
    upsertMany(items, now) {
      const result: JobUpsertResult = { inserted: [], updated: 0, duplicatesOfStored: 0 };
      orm.transaction((tx) => {
        for (const { job: j, companyId } of items) {
          const hash = dedupeHash(j);
          const content = {
            url: j.url,
            applyUrl: j.applyUrl ?? null,
            applyEmail: j.applyEmail ?? null,
            atsType: j.atsType,
            boardSlug: j.boardSlug,
            title: j.title,
            location: j.location,
            city: j.city,
            province: j.province,
            remote: j.remote,
            level: j.level,
            roleFamily: j.roleFamily,
            lang: j.lang,
            description: j.description,
            dedupeHash: hash,
            postedAt: j.postedAt,
            lastSeenAt: now,
          };
          const existing = bySourceId.get({ source: j.source, externalId: j.externalId });
          if (existing) {
            tx.update(job).set(content).where(eq(job.id, existing.id)).run();
            result.updated++;
            continue;
          }
          const dup = byHashOrUrl.get({ hash, url: j.url });
          if (dup) {
            tx.update(job).set({ lastSeenAt: now }).where(eq(job.id, dup.id)).run();
            result.duplicatesOfStored++;
            continue;
          }
          const row = tx
            .insert(job)
            .values({ ...content, companyId, source: j.source, externalId: j.externalId, discoveredAt: now })
            .returning({ id: job.id })
            .get();
          result.inserted.push({ id: row.id, source: j.source });
        }
      });
      return result;
    },

    touchBoard(source, boardSlug, now) {
      return orm
        .update(job)
        .set({ lastSeenAt: now })
        .where(and(eq(job.source, source), eq(job.boardSlug, boardSlug)))
        .run().changes;
    },

    recordBoardListing(source, boardSlug, listed, closeAfter) {
      const out = { closed: [] as number[], reopened: [] as number[] };
      orm.transaction((tx) => {
        const rows = tx
          .select({ id: job.id, externalId: job.externalId, state: job.reviewState, missed: job.missedPolls })
          .from(job)
          .where(and(eq(job.source, source), eq(job.boardSlug, boardSlug)))
          .all();
        for (const r of rows) {
          // A 304 repeats the last listing: postings missing from it (missed > 0) are still missing.
          const isListed = listed === null ? r.missed === 0 : listed.has(r.externalId);
          if (isListed) {
            if (r.state === 'closed') {
              tx.update(job).set({ missedPolls: 0, reviewState: 'new' }).where(eq(job.id, r.id)).run();
              out.reopened.push(r.id);
            } else if (r.missed !== 0) {
              tx.update(job).set({ missedPolls: 0 }).where(eq(job.id, r.id)).run();
            }
            continue;
          }
          if (r.state !== 'new' && r.state !== 'queued') continue;
          const missed = r.missed + 1;
          const close = missed >= closeAfter;
          tx.update(job)
            .set({ missedPolls: missed, ...(close ? { reviewState: 'closed' as const } : {}) })
            .where(eq(job.id, r.id))
            .run();
          if (close) out.closed.push(r.id);
        }
      });
      return out;
    },

    externalIdsByBoard(source, boardSlugs) {
      const out = new Map<string, Set<string>>();
      for (let i = 0; i < boardSlugs.length; i += CHUNK) {
        const rows = orm
          .select({ slug: job.boardSlug, externalId: job.externalId })
          .from(job)
          .where(and(eq(job.source, source), inArray(job.boardSlug, boardSlugs.slice(i, i + CHUNK))))
          .all();
        for (const r of rows) {
          if (r.slug === null) continue;
          const set = out.get(r.slug) ?? new Set<string>();
          set.add(r.externalId);
          out.set(r.slug, set);
        }
      }
      return out;
    },

    get(id) {
      return getMany([id])[0] ?? null;
    },
    getMany,

    list(rawFilter) {
      const filter = JobFilterSchema.parse(rawFilter ?? {});
      const languages = filter.languages ?? [...DEFAULT_JOB_LANGUAGES];
      const where: SQL[] = [];
      const anyOf = <V extends string>(column: Parameters<typeof inArray>[0], values: readonly V[] | undefined) => {
        if (values && values.length > 0) where.push(inArray(column, [...values]));
      };
      anyOf(job.reviewState, filter.reviewStates);
      // Removed jobs are only listed when asked for by state.
      if (!filter.reviewStates || filter.reviewStates.length === 0) where.push(ne(job.reviewState, 'removed'));
      anyOf(job.roleFamily, filter.roleFamilies);
      anyOf(job.level, filter.levels);
      anyOf(job.remote, filter.remote);
      anyOf(job.source, filter.sources);
      if (languages.length > 0) where.push(inArray(job.lang, [...languages]));
      // A country-wide remote posting passes every province/city filter (same rule as `applyFilter`).
      const countryWide = and(eq(job.remote, 'remote_ca'), isNull(job.province));
      if (filter.provinces && filter.provinces.length > 0) {
        where.push(or(inArray(job.province, [...filter.provinces]), countryWide)!);
      }
      if (filter.minScore !== undefined && filter.minScore > 0) where.push(gte(match.score, filter.minScore));
      // Tech only: non-tech postings stored by an earlier build are hidden, except jobs already applied to.
      where.push(or(eq(job.roleFamily, 'tech'), eq(job.reviewState, 'applied'))!);
      // Postings older than MAX_JOB_AGE_DAYS (posted date, else discovery date) are hidden, except
      // jobs already applied to (same rule as `applyFilter`).
      where.push(or(gte(sql`coalesce(${job.postedAt}, ${job.discoveredAt})`, jobAgeCutoff(now())), eq(job.reviewState, 'applied'))!);
      // Postings of archived companies are hidden (B0-A07), except jobs already applied to.
      where.push(or(isNull(company.archivedAt), eq(job.reviewState, 'applied'))!);
      // Postings of companies removed from the watchlist are hidden too, except jobs already applied to.
      where.push(or(isNull(company.removedAt), eq(job.reviewState, 'applied'))!);

      // Light pass over the matching rows (no descriptions), then the page is loaded in full.
      const light = orm
        .select({ id: job.id, title: job.title, companyName: company.name, city: job.city, province: job.province, remote: job.remote })
        .from(job)
        .innerJoin(company, eq(company.id, job.companyId))
        .leftJoin(match, eq(match.jobId, job.id))
        .where(where.length > 0 ? and(...where) : undefined)
        .orderBy(sql`${match.score} IS NULL`, desc(match.score), desc(job.discoveredAt), desc(job.id))
        .all();
      const cities = (filter.cities ?? []).map((c) => fold(c.trim()));
      const text = filter.text === undefined ? '' : fold(filter.text.trim());
      const ids = light
        .filter((r) => {
          const wide = r.remote === 'remote_ca' && r.province === null;
          if (cities.length > 0 && !wide && (r.city === null || !cities.includes(fold(r.city)))) return false;
          if (text !== '' && !fold(r.title).includes(text) && !fold(r.companyName).includes(text)) return false;
          return true;
        })
        .map((r) => r.id);
      const offset = filter.offset ?? 0;
      const page = ids.slice(offset, filter.limit === undefined ? undefined : offset + filter.limit);
      const items: ReviewItem[] = [];
      for (let i = 0; i < page.length; i += CHUNK) {
        const chunk = page.slice(i, i + CHUNK);
        const rows = new Map(
          fullSelect()
            .where(inArray(job.id, chunk))
            .all()
            .map((r) => [r.job.id, r]),
        );
        for (const id of chunk) {
          const r = rows.get(id);
          if (r) items.push({ job: toJobRecord(r), match: toMatch(r.match) });
        }
      }
      return { items, total: ids.length };
    },

    skip(id) {
      const row = orm.select({ state: job.reviewState }).from(job).where(eq(job.id, id)).get();
      if (!row) return false;
      if (row.state !== 'applied') orm.update(job).set({ reviewState: 'skipped' satisfies JobReviewState }).where(eq(job.id, id)).run();
      return true;
    },

    remove(id) {
      const row = orm.select({ state: job.reviewState }).from(job).where(eq(job.id, id)).get();
      if (!row) return false;
      if (row.state === 'skipped') orm.update(job).set({ reviewState: 'removed' satisfies JobReviewState }).where(eq(job.id, id)).run();
      return true;
    },

    removeSkipped() {
      return orm
        .update(job)
        .set({ reviewState: 'removed' satisfies JobReviewState })
        .where(eq(job.reviewState, 'skipped'))
        .run().changes;
    },

    queueCandidates(since, limit) {
      return fullSelect()
        .where(and(eq(job.reviewState, 'new'), gte(job.discoveredAt, since), isNull(company.archivedAt), isNull(company.removedAt)))
        .orderBy(desc(job.discoveredAt), desc(job.id))
        .limit(limit)
        .all()
        .map((r) => ({ record: toJobRecord(r), match: toMatch(r.match) }));
    },

    upsertMatches(matches, now) {
      if (matches.length === 0) return;
      orm.transaction((tx) => {
        for (const m of matches) {
          const values = {
            score: m.score,
            matchedSkills: m.matchedSkills,
            missingSkills: m.missingSkills,
            model: m.model,
            scoredAt: now,
          };
          tx.insert(match)
            .values({ jobId: m.jobId, ...values })
            .onConflictDoUpdate({ target: match.jobId, set: values })
            .run();
        }
      });
    },

    enqueue(ids, now) {
      let moved = 0;
      orm.transaction((tx) => {
        for (let i = 0; i < ids.length; i += CHUNK) {
          moved += tx
            .update(job)
            .set({ reviewState: 'queued', queuedAt: now })
            .where(and(inArray(job.id, ids.slice(i, i + CHUNK)), eq(job.reviewState, 'new')))
            .run().changes;
        }
      });
      return moved;
    },

    queuedSince(since) {
      const row = orm.select({ n: sql<number>`count(*)` }).from(job).where(gte(job.queuedAt, since)).get();
      return row?.n ?? 0;
    },

    count() {
      return orm.select({ n: sql<number>`count(*)` }).from(job).get()?.n ?? 0;
    },
  };
}
