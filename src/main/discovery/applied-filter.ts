/**
 * "Already applied" and company-cooldown rules (SYSTEM_DESIGN §2 Normalize/filter, §3.1 step 5):
 * a posting is dropped when the user already applied to it (same canonical URL, or same company +
 * normalized title), or applied anywhere at the same company within `cooldownDays`.
 *
 * Company identity uses `dedupeCompanyKey`, so the board's `Geotab` and an aggregator's `Geotab Inc.`
 * are one company.
 */
import type { Job } from '../../shared/contracts';
import { canonicalUrl, dedupeCompanyKey, normalizeTitle } from '../pipeline/dedupe';
import type { AppliedEntry } from '../repos';

export type AppliedDropReason = 'already_applied' | 'cooldown';

export interface AppliedIndex {
  reason(job: Pick<Job, 'url' | 'applyUrl' | 'companyName' | 'title'>): AppliedDropReason | null;
}

export function buildAppliedIndex(entries: readonly AppliedEntry[], options: { cooldownDays: number; now: Date }): AppliedIndex {
  const urls = new Set<string>();
  const roles = new Set<string>();
  const cooling = new Set<string>();
  const since = options.now.getTime() - Math.max(0, options.cooldownDays) * 86_400_000;
  for (const e of entries) {
    const company = dedupeCompanyKey(e.companyName);
    const url = e.url === null ? null : canonicalUrl(e.url);
    if (url) urls.add(url);
    roles.add(`${company}\u0000${normalizeTitle(e.title)}`);
    if (options.cooldownDays > 0 && e.appliedAt !== null) {
      const at = Date.parse(e.appliedAt);
      if (Number.isFinite(at) && at >= since) cooling.add(company);
    }
  }
  return {
    reason(job) {
      for (const u of [job.url, job.applyUrl]) {
        const c = u ? canonicalUrl(u) : null;
        if (c && urls.has(c)) return 'already_applied';
      }
      const company = dedupeCompanyKey(job.companyName);
      if (roles.has(`${company}\u0000${normalizeTitle(job.title)}`)) return 'already_applied';
      if (cooling.has(company)) return 'cooldown';
      return null;
    },
  };
}
