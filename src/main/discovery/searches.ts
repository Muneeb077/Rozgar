/**
 * Saved searches (`settings.discovery.searches`) -> Adzuna / Jooble queries (SYSTEM_DESIGN §3.1: tech
 * keywords x province). Each saved search becomes one query per province (or one Canada-wide query),
 * plus a Canada-wide "remote" variant when `remoteCanadaOk`. Queries are interleaved across saved
 * searches and rotated every half day, so a small request budget still reaches every search over a
 * few runs instead of always spending itself on the first one.
 */
import type { Province, RoleFamily, SavedSearch } from '../../shared/contracts';
import type { AdzunaSearch, JoobleSearch } from '../sources';

export const PROVINCE_NAMES: Record<Province, string> = {
  AB: 'Alberta',
  BC: 'British Columbia',
  MB: 'Manitoba',
  NB: 'New Brunswick',
  NL: 'Newfoundland and Labrador',
  NS: 'Nova Scotia',
  NT: 'Northwest Territories',
  NU: 'Nunavut',
  ON: 'Ontario',
  PE: 'Prince Edward Island',
  QC: 'Quebec',
  SK: 'Saskatchewan',
  YT: 'Yukon',
};

/** Adzuna Canada category tag (developer.adzuna.com `categories`). Rozgar searches tech jobs only. */
export const ADZUNA_CATEGORY: Partial<Record<RoleFamily, string>> = {
  tech: 'it-jobs',
};

interface Query {
  label: string;
  keywords: string;
  roleFamily: RoleFamily;
  /** Province name, or null for Canada-wide. */
  where: string | null;
}

/**
 * Interleaved queries: every saved search's first query, then every second query, ... Tech only:
 * saved searches for another role family (made by an earlier build) are skipped.
 */
export function expandSearches(searches: readonly SavedSearch[]): Query[] {
  const perSearch = searches.filter((s) => s.roleFamily === 'tech').map((s) => {
    const keywords = s.keywords.join(' ');
    const qs: Query[] =
      s.provinces.length === 0
        ? [{ label: s.label, keywords, roleFamily: s.roleFamily, where: null }]
        : [...new Set(s.provinces)].map((p) => ({ label: `${s.label} @ ${p}`, keywords, roleFamily: s.roleFamily, where: PROVINCE_NAMES[p] }));
    if (s.remoteCanadaOk) qs.push({ label: `${s.label} @ remote`, keywords: `${keywords} remote`, roleFamily: s.roleFamily, where: null });
    return qs;
  });
  const out: Query[] = [];
  for (let i = 0; perSearch.some((qs) => i < qs.length); i++) {
    for (const qs of perSearch) if (i < qs.length) out.push(qs[i]!);
  }
  return out;
}

/** Rotates `items` by the current half-day, so consecutive runs start at different queries. */
export function rotate<T>(items: readonly T[], now: Date): T[] {
  if (items.length === 0) return [];
  const k = Math.floor(now.getTime() / 43_200_000) % items.length;
  return [...items.slice(k), ...items.slice(0, k)];
}

export function adzunaSearches(searches: readonly SavedSearch[], now: Date, maxDaysOld = 7): AdzunaSearch[] {
  return rotate(expandSearches(searches), now).map((q) => {
    const s: AdzunaSearch = { what: q.keywords, label: q.label, maxDaysOld };
    if (q.where !== null) s.where = q.where;
    const category = ADZUNA_CATEGORY[q.roleFamily];
    if (category) s.category = category;
    return s;
  });
}

export function joobleSearches(searches: readonly SavedSearch[], now: Date): JoobleSearch[] {
  return rotate(expandSearches(searches), now).map((q) => ({ keywords: q.keywords, location: q.where ?? 'Canada', label: q.label }));
}
