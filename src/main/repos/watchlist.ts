/**
 * M5 company watchlist: thin repositories over `watch_page`, `watch_alert`, `import_batch` and
 * `robots_cache` (schema 0010). Storage only: when to check, what counts as new and how alerts merge
 * belong to the watcher (M5-3) and the import (M5-1).
 */
import { and, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import {
  WATCH_ALERT_MAX_LINE_CHARS,
  WATCH_ALERT_MAX_LINES,
  WatchAlertSchema,
  type PolledAtsType,
  type WatchAlert,
} from '../../shared/contracts';
import type { RozgarOrm } from '../db/client';
import { company, importBatch, robotsCache, watchAlert, watchPage } from '../db/schema';

/** Lines stored per watched page at most (M5-3 caps the extraction at the same number). */
export const WATCH_PAGE_MAX_LINES = 3000;

/** Alert lines as stored: non-empty, at most 10, each cut to 200 chars. */
export function capAlertLines(lines: readonly string[]): string[] {
  return lines
    .map((l) => l.slice(0, WATCH_ALERT_MAX_LINE_CHARS))
    .filter((l) => l.trim() !== '')
    .slice(0, WATCH_ALERT_MAX_LINES);
}

// ---------------------------------------------------------------------------------------------
// watch_page
// ---------------------------------------------------------------------------------------------

export interface WatchPageState {
  companyId: number;
  url: string;
  etag: string | null;
  lastModified: string | null;
  contentHash: string | null;
  /** Null before the first successful check (no baseline yet). */
  lines: string[] | null;
  lastCheckedAt: string | null;
  /** HTTP status of the last check; null when no response arrived. */
  lastStatus: number | null;
  consecutiveFailures: number;
  suggestedAts: PolledAtsType | null;
  suggestedSlug: string | null;
  suggestedRef: string | null;
}

/** Fields `save` writes; omitted ones keep their stored value (or the column default on insert). */
export type WatchPageUpdate = Partial<Omit<WatchPageState, 'companyId' | 'url'>> & { url: string };

export interface WatchPageRepo {
  get(companyId: number): WatchPageState | null;
  getMany(companyIds: readonly number[]): Map<number, WatchPageState>;
  /** Inserts or updates the page state of a company; `lines` is capped at {@link WATCH_PAGE_MAX_LINES}. */
  save(companyId: number, update: WatchPageUpdate): void;
  /** Forgets the state (e.g. the careers URL changed, so the next check is a new baseline). */
  remove(companyId: number): void;
}

type WatchPageRow = typeof watchPage.$inferSelect;

function toPageState(r: WatchPageRow): WatchPageState {
  return {
    companyId: r.companyId,
    url: r.url,
    etag: r.etag,
    lastModified: r.lastModified,
    contentHash: r.contentHash,
    lines: Array.isArray(r.linesJson) ? r.linesJson.filter((l): l is string => typeof l === 'string') : null,
    lastCheckedAt: r.lastCheckedAt,
    lastStatus: r.lastStatus,
    consecutiveFailures: r.consecutiveFailures,
    suggestedAts: r.suggestedAts,
    suggestedSlug: r.suggestedSlug,
    suggestedRef: r.suggestedRef,
  };
}

export function createWatchPageRepo(orm: RozgarOrm): WatchPageRepo {
  return {
    get(companyId) {
      const row = orm.select().from(watchPage).where(eq(watchPage.companyId, companyId)).get();
      return row ? toPageState(row) : null;
    },
    getMany(companyIds) {
      const out = new Map<number, WatchPageState>();
      for (let i = 0; i < companyIds.length; i += 500) {
        for (const r of orm.select().from(watchPage).where(inArray(watchPage.companyId, companyIds.slice(i, i + 500))).all()) {
          out.set(r.companyId, toPageState(r));
        }
      }
      return out;
    },
    save(companyId, update) {
      const { lines, ...rest } = update;
      const set: Partial<typeof watchPage.$inferInsert> = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
      if (lines !== undefined) set.linesJson = lines === null ? null : lines.slice(0, WATCH_PAGE_MAX_LINES);
      orm
        .insert(watchPage)
        .values({ ...set, companyId, url: update.url })
        .onConflictDoUpdate({ target: watchPage.companyId, set })
        .run();
    },
    remove(companyId) {
      orm.delete(watchPage).where(eq(watchPage.companyId, companyId)).run();
    },
  };
}

// ---------------------------------------------------------------------------------------------
// watch_alert
// ---------------------------------------------------------------------------------------------

export interface NewWatchAlert {
  companyId: number;
  url: string;
  detectedAt: string;
  lines: readonly string[];
}

export interface WatchAlertListOptions {
  includeDismissed?: boolean;
  limit: number;
  /** Only alerts with a smaller id (paging: newest first, by id). */
  beforeId?: number;
}

export interface WatchAlertRepo {
  /** Stores an alert (lines capped by {@link capAlertLines}); returns its id. */
  insert(alert: NewWatchAlert): number;
  /** The newest (highest id) undismissed alert of a company (for M5-3's 24 h merge window). */
  latestOpen(companyId: number): { id: number; detectedAt: string; lines: string[] } | null;
  /** Replaces an alert's lines and detection time (a merge keeps the first detection time, B5-A06). */
  update(id: number, change: { detectedAt: string; lines: readonly string[] }): void;
  /** Alerts with their company's name and place, newest (highest id) first. Rows that fail `WatchAlertSchema` are skipped. */
  list(options: WatchAlertListOptions): WatchAlert[];
  /** Sets `dismissed_at` on the given undismissed alerts; returns how many changed. */
  dismiss(ids: readonly number[], at: string): number;
  /** Dismisses every undismissed alert; returns how many changed. */
  dismissAll(at: string): number;
  unreadCount(): number;
  /** Undismissed alerts per company, for the given companies. */
  unreadByCompany(companyIds: readonly number[]): Map<number, number>;
}

export function createWatchAlertRepo(orm: RozgarOrm): WatchAlertRepo {
  return {
    insert(alert) {
      const row = orm
        .insert(watchAlert)
        .values({ companyId: alert.companyId, url: alert.url, detectedAt: alert.detectedAt, linesJson: capAlertLines(alert.lines) })
        .returning({ id: watchAlert.id })
        .get();
      return row.id;
    },
    latestOpen(companyId) {
      const row = orm
        .select({ id: watchAlert.id, detectedAt: watchAlert.detectedAt, lines: watchAlert.linesJson })
        .from(watchAlert)
        .where(and(eq(watchAlert.companyId, companyId), isNull(watchAlert.dismissedAt)))
        .orderBy(desc(watchAlert.id))
        .limit(1)
        .get();
      return row ? { id: row.id, detectedAt: row.detectedAt, lines: Array.isArray(row.lines) ? row.lines : [] } : null;
    },
    update(id, change) {
      orm.update(watchAlert).set({ detectedAt: change.detectedAt, linesJson: capAlertLines(change.lines) }).where(eq(watchAlert.id, id)).run();
    },
    list({ includeDismissed = false, limit, beforeId }) {
      const conditions = [
        includeDismissed ? undefined : isNull(watchAlert.dismissedAt),
        beforeId === undefined ? undefined : lt(watchAlert.id, beforeId),
      ].filter((c) => c !== undefined);
      const rows = orm
        .select({
          id: watchAlert.id,
          companyId: watchAlert.companyId,
          companyName: company.name,
          province: company.province,
          city: company.city,
          url: watchAlert.url,
          detectedAt: watchAlert.detectedAt,
          lines: watchAlert.linesJson,
          dismissedAt: watchAlert.dismissedAt,
        })
        .from(watchAlert)
        .innerJoin(company, eq(company.id, watchAlert.companyId))
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(watchAlert.id))
        .limit(Math.max(0, Math.min(limit, 1000)))
        .all();
      return rows.flatMap((r) => {
        const parsed = WatchAlertSchema.safeParse(r);
        return parsed.success ? [parsed.data] : [];
      });
    },
    dismiss(ids, at) {
      let changed = 0;
      for (let i = 0; i < ids.length; i += 500) {
        changed += orm
          .update(watchAlert)
          .set({ dismissedAt: at })
          .where(and(inArray(watchAlert.id, ids.slice(i, i + 500)), isNull(watchAlert.dismissedAt)))
          .run().changes;
      }
      return changed;
    },
    dismissAll(at) {
      return orm.update(watchAlert).set({ dismissedAt: at }).where(isNull(watchAlert.dismissedAt)).run().changes;
    },
    unreadCount() {
      return orm.select({ n: sql<number>`count(*)` }).from(watchAlert).where(isNull(watchAlert.dismissedAt)).get()?.n ?? 0;
    },
    unreadByCompany(companyIds) {
      const out = new Map<number, number>();
      for (let i = 0; i < companyIds.length; i += 500) {
        const rows = orm
          .select({ companyId: watchAlert.companyId, n: sql<number>`count(*)` })
          .from(watchAlert)
          .where(and(inArray(watchAlert.companyId, companyIds.slice(i, i + 500)), isNull(watchAlert.dismissedAt)))
          .groupBy(watchAlert.companyId)
          .all();
        for (const r of rows) out.set(r.companyId, r.n);
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// import_batch
// ---------------------------------------------------------------------------------------------

export interface ImportBatch {
  id: number;
  /** Base name only. */
  fileName: string;
  importedAt: string;
  counts: unknown;
}

export interface ImportBatchRepo {
  /** Records an import; `fileName` must be a base name (no directory). Returns its id. */
  create(input: { fileName: string; counts: unknown; importedAt?: string }): number;
  /** Replaces the stored counts (an import records its final counts at the end of its transaction). */
  setCounts(id: number, counts: unknown): void;
  get(id: number): ImportBatch | null;
  /** Newest first. */
  list(): ImportBatch[];
}

export function createImportBatchRepo(orm: RozgarOrm): ImportBatchRepo {
  const toBatch = (r: typeof importBatch.$inferSelect): ImportBatch => ({ id: r.id, fileName: r.fileName, importedAt: r.importedAt, counts: r.countsJson });
  return {
    create({ fileName, counts, importedAt }) {
      if (fileName === '' || /[/\\]/.test(fileName)) throw new Error('import file name must be a base name');
      const row = orm
        .insert(importBatch)
        .values({ fileName: fileName.slice(0, 255), countsJson: counts ?? {}, ...(importedAt ? { importedAt } : {}) })
        .returning({ id: importBatch.id })
        .get();
      return row.id;
    },
    setCounts(id, counts) {
      orm.update(importBatch).set({ countsJson: counts ?? {} }).where(eq(importBatch.id, id)).run();
    },
    get(id) {
      const row = orm.select().from(importBatch).where(eq(importBatch.id, id)).get();
      return row ? toBatch(row) : null;
    },
    list() {
      return orm.select().from(importBatch).orderBy(desc(importBatch.id)).all().map(toBatch);
    },
  };
}

// ---------------------------------------------------------------------------------------------
// robots_cache
// ---------------------------------------------------------------------------------------------

export interface RobotsCacheEntry {
  host: string;
  fetchedAt: string;
  rules: unknown;
}

export interface RobotsCacheRepo {
  /** `host` is matched lower-cased. */
  get(host: string): RobotsCacheEntry | null;
  put(entry: RobotsCacheEntry): void;
  /** Deletes entries fetched before `before`; returns how many. */
  prune(before: string): number;
}

export function createRobotsCacheRepo(orm: RozgarOrm): RobotsCacheRepo {
  return {
    get(host) {
      const row = orm.select().from(robotsCache).where(eq(robotsCache.host, host.toLowerCase())).get();
      return row ? { host: row.host, fetchedAt: row.fetchedAt, rules: row.rulesJson } : null;
    },
    put({ host, fetchedAt, rules }) {
      const values = { fetchedAt, rulesJson: rules ?? {} };
      orm
        .insert(robotsCache)
        .values({ host: host.toLowerCase(), ...values })
        .onConflictDoUpdate({ target: robotsCache.host, set: values })
        .run();
    },
    prune(before) {
      return orm.delete(robotsCache).where(lt(robotsCache.fetchedAt, before)).run().changes;
    },
  };
}

// ---------------------------------------------------------------------------------------------

/** Every watchlist repository over one ORM. */
export interface WatchlistRepos {
  pages: WatchPageRepo;
  alerts: WatchAlertRepo;
  imports: ImportBatchRepo;
  robots: RobotsCacheRepo;
}

export function createWatchlistRepos(orm: RozgarOrm): WatchlistRepos {
  return {
    pages: createWatchPageRepo(orm),
    alerts: createWatchAlertRepo(orm),
    imports: createImportBatchRepo(orm),
    robots: createRobotsCacheRepo(orm),
  };
}
