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
  BoardSlugSchema,
  CompanySchema,
  companyNameKey,
  type AtsType,
  type Company,
  type CompanyDiscoveryOrigin,
} from '../../shared/contracts';
import type { RozgarOrm } from '../db/client';
import { boardBacklog, company } from '../db/schema';

export type BoardAtsType = 'greenhouse' | 'lever' | 'ashby';
export const BOARD_ATS_TYPES: readonly BoardAtsType[] = ['greenhouse', 'lever', 'ashby'];

export interface BoardInput {
  name: string;
  atsType: BoardAtsType;
  boardSlug: string;
  discoveredVia: CompanyDiscoveryOrigin;
}

export interface EmployerInput {
  name: string;
  atsType?: AtsType;
  discoveredVia: CompanyDiscoveryOrigin;
}

/** A board to poll this run. */
export interface ActiveBoard {
  id: number;
  name: string;
  atsType: BoardAtsType;
  slug: string;
}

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
  findBoard(atsType: BoardAtsType, slug: string): Company | null;
  get(id: number): Company | null;
  /** Non-archived boards of one ATS, oldest-polled first (never-polled first). */
  listActiveBoards(atsType: BoardAtsType): ActiveBoard[];
  /** Name keys that already have a (non-archived) board, so Job Bank probing can skip them. */
  nameKeysWithBoards(): Set<string>;
  /** Slug-less employers that entered the registry through `via` (e.g. Job Bank, for probing). */
  listEmployers(via: CompanyDiscoveryOrigin): Array<{ id: number; name: string; nameKey: string }>;
  markPolled(ids: readonly number[], at: string): void;
  archive(ids: readonly number[], at: string): void;
  count(): { total: number; boards: number; archived: number };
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
    const existing = findBoardStmt.get({ ats: input.atsType, slug: slug.data });
    if (existing) {
      const before = options.restoreArchivedBefore;
      if (options.restoreArchived && existing.archivedAt !== null && (before === undefined || existing.archivedAt < before)) {
        orm.update(company).set({ archivedAt: null }).where(eq(company.id, existing.id)).run();
        return { id: existing.id, created: false, restored: true };
      }
      return { id: existing.id, created: false, restored: false };
    }
    const row = orm
      .insert(company)
      .values({ name, nameKey, atsType: input.atsType, boardSlug: slug.data, discoveredVia: input.discoveredVia })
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
    listActiveBoards(atsType) {
      return orm
        .select({ id: company.id, name: company.name, slug: company.boardSlug })
        .from(company)
        .where(and(eq(company.atsType, atsType), isNotNull(company.boardSlug), isNull(company.archivedAt)))
        .orderBy(sql`${company.lastPolledAt} IS NOT NULL`, asc(company.lastPolledAt), asc(company.id))
        .all()
        .flatMap((r) => (r.slug === null ? [] : [{ id: r.id, name: r.name, atsType, slug: r.slug }]));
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
  };
}

/** A board waiting in the FIFO growth backlog (B2-B11). */
export interface BacklogEntry {
  atsType: BoardAtsType;
  boardSlug: string;
  name: string;
  discoveredVia: CompanyDiscoveryOrigin;
}

export interface BoardBacklogRepo {
  /** Queues boards (idempotent on `(atsType, slug)`; the first queue time is kept). At most `max` stay queued: newer ones are dropped. Returns how many were queued. */
  add(entries: readonly BoardInput[], queuedAt: string, max: number): number;
  /** The oldest `limit` entries, first-in first-out. */
  oldest(limit: number): BacklogEntry[];
  remove(entries: ReadonlyArray<{ atsType: BoardAtsType; boardSlug: string }>): void;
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
          const row = orm
            .insert(boardBacklog)
            .values({ atsType: e.atsType, boardSlug: slug.data, name: cleanName(e.name, slug.data), discoveredVia: e.discoveredVia, queuedAt })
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
        .select({ atsType: boardBacklog.atsType, boardSlug: boardBacklog.boardSlug, name: boardBacklog.name, discoveredVia: boardBacklog.discoveredVia })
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
