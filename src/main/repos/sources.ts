/**
 * Per-source bookkeeping: board cache validators (ETag / Last-Modified), aggregator quota counters and
 * back-off pauses, and cached Job Bank board probes.
 */
import { eq, inArray, sql } from 'drizzle-orm';
import type { AtsType, DiscoverySourceId } from '../../shared/contracts';
import type { RozgarOrm } from '../db/client';
import { boardProbe, boardValidator, sourceQuota } from '../db/schema';

export interface Validators {
  etag?: string;
  lastModified?: string;
}

export interface ValidatorRepo {
  /** Validators keyed by company id. */
  getMany(companyIds: readonly number[]): Map<number, Validators>;
  /** Stores (or clears, for null) the validators of each board in one transaction. */
  setMany(entries: ReadonlyArray<{ companyId: number; validators: Validators | null }>, now: string): void;
}

export function createValidatorRepo(orm: RozgarOrm): ValidatorRepo {
  return {
    getMany(companyIds) {
      const out = new Map<number, Validators>();
      for (let i = 0; i < companyIds.length; i += 500) {
        const rows = orm
          .select()
          .from(boardValidator)
          .where(inArray(boardValidator.companyId, companyIds.slice(i, i + 500)))
          .all();
        for (const r of rows) {
          const v: Validators = {};
          if (r.etag) v.etag = r.etag;
          if (r.lastModified) v.lastModified = r.lastModified;
          out.set(r.companyId, v);
        }
      }
      return out;
    },
    setMany(entries, now) {
      if (entries.length === 0) return;
      orm.transaction((tx) => {
        for (const { companyId, validators } of entries) {
          if (validators === null || (!validators.etag && !validators.lastModified)) {
            tx.delete(boardValidator).where(eq(boardValidator.companyId, companyId)).run();
            continue;
          }
          const values = { etag: validators.etag ?? null, lastModified: validators.lastModified ?? null, updatedAt: now };
          tx.insert(boardValidator)
            .values({ companyId, ...values })
            .onConflictDoUpdate({ target: boardValidator.companyId, set: values })
            .run();
        }
      });
    },
  };
}

// ---------------------------------------------------------------------------------------------

export interface QuotaState {
  source: DiscoverySourceId;
  /** UTC day the counter is for. */
  day: string;
  requestsUsed: number;
  quotaRemaining: number | null;
  pausedUntil: string | null;
  lastFetchedAt: string | null;
}

export interface QuotaRepo {
  /** State for `now`'s UTC day (the daily counter resets when the day changes). */
  get(source: DiscoverySourceId, now: Date): QuotaState;
  /** Adds `requests` to today's counter and records the provider's remaining quota, if known. */
  record(source: DiscoverySourceId, now: Date, update: { requests: number; quotaRemaining?: number | null }): QuotaState;
  pause(source: DiscoverySourceId, until: string, now: Date): void;
  markFetched(source: DiscoverySourceId, now: Date): void;
}

export const utcDay = (d: Date) => d.toISOString().slice(0, 10);

export function createQuotaRepo(orm: RozgarOrm): QuotaRepo {
  function get(source: DiscoverySourceId, now: Date): QuotaState {
    const day = utcDay(now);
    const row = orm.select().from(sourceQuota).where(eq(sourceQuota.source, source)).get();
    if (!row) return { source, day, requestsUsed: 0, quotaRemaining: null, pausedUntil: null, lastFetchedAt: null };
    const sameDay = row.day === day;
    return {
      source,
      day,
      requestsUsed: sameDay ? row.requestsUsed : 0,
      quotaRemaining: sameDay ? row.quotaRemaining : null,
      pausedUntil: row.pausedUntil,
      lastFetchedAt: row.lastFetchedAt,
    };
  }
  function put(state: QuotaState, now: Date): void {
    const values = {
      day: state.day,
      requestsUsed: state.requestsUsed,
      quotaRemaining: state.quotaRemaining,
      pausedUntil: state.pausedUntil,
      lastFetchedAt: state.lastFetchedAt,
      updatedAt: now.toISOString(),
    };
    orm
      .insert(sourceQuota)
      .values({ source: state.source, ...values })
      .onConflictDoUpdate({ target: sourceQuota.source, set: values })
      .run();
  }
  return {
    get,
    record(source, now, { requests, quotaRemaining }) {
      const s = get(source, now);
      s.requestsUsed += Math.max(0, Math.floor(requests));
      if (quotaRemaining !== undefined && quotaRemaining !== null) s.quotaRemaining = quotaRemaining;
      put(s, now);
      return s;
    },
    pause(source, until, now) {
      const s = get(source, now);
      // Never shorten an existing pause.
      if (s.pausedUntil === null || s.pausedUntil < until) s.pausedUntil = until;
      put(s, now);
    },
    markFetched(source, now) {
      const s = get(source, now);
      s.lastFetchedAt = now.toISOString();
      put(s, now);
    },
  };
}

// ---------------------------------------------------------------------------------------------

export interface ProbeResult {
  nameKey: string;
  found: boolean;
  atsType: AtsType | null;
  boardSlug: string | null;
}

export interface ProbeRepo {
  /** Name keys probed at or after `since` (fresh results, positive or negative). */
  probedSince(nameKeys: readonly string[], since: string): Set<string>;
  record(results: readonly ProbeResult[], now: string): void;
  count(): number;
}

export function createProbeRepo(orm: RozgarOrm): ProbeRepo {
  return {
    probedSince(nameKeys, since) {
      const out = new Set<string>();
      for (let i = 0; i < nameKeys.length; i += 500) {
        const rows = orm
          .select({ k: boardProbe.nameKey })
          .from(boardProbe)
          .where(sql`${inArray(boardProbe.nameKey, nameKeys.slice(i, i + 500))} AND ${boardProbe.probedAt} >= ${since}`)
          .all();
        for (const r of rows) out.add(r.k);
      }
      return out;
    },
    record(results, now) {
      if (results.length === 0) return;
      orm.transaction((tx) => {
        for (const r of results) {
          const values = { probedAt: now, found: r.found, atsType: r.atsType, boardSlug: r.boardSlug };
          tx.insert(boardProbe)
            .values({ nameKey: r.nameKey, ...values })
            .onConflictDoUpdate({ target: boardProbe.nameKey, set: values })
            .run();
        }
      });
    },
    count() {
      return orm.select({ n: sql<number>`count(*)` }).from(boardProbe).get()?.n ?? 0;
    },
  };
}
