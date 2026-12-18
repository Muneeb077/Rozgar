/**
 * The company watchlist (M5-1 parts): the table (`list`, with filters and paging), the user's on/off
 * switch and careers-link edits (`update`, re-classified: a page may become a board), switching a page
 * company to the API board the watcher found for it (`acceptSuggestion`), and the nav badge numbers
 * (`summary`). The careers-page watcher and its alerts are M5-3's.
 *
 * The watchlist is every company that has a board slug or a careers URL, plus everything the user
 * imported or added by hand (old slug-less discovery employers are left out: there is nothing to watch).
 * Companies the user removed (`remove`) are not on it.
 */
import { and, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import {
  CompanySchema,
  isPolledAtsType,
  WatchlistEntrySchema,
  type Company,
  type WatchlistEntry,
  type WatchlistListResult,
  type WatchlistQuery,
  type WatchlistSummary,
  type WatchlistTotals,
  type WatchlistUpdate,
} from '../../shared/contracts';
import type { RozgarOrm } from '../db/client';
import { company, watchAlert } from '../db/schema';
import type { CompanyRepo, CompanyWatchPatch, WatchlistRepos } from '../repos';
import { classifyCareersUrl } from '../sources/board-slug';
import { isImportReviewReason } from './reasons';

/** A failure the user can act on (sent as the IPC error message). */
export class WatchlistError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WatchlistError';
  }
}

export interface WatchlistServiceDeps {
  orm: RozgarOrm;
  companies: CompanyRepo;
  repos: Pick<WatchlistRepos, 'pages' | 'alerts'>;
  /** The last finished careers-page watcher run (M5-3 wires it); null before the first. */
  lastWatcherRunAt?: () => string | null;
}

export interface WatchlistService {
  list(query: WatchlistQuery): WatchlistListResult;
  get(companyId: number): WatchlistEntry | null;
  update(update: WatchlistUpdate): WatchlistEntry;
  acceptSuggestion(companyId: number): WatchlistEntry;
  /**
   * Takes companies off the watchlist (`removed_at`, switched off): never polled or watched again,
   * postings hidden (jobs already applied to stay), careers-page state and alerts dropped. Returns
   * how many were on the watchlist. A re-import restores a company.
   */
  remove(companyIds: readonly number[]): { removed: number };
  summary(): WatchlistSummary;
}

/** Companies on the watchlist (see the module comment). */
const inScope: SQL = and(
  isNull(company.removedAt),
  or(isNotNull(company.boardSlug), isNotNull(company.careersUrl), sql`${company.discoveredVia} IN ('import', 'manual')`),
)!;

/** Paging cursor: `o:<offset>` (opaque to the renderer). */
function parseCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  const m = /^o:(\d{1,7})$/.exec(cursor);
  if (!m) throw new WatchlistError('That page of the watchlist is no longer valid. Reload the list.');
  return Number(m[1]);
}

const toCompany = (row: typeof company.$inferSelect): Company | null => {
  const parsed = CompanySchema.safeParse(row);
  return parsed.success ? parsed.data : null;
};

export function createWatchlistService(deps: WatchlistServiceDeps): WatchlistService {
  const { orm, companies, repos } = deps;

  function filters(q: WatchlistQuery): SQL {
    const parts: SQL[] = [inScope];
    if (q.province !== undefined) parts.push(eq(company.province, q.province));
    if (q.mode !== undefined) parts.push(eq(company.watchMode, q.mode));
    if (q.atsType !== undefined) parts.push(eq(company.atsType, q.atsType));
    if (q.status !== undefined) parts.push(eq(company.watchStatus, q.status));
    if (q.enabled !== undefined) parts.push(eq(company.enabled, q.enabled));
    const needle = q.q?.trim().toLowerCase();
    if (needle) {
      parts.push(sql`(instr(lower(${company.name}), ${needle}) > 0 OR instr(lower(coalesce(${company.careersUrl}, '')), ${needle}) > 0)`);
    }
    return and(...parts)!;
  }

  function totals(matchingWhere: SQL): WatchlistTotals {
    const row = orm
      .select({
        all: sql<number>`count(*)`,
        board: sql<number>`coalesce(sum(${company.watchMode} = 'board'), 0)`,
        page: sql<number>`coalesce(sum(${company.watchMode} = 'page'), 0)`,
        needsReview: sql<number>`coalesce(sum(${company.watchStatus} = 'needs_review'), 0)`,
        unreachable: sql<number>`coalesce(sum(${company.watchStatus} = 'unreachable'), 0)`,
        off: sql<number>`coalesce(sum(${company.enabled} = 0), 0)`,
      })
      .from(company)
      .where(inScope)
      .get();
    const matching = orm.select({ n: sql<number>`count(*)` }).from(company).where(matchingWhere).get()?.n ?? 0;
    return {
      matching,
      all: row?.all ?? 0,
      board: row?.board ?? 0,
      page: row?.page ?? 0,
      needsReview: row?.needsReview ?? 0,
      unreachable: row?.unreachable ?? 0,
      off: row?.off ?? 0,
    };
  }

  /** Watchlist entries of companies (watch_page state and unread alerts joined in). */
  function entries(list: readonly Company[]): WatchlistEntry[] {
    const ids = list.map((c) => c.id);
    const pages = repos.pages.getMany(ids);
    const unread = repos.alerts.unreadByCompany(ids);
    return list.flatMap((c) => {
      const page = pages.get(c.id);
      const suggested =
        page && page.suggestedAts !== null && page.suggestedSlug !== null && isPolledAtsType(page.suggestedAts) ? { atsType: page.suggestedAts, boardSlug: page.suggestedSlug } : null;
      const parsed = WatchlistEntrySchema.safeParse({
        id: c.id,
        name: c.name,
        atsType: c.atsType,
        boardSlug: c.boardSlug,
        careersUrl: c.careersUrl,
        website: c.website,
        province: c.province,
        city: c.city,
        watchMode: c.watchMode,
        enabled: c.enabled,
        watchStatus: c.watchStatus,
        watchStatusReason: c.watchStatusReason,
        archivedAt: c.archivedAt,
        importBatchId: c.importBatchId,
        lastCheckedAt: c.watchMode === 'page' ? (page?.lastCheckedAt ?? null) : c.lastPolledAt,
        unreadAlerts: unread.get(c.id) ?? 0,
        suggestedBoard: c.watchMode === 'page' ? suggested : null,
      });
      return parsed.success ? [parsed.data] : [];
    });
  }

  function get(companyId: number): WatchlistEntry | null {
    const c = companies.get(companyId);
    return c && c.removedAt === null ? (entries([c])[0] ?? null) : null;
  }

  function mustGet(companyId: number): Company {
    const c = companies.get(companyId);
    if (!c || c.removedAt !== null) throw new WatchlistError('That company is no longer on the watchlist.');
    return c;
  }

  function apply(companyId: number, patch: CompanyWatchPatch, conflict: string): WatchlistEntry {
    const updated = companies.updateWatch(companyId, patch);
    if (!updated) throw new WatchlistError(conflict);
    const entry = get(companyId);
    if (!entry) throw new WatchlistError('That company could not be updated.');
    return entry;
  }

  return {
    list(query) {
      const offset = parseCursor(query.cursor);
      const where = filters(query);
      const rows = orm
        .select()
        .from(company)
        .where(where)
        .orderBy(sql`${company.nameKey} ASC`, sql`${company.id} ASC`)
        .limit(query.limit + 1)
        .offset(offset)
        .all();
      const more = rows.length > query.limit;
      const page = rows.slice(0, query.limit).flatMap((r) => toCompany(r) ?? []);
      return { entries: entries(page), nextCursor: more ? `o:${offset + query.limit}` : null, totals: totals(where) };
    },

    get,

    update(update) {
      const current = mustGet(update.companyId);
      return orm.transaction(() => {
        // Saving the same link again is the user's explicit "watch this as it is": it clears a review
        // reason from the import (B5-A05) and un-archives the company (B5-A13), keeping the baseline.
        if (update.careersUrl !== undefined && update.careersUrl === current.careersUrl && (current.archivedAt !== null || isImportReviewReason(current.watchStatusReason))) {
          const patch: CompanyWatchPatch = { archivedAt: null };
          if (isImportReviewReason(current.watchStatusReason)) {
            patch.watchStatus = 'ok';
            patch.watchStatusReason = null;
          }
          if (update.enabled !== undefined) patch.enabled = update.enabled;
          return apply(update.companyId, patch, 'That company could not be updated.');
        }
        if (update.careersUrl !== undefined && update.careersUrl !== current.careersUrl) {
          const plan = classifyCareersUrl(update.careersUrl);
          let patch: CompanyWatchPatch;
          if (plan.mode === 'board') {
            patch = {
              careersUrl: update.careersUrl,
              watchMode: 'board',
              atsType: plan.atsType,
              boardSlug: plan.boardSlug,
              boardRef: plan.boardRef,
              watchStatus: 'ok',
              watchStatusReason: null,
            };
          } else {
            patch = {
              careersUrl: plan.mode === 'page' ? plan.url : update.careersUrl,
              watchMode: 'page',
              atsType: 'other',
              boardSlug: null,
              boardRef: null,
              watchStatus: plan.mode === 'page' ? 'ok' : 'needs_review',
              watchStatusReason: plan.mode === 'page' ? null : plan.reason,
            };
          }
          // A new link replaces the one that was gone: the board or page is used again (B5-A13).
          patch.archivedAt = null;
          if (update.enabled !== undefined) patch.enabled = update.enabled;
          const entry = apply(
            update.companyId,
            patch,
            plan.mode === 'board' ? 'Another company on the watchlist already uses that job board.' : 'Another company with the same name already has a careers page on the watchlist.',
          );
          // A new link is a new baseline for the careers-page watcher.
          repos.pages.remove(update.companyId);
          return entry;
        }
        if (update.enabled !== undefined) {
          // B5-B02: turning on a board found in a job ad is the user's confirmation of it.
          const confirms = update.enabled && current.watchStatusReason === 'unconfirmed_board';
          const patch: CompanyWatchPatch = confirms ? { enabled: true, watchStatus: 'ok', watchStatusReason: null } : { enabled: update.enabled };
          return apply(update.companyId, patch, 'That company could not be updated.');
        }
        const entry = get(update.companyId);
        if (!entry) throw new WatchlistError('That company could not be updated.');
        return entry;
      });
    },

    acceptSuggestion(companyId) {
      const current = mustGet(companyId);
      const page = repos.pages.get(companyId);
      if (current.watchMode !== 'page' || !page || page.suggestedAts === null || page.suggestedSlug === null || !isPolledAtsType(page.suggestedAts)) {
        throw new WatchlistError('There is no job board suggestion for that company.');
      }
      const existing = companies.findBoard(page.suggestedAts, page.suggestedSlug);
      if (existing && existing.id !== companyId) {
        throw new WatchlistError(`That job board is already on the watchlist as ${existing.name}.`);
      }
      return orm.transaction(() => {
        const entry = apply(
          companyId,
          {
            watchMode: 'board',
            atsType: page.suggestedAts!,
            boardSlug: page.suggestedSlug,
            boardRef: page.suggestedRef,
            watchStatus: 'ok',
            watchStatusReason: null,
          },
          'That job board could not be used.',
        );
        // The company is polled as a board now; its page state (and the suggestion) is done.
        repos.pages.remove(companyId);
        return entry;
      });
    },

    remove(companyIds) {
      const ids = [...new Set(companyIds)];
      const at = new Date().toISOString();
      return orm.transaction(() => {
        const onList = orm
          .select({ id: company.id })
          .from(company)
          .where(and(inArray(company.id, ids), inScope))
          .all()
          .map((r) => r.id);
        if (onList.length === 0) return { removed: 0 };
        orm.update(company).set({ removedAt: at, enabled: false }).where(inArray(company.id, onList)).run();
        orm.delete(watchAlert).where(inArray(watchAlert.companyId, onList)).run();
        for (const id of onList) repos.pages.remove(id);
        return { removed: onList.length };
      });
    },

    summary() {
      const needsReview =
        orm
          .select({ n: sql<number>`count(*)` })
          .from(company)
          .where(and(inScope, eq(company.watchStatus, 'needs_review')))
          .get()?.n ?? 0;
      return { unreadAlerts: repos.alerts.unreadCount(), needsReview, lastRunAt: deps.lastWatcherRunAt?.() ?? null };
    },
  };
}
