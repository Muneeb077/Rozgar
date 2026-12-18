/**
 * M5-3: the watcher's reads and writes of `company` (which pages are due, their status). Page state,
 * alerts and robots rules go through the M5-0 watchlist repositories.
 */
import { and, asc, eq, isNotNull, isNull, max, or, sql } from 'drizzle-orm';
import type { WatchStatus, WatchStatusReason } from '../../shared/contracts';
import type { RozgarOrm } from '../db/client';
import { company, watchPage } from '../db/schema';

/** An unreachable page is checked again only after this long. */
export const UNREACHABLE_RECHECK_MS = 7 * 24 * 3_600_000;

export interface PageCandidate {
  companyId: number;
  name: string;
  careersUrl: string;
  watchStatus: WatchStatus;
  watchStatusReason: WatchStatusReason | null;
  lastCheckedAt: string | null;
}

export interface WatcherStore {
  /**
   * Enabled, non-archived `page` companies with a careers URL, never-checked first, then oldest
   * check first. Unreachable pages checked within the last 7 days are left out.
   */
  duePages(now: Date, limit: number): PageCandidate[];
  /** One company, if it is an enabled, non-archived `page` company with a careers URL (no back-off). */
  pageCandidate(companyId: number): PageCandidate | null;
  setStatus(companyId: number, status: WatchStatus, reason: WatchStatusReason | null): void;
  /** The newest page check, if any (the watcher's `lastRunAt` after a restart). */
  lastCheckedAt(): string | null;
  /** The stored careers URL of any watchlist company (for `watchlist.openPage`). */
  careersUrl(companyId: number): string | null;
  /** Runs `fn` in one transaction. */
  transaction<T>(fn: () => T): T;
}

const candidateColumns = {
  companyId: company.id,
  name: company.name,
  careersUrl: company.careersUrl,
  watchStatus: company.watchStatus,
  watchStatusReason: company.watchStatusReason,
  lastCheckedAt: watchPage.lastCheckedAt,
};

const isWatchedPage = and(eq(company.enabled, true), eq(company.watchMode, 'page'), isNull(company.archivedAt), isNull(company.removedAt), isNotNull(company.careersUrl));

function toCandidate(r: { companyId: number; name: string; careersUrl: string | null; watchStatus: WatchStatus; watchStatusReason: WatchStatusReason | null; lastCheckedAt: string | null }): PageCandidate | null {
  return r.careersUrl === null ? null : { ...r, careersUrl: r.careersUrl };
}

export function createWatcherStore(orm: RozgarOrm): WatcherStore {
  return {
    duePages(now, limit) {
      const backoff = new Date(now.getTime() - UNREACHABLE_RECHECK_MS).toISOString();
      return orm
        .select(candidateColumns)
        .from(company)
        .leftJoin(watchPage, eq(watchPage.companyId, company.id))
        .where(
          and(
            isWatchedPage,
            or(sql`${company.watchStatus} <> 'unreachable'`, isNull(watchPage.lastCheckedAt), sql`${watchPage.lastCheckedAt} < ${backoff}`),
          ),
        )
        .orderBy(sql`${watchPage.lastCheckedAt} IS NOT NULL`, asc(watchPage.lastCheckedAt), asc(company.id))
        .limit(Math.max(0, limit))
        .all()
        .flatMap((r) => toCandidate(r) ?? []);
    },
    pageCandidate(companyId) {
      const r = orm
        .select(candidateColumns)
        .from(company)
        .leftJoin(watchPage, eq(watchPage.companyId, company.id))
        .where(and(eq(company.id, companyId), isWatchedPage))
        .get();
      return r ? toCandidate(r) : null;
    },
    setStatus(companyId, status, reason) {
      orm
        .update(company)
        .set({ watchStatus: status, watchStatusReason: status === 'ok' ? null : reason })
        .where(eq(company.id, companyId))
        .run();
    },
    lastCheckedAt() {
      return orm.select({ at: max(watchPage.lastCheckedAt) }).from(watchPage).get()?.at ?? null;
    },
    careersUrl(companyId) {
      return orm.select({ url: company.careersUrl }).from(company).where(eq(company.id, companyId)).get()?.url ?? null;
    },
    transaction(fn) {
      return orm.transaction(() => fn());
    },
  };
}
