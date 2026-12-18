import {
  DEFAULT_JOB_LANGUAGES,
  JobFilterSchema,
  jobAgeCutoff,
  type Job,
  type JobFilter,
  type JobReviewState,
} from '../../shared/contracts';
import { fold } from './text';

/**
 * `applyFilter(jobs, JobFilter)` — the same semantics as `jobs.list` (contract `JobFilterSchema`):
 * empty arrays and omitted fields mean "any", except `languages`, which defaults to `['en', 'unknown']`
 * when omitted (R7: French postings are skipped unless asked for). `limit`/`offset` page the result.
 *
 * Location rule: a `remote_ca` posting that names no province is open to the whole country, so it
 * passes every province/city filter (a remote job is workable from Ottawa or Halifax alike).
 *
 * Tech only: a non-tech posting stored by an earlier build (sales/admin/business) never matches,
 * except one already applied to.
 *
 * Age: a posting older than `MAX_JOB_AGE_DAYS` (dated by `postedAt`, else `discoveredAt`) never
 * matches, except one already applied to. A posting with neither date is kept.
 */

export interface FilterableJob extends Job {
  reviewState?: JobReviewState;
  discoveredAt?: string;
}

export interface ApplyFilterOptions<T> {
  /** Match score of a job; jobs without a score fail any `minScore` above 0. */
  getScore?: (job: T) => number | null | undefined;
  /** Clock for the age rule; defaults to the current time. */
  now?: Date;
}

export function applyFilter<T extends FilterableJob>(
  jobs: readonly T[],
  rawFilter: JobFilter | undefined,
  options: ApplyFilterOptions<T> = {},
): T[] {
  // Validates and applies the contract default for `languages`; throws on an invalid filter.
  const filter = JobFilterSchema.parse(rawFilter ?? {});
  const languages = filter.languages ?? [...DEFAULT_JOB_LANGUAGES];
  const cities = (filter.cities ?? []).map((c) => fold(c.trim()));
  const text = filter.text === undefined ? '' : fold(filter.text.trim());

  const cutoff = Date.parse(jobAgeCutoff(options.now ?? new Date()));
  const tooOld = (job: T) => {
    const dated = job.postedAt ?? job.discoveredAt;
    if (dated == null) return false;
    const ms = Date.parse(dated);
    return Number.isFinite(ms) && ms < cutoff;
  };

  const any = <V>(list: readonly V[] | undefined, value: V) => list === undefined || list.length === 0 || list.includes(value);

  const matched = jobs.filter((job) => {
    if (job.roleFamily !== 'tech' && job.reviewState !== 'applied') return false;
    if (job.reviewState !== 'applied' && tooOld(job)) return false;
    if (!any(filter.roleFamilies, job.roleFamily)) return false;
    if (!any(filter.levels, job.level)) return false;
    if (!any(filter.remote, job.remote)) return false;
    if (!any(filter.sources, job.source)) return false;
    if (!any(languages, job.lang)) return false;
    if (filter.reviewStates && filter.reviewStates.length > 0) {
      if (job.reviewState === undefined || !filter.reviewStates.includes(job.reviewState)) return false;
    } else if (job.reviewState === 'removed') return false;
    const countryWideRemote = job.remote === 'remote_ca' && job.province === null;
    if (filter.provinces && filter.provinces.length > 0 && !countryWideRemote) {
      if (job.province === null || !filter.provinces.includes(job.province)) return false;
    }
    if (cities.length > 0 && !countryWideRemote) {
      if (job.city === null || !cities.includes(fold(job.city))) return false;
    }
    if (filter.minScore !== undefined && filter.minScore > 0) {
      const score = options.getScore?.(job);
      if (score == null || score < filter.minScore) return false;
    }
    if (text !== '' && !fold(job.title).includes(text) && !fold(job.companyName).includes(text)) return false;
    return true;
  });

  const offset = filter.offset ?? 0;
  const end = filter.limit === undefined ? undefined : offset + filter.limit;
  return matched.slice(offset, end);
}
