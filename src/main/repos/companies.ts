/**
 * Company registry repository (SYSTEM_DESIGN §2 "company registry", §4 COMPANY). Synchronous Drizzle on
 * `core.db.orm`.
 *
 * Identity rules (schema `company`):
 * - a board company is unique on `(ats_type, board_slug)`; one employer may own several boards;
 * - a slug-less employer (aggregator / Job Bank row) is unique on `name_key = companyNameKey(name)`.
 * Companies are never hard-deleted: a board that answers 404 is archived and no longer polled.
 */
import { and, asc, eq, inArray, isNull, isNotNull, sql } from 'drizzle-orm';
import {
  BoardRefSchema,
  BoardSlugSchema,
  CompanySchema,
  companyNameKey,
  type AtsType,
  type Company,
  type CompanyDiscoveryOrigin,
  type PolledAtsType,
  type Province,
  type WatchMode,
  type WatchStatus,
  type WatchStatusReason,
} from '../../shared/contracts';
import type { RozgarOrm } from '../db/client';
import { boardBacklog, company } from '../db/schema';

/** The pre-M5 board types (Greenhouse / Lever / Ashby). M5's polled types are `PolledAtsType`. */
export type BoardAtsType = 'greenhouse' | 'lever' | 'ashby';
export const BOARD_ATS_TYPES: readonly BoardAtsType[] = ['greenhouse', 'lever', 'ashby'];

/**
 * B5-B02: board types whose API host is per company (`{slug}.recruitee.com`, `{tenant}.wdN.myworkdayjobs.com`).
 * Registry growth (`upsertBoard`, fed by aggregator job ads and the backlog) adds them switched off
 * (`enabled = false`, `needs_review` / `unconfirmed_board`): third-party job data must not choose a host
 * Rozgar polls. The user turns them on in the Watchlist. Boards from a user-confirmed origin (`import`,
 * `manual`) and the import's own `insertWatched` are unaffected.
 */
export const UNCONFIRMED_ON_GROWTH_ATS: ReadonlySet<PolledAtsType> = new Set<PolledAtsType>(['recruitee', 'workday']);
/** Origins the user confirmed (import, added by hand): their per-company-host boards start switched on. */
const USER_CONFIRMED_ORIGINS: ReadonlySet<CompanyDiscoveryOrigin> = new Set<CompanyDiscoveryOrigin>(['import', 'manual']);

export interface BoardInput {
  name: string;
  atsType: PolledAtsType;
  boardSlug: string;
  /** M5: original-case API identifier (Workday site, SmartRecruiters company); see `company.ts`. */
  boardRef?: string | null;
  discoveredVia: CompanyDiscoveryOrigin;
}

export interface EmployerInput {
  name: string;
  atsType?: AtsType;
  discoveredVia: CompanyDiscoveryOrigin;
}

/** A board to poll this run. */
export interface ActiveBoard<A extends PolledAtsType = PolledAtsType> {
  id: number;
  name: string;
  atsType: A;
  slug: string;
  /** `company.board_ref` (M5): the Workday site or SmartRecruiters company, original case. */
  ref: string | null;
}

/** The watch fields of a company (M5) that `updateWatch` may set. */
export interface CompanyWatchPatch {
  atsType?: AtsType;
  boardSlug?: string | null;
  boardRef?: string | null;
  careersUrl?: string | null;
  website?: string | null;
  province?: Province | null;
  city?: string | null;
  linkTypeHint?: string | null;
  watchMode?: WatchMode;
  enabled?: boolean;
  watchStatus?: WatchStatus;
  watchStatusReason?: WatchStatusReason | null;
  importBatchId?: number | null;
  /** Null un-archives (a link the user saved again, B5-A13). */
  archivedAt?: string | null;
  /** Null restores a company the user removed from the watchlist (a re-import). */
  removedAt?: string | null;
}

/** A company added by the M5 import (or by hand): every field `CompanySchema` checks. */
export interface WatchedCompanyInput extends CompanyWatchPatch {
  name: string;
  atsType: AtsType;
  watchMode: WatchMode;
  discoveredVia: CompanyDiscoveryOrigin;
}

/** The empty-only fields an import merge may fill on an existing company (M5-1). */
export type CompanyFillable = Pick<CompanyWatchPatch, 'careersUrl' | 'website' | 'province' | 'city' | 'linkTypeHint' | 'boardRef'>;

export interface UpsertResult {
  id: number;
  created: boolean;
  /** An archived board seen again (in a live aggregator posting) was restored. */
  restored: boolean;
}

/** Display name: trimmed and bounded like `ShortTextSchema`; falls back to the slug. */
function cleanName(name: string, fallback: string): string {
  const n = name.replace(/\s+/g, ' ').trim().slice(0, 300).trim();
  return n === '' ? fallback : n;
}

export interface UpsertBoardOptions {
  /** Un-archive a board that was archived after a 404. */
  restoreArchived?: boolean;
  /**
   * With `restoreArchived`: only when it was archived before this ISO time (B2-B11: a 404-archived
   * board stays archived for 30 days whatever an aggregator says).
   */
  restoreArchivedBefore?: string;
}

export interface CompanyRepo {
  /** Adds a board (idempotent on `(atsType, slug)`); see {@link UpsertBoardOptions}. */
  upsertBoard(input: BoardInput, options?: UpsertBoardOptions): UpsertResult;
  /** Adds many boards in one transaction; returns how many were new. */
  upsertBoards(inputs: readonly BoardInput[], options?: UpsertBoardOptions): { created: number; restored: number };
  /** Sets a board's display name (the board API's own company name, B2-B11). */
  rename(id: number, name: string): void;
  /** Slug-less employer, deduped on `companyNameKey(name)`. Null when the name normalizes to nothing. */
  upsertEmployer(input: EmployerInput): UpsertResult | null;
  /** Many slug-less employers in one transaction (Job Bank import); returns how many were new. */
  upsertEmployers(inputs: readonly EmployerInput[]): number;
  findBoard(atsType: PolledAtsType, slug: string): Company | null;
  /** The slug-less company with this `companyNameKey`, if any. */
  findEmployer(nameKey: string): Company | null;
  get(id: number): Company | null;
  /**
   * The boards of one ATS that discovery polls, oldest-polled first (never-polled first): only
   * `enabled = 1 AND watch_mode = 'board' AND archived_at IS NULL` (M5) with a board slug.
   */
  listActiveBoards<A extends PolledAtsType>(atsType: A): ActiveBoard<A>[];
  /** Name keys that already have a (non-archived) board, so Job Bank probing can skip them. */
  nameKeysWithBoards(): Set<string>;
  /** Slug-less employers that entered the registry through `via` (e.g. Job Bank, for probing). */
  listEmployers(via: CompanyDiscoveryOrigin): Array<{ id: number; name: string; nameKey: string }>;
  markPolled(ids: readonly number[], at: string): void;
  archive(ids: readonly number[], at: string): void;
  count(): { total: number; boards: number; archived: number };
  /**
   * M5: inserts a company with its watch fields (no dedupe beyond the table's unique indexes). Null
   * when the input fails `CompanySchema` or conflicts with an existing board / slug-less name key.
   */
  insertWatched(input: WatchedCompanyInput): number | null;
  /** M5: sets watch fields; the result must still pass `CompanySchema`. Returns the company, or null (unknown id / invalid / conflict). */
  updateWatch(id: number, patch: CompanyWatchPatch): Company | null;
  /** M5 import merge: sets only the given fields that are still null on the company. Returns how many changed. */
  fillEmpty(id: number, fields: CompanyFillable): number;
  /** M5: the user's watchlist for the export: companies that came from an import or were added by hand. */
  listWatchlist(): Company[];
  /** Ids of companies the user removed from the watchlist (discovery stores none of their postings). */
  removedIds(): Set<number>;
}

export function createCompanyRepo(orm: RozgarOrm): CompanyRepo {
  const findBoardStmt = orm
    .select()
    .from(company)
    .where(and(eq(company.atsType, sql.placeholder('ats')), eq(company.boardSlug, sql.placeholder('slug'))))
    .prepare();
  const findEmployerStmt = orm
    .select()
    .from(company)
    .where(and(eq(company.nameKey, sql.placeholder('key')), isNull(company.boardSlug)))
    .prepare();

  function upsertBoardRow(input: BoardInput, options: UpsertBoardOptions = {}): UpsertResult | null {
    const slug = BoardSlugSchema.safeParse(input.boardSlug);
    if (!slug.success) return null;
    const name = cleanName(input.name, slug.data);
    const nameKey = companyNameKey(name) || companyNameKey(slug.data) || slug.data;
    const ref = input.boardRef == null ? null : BoardRefSchema.safeParse(input.boardRef).success ? input.boardRef : undefined;
    if (ref === undefined) return null;
    const existing = findBoardStmt.get({ ats: input.atsType, slug: slug.data });
    if (existing) {
      // A board stored without its API identifier gets it from the first source that knows it.
      if (existing.boardRef === null && ref !== null) {
        orm.update(company).set({ boardRef: ref }).where(eq(company.id, existing.id)).run();
      }
      // A board the user removed from the watchlist stays removed, whatever a job ad says.
      if (existing.removedAt !== null) return { id: existing.id, created: false, restored: false };
      const before = options.restoreArchivedBefore;
      if (options.restoreArchived && existing.archivedAt !== null && (before === undefined || existing.archivedAt < before)) {
        orm.update(company).set({ archivedAt: null }).where(eq(company.id, existing.id)).run();
        return { id: existing.id, created: false, restored: true };
      }
      return { id: existing.id, created: false, restored: false };
    }
    const unconfirmed = UNCONFIRMED_ON_GROWTH_ATS.has(input.atsType) && !USER_CONFIRMED_ORIGINS.has(input.discoveredVia);
    const row = orm
      .insert(company)
      .values({
        name,
        nameKey,
        atsType: input.atsType,
        boardSlug: slug.data,
        boardRef: ref,
        discoveredVia: input.discoveredVia,
        ...(unconfirmed ? { enabled: false, watchStatus: 'needs_review' as const, watchStatusReason: 'unconfirmed_board' as const } : {}),
      })
      .onConflictDoNothing()
      .returning({ id: company.id })
      .get();
    if (row) return { id: row.id, created: true, restored: false };
    const again = findBoardStmt.get({ ats: input.atsType, slug: slug.data });
    return again ? { id: again.id, created: false, restored: false } : null;
  }

  function upsertEmployerRow(input: EmployerInput): UpsertResult | null {
    const name = cleanName(input.name, '');
    const nameKey = companyNameKey(name);
    if (name === '' || nameKey === '') return null;
    const existing = findEmployerStmt.get({ key: nameKey });
    if (existing) return { id: existing.id, created: false, restored: false };
    const atsType = input.atsType ?? 'other';
    const row = orm
      .insert(company)
      .values({ name, nameKey, atsType, boardSlug: null, discoveredVia: input.discoveredVia })
      .onConflictDoNothing()
      .returning({ id: company.id })
      .get();
    if (row) return { id: row.id, created: true, restored: false };
    const again = findEmployerStmt.get({ key: nameKey });
    return again ? { id: again.id, created: false, restored: false } : null;
  }

  const toCompany = (row: typeof company.$inferSelect): Company | null => {
    const parsed = CompanySchema.safeParse(row);
    return parsed.success ? parsed.data : null;
  };

  return {
    upsertBoard: (input, options) => {
      const r = upsertBoardRow(input, options);
      if (!r) throw new Error('invalid board');
      return r;
    },
    upsertBoards(inputs, options) {
      let created = 0;
      let restored = 0;
      orm.transaction(() => {
        for (const input of inputs) {
          const r = upsertBoardRow(input, options);
          if (r?.created) created++;
          if (r?.restored) restored++;
        }
      });
      return { created, restored };
    },
    rename(id, name) {
      const clean = cleanName(name, '');
      const nameKey = companyNameKey(clean);
      if (clean === '' || nameKey === '') return;
      orm
        .update(company)
        .set({ name: clean, nameKey })
        .where(and(eq(company.id, id), isNotNull(company.boardSlug)))
        .run();
    },
    upsertEmployer: upsertEmployerRow,
    upsertEmployers(inputs) {
      let created = 0;
      orm.transaction(() => {
        for (const input of inputs) if (upsertEmployerRow(input)?.created) created++;
      });
      return created;
    },
    findBoard(atsType, slug) {
      const parsed = BoardSlugSchema.safeParse(slug);
      if (!parsed.success) return null;
      const row = findBoardStmt.get({ ats: atsType, slug: parsed.data });
      return row ? toCompany(row) : null;
    },
    get(id) {
      const row = orm.select().from(company).where(eq(company.id, id)).get();
      return row ? toCompany(row) : null;
    },
    findEmployer(nameKey) {
      const row = findEmployerStmt.get({ key: nameKey });
      return row ? toCompany(row) : null;
    },
    listActiveBoards(atsType) {
      return orm
        .select({ id: company.id, name: company.name, slug: company.boardSlug, ref: company.boardRef })
        .from(company)
        .where(
          and(
            eq(company.atsType, atsType),
            isNotNull(company.boardSlug),
            isNull(company.archivedAt),
            isNull(company.removedAt),
            // M5: the user's off switch and page-mode companies are never polled as boards.
            eq(company.enabled, true),
            eq(company.watchMode, 'board'),
          ),
        )
        .orderBy(sql`${company.lastPolledAt} IS NOT NULL`, asc(company.lastPolledAt), asc(company.id))
        .all()
        .flatMap((r) => (r.slug === null ? [] : [{ id: r.id, name: r.name, atsType, slug: r.slug, ref: r.ref }]));
    },
    nameKeysWithBoards() {
      const rows = orm
        .select({ nameKey: company.nameKey })
        .from(company)
        .where(and(isNotNull(company.boardSlug), isNull(company.archivedAt)))
        .all();
      return new Set(rows.map((r) => r.nameKey));
    },
    listEmployers(via) {
      return orm
        .select({ id: company.id, name: company.name, nameKey: company.nameKey })
        .from(company)
        .where(and(eq(company.discoveredVia, via), isNull(company.boardSlug), isNull(company.archivedAt)))
        .orderBy(asc(company.id))
        .all();
    },
    markPolled(ids, at) {
      for (let i = 0; i < ids.length; i += 500) {
        orm.update(company).set({ lastPolledAt: at }).where(inArray(company.id, ids.slice(i, i + 500))).run();
      }
    },
    archive(ids, at) {
      for (let i = 0; i < ids.length; i += 500) {
        orm
          .update(company)
          .set({ archivedAt: at })
          .where(and(inArray(company.id, ids.slice(i, i + 500)), isNull(company.archivedAt)))
          .run();
      }
    },
    count() {
      const row = orm
        .select({
          total: sql<number>`count(*)`,
          boards: sql<number>`sum(${company.boardSlug} IS NOT NULL)`,
          archived: sql<number>`sum(${company.archivedAt} IS NOT NULL)`,
        })
        .from(company)
        .get();
      return { total: row?.total ?? 0, boards: row?.boards ?? 0, archived: row?.archived ?? 0 };
    },
    insertWatched(input) {
      const name = cleanName(input.name, '');
      const nameKey = companyNameKey(name);
      if (name === '' || nameKey === '') return null;
      const parsed = WatchedRowSchema.safeParse({ ...watchDefaults, ...definedOnly(input), name, nameKey });
      if (!parsed.success) return null;
      const row = orm.insert(company).values(parsed.data).onConflictDoNothing().returning({ id: company.id }).get();
      return row?.id ?? null;
    },
    updateWatch(id, patch) {
      const row = orm.select().from(company).where(eq(company.id, id)).get();
      if (!row) return null;
      const changes = definedOnly(patch);
      const next = CompanySchema.safeParse({ ...row, ...changes });
      if (!next.success) return null;
      const keys = Object.keys(changes) as (keyof CompanyWatchPatch)[];
      if (keys.length > 0) {
        const set = Object.fromEntries(keys.map((k) => [k, next.data[k]]));
        try {
          orm.update(company).set(set).where(eq(company.id, id)).run();
        } catch {
          // A unique index: the same board or slug-less name key as another company.
          return null;
        }
      }
      return next.data;
    },
    fillEmpty(id, fields) {
      const row = orm.select().from(company).where(eq(company.id, id)).get();
      if (!row) return 0;
      const set: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(definedOnly(fields))) {
        if (v !== null && row[k as keyof typeof row] === null) set[k] = v;
      }
      if (Object.keys(set).length === 0 || !CompanySchema.safeParse({ ...row, ...set }).success) return 0;
      orm.update(company).set(set).where(eq(company.id, id)).run();
      return Object.keys(set).length;
    },
    removedIds() {
      return new Set(orm.select({ id: company.id }).from(company).where(isNotNull(company.removedAt)).all().map((r) => r.id));
    },
    listWatchlist() {
      return orm
        .select()
        .from(company)
        .where(and(inArray(company.discoveredVia, ['import', 'manual']), isNull(company.removedAt)))
        .orderBy(asc(company.id))
        .all()
        .flatMap((r) => toCompany(r) ?? []);
    },
  };
}

/** Watch-field defaults of a new company: the same as the 0010 column defaults. */
const watchDefaults = {
  boardSlug: null,
  boardRef: null,
  careersUrl: null,
  website: null,
  province: null,
  city: null,
  linkTypeHint: null,
  enabled: true,
  watchStatus: 'ok',
  watchStatusReason: null,
  importBatchId: null,
} as const;

/** `CompanySchema` without the columns the database fills in. */
const WatchedRowSchema = CompanySchema.omit({ id: true, lastPolledAt: true, archivedAt: true, removedAt: true });

/** Drops `undefined` values, so a patch never clears a field it does not name. */
function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** A board waiting in the FIFO growth backlog (B2-B11). */
export interface BacklogEntry {
  atsType: PolledAtsType;
  boardSlug: string;
  /** M5: see `BoardInput.boardRef`. */
  boardRef: string | null;
  name: string;
  discoveredVia: CompanyDiscoveryOrigin;
}

export interface BoardBacklogRepo {
  /** Queues boards (idempotent on `(atsType, slug)`; the first queue time is kept). At most `max` stay queued: newer ones are dropped. Returns how many were queued. */
  add(entries: readonly BoardInput[], queuedAt: string, max: number): number;
  /** The oldest `limit` entries, first-in first-out. */
  oldest(limit: number): BacklogEntry[];
  remove(entries: ReadonlyArray<{ atsType: PolledAtsType; boardSlug: string }>): void;
  count(): number;
}

export function createBoardBacklogRepo(orm: RozgarOrm): BoardBacklogRepo {
  const count = () => orm.select({ n: sql<number>`count(*)` }).from(boardBacklog).get()?.n ?? 0;
  return {
    add(entries, queuedAt, max) {
      let added = 0;
      orm.transaction(() => {
        let room = Math.max(0, max - count());
        for (const e of entries) {
          if (room <= 0) break;
          const slug = BoardSlugSchema.safeParse(e.boardSlug);
          if (!slug.success) continue;
          const boardRef = e.boardRef == null ? null : BoardRefSchema.safeParse(e.boardRef).success ? e.boardRef : undefined;
          if (boardRef === undefined) continue;
          const row = orm
            .insert(boardBacklog)
            .values({ atsType: e.atsType, boardSlug: slug.data, boardRef, name: cleanName(e.name, slug.data), discoveredVia: e.discoveredVia, queuedAt })
            .onConflictDoNothing()
            .returning({ id: boardBacklog.id })
            .get();
          if (row) {
            added++;
            room--;
          }
        }
      });
      return added;
    },
    oldest(limit) {
      if (limit <= 0) return [];
      return orm
        .select({ atsType: boardBacklog.atsType, boardSlug: boardBacklog.boardSlug, boardRef: boardBacklog.boardRef, name: boardBacklog.name, discoveredVia: boardBacklog.discoveredVia })
        .from(boardBacklog)
        .orderBy(asc(boardBacklog.id))
        .limit(limit)
        .all();
    },
    remove(entries) {
      orm.transaction(() => {
        for (const e of entries) {
          orm.delete(boardBacklog).where(and(eq(boardBacklog.atsType, e.atsType), eq(boardBacklog.boardSlug, e.boardSlug))).run();
        }
      });
    },
    count,
  };
}
