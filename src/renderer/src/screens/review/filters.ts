/** Review-queue filter state and its mapping to `jobs.list`'s `JobFilter`. Pure (unit-tested). */
import type { JobFilter, JobReviewState, Level, Province, ReviewItem, RoleFamily, SourceId } from '../../../../shared/contracts';

export type QueueView = JobReviewState;

export interface QueueFilters {
  view: QueueView;
  roleFamily: RoleFamily | 'any';
  level: Level | 'any';
  province: Province | 'any';
  city: string;
  remoteOnly: boolean;
  source: SourceId | 'any';
  minScore: number;
  includeFrench: boolean;
  text: string;
  sort: 'score' | 'date';
}

export const DEFAULT_FILTERS: QueueFilters = {
  view: 'queued',
  roleFamily: 'any',
  level: 'any',
  province: 'any',
  city: '',
  remoteOnly: false,
  source: 'any',
  minScore: 0,
  includeFrench: false,
  text: '',
  sort: 'score',
};

/** At most this many rows are loaded; the screen says when more exist. */
export const QUEUE_PAGE = 300;

export function toJobFilter(f: QueueFilters): JobFilter {
  const out: JobFilter = { reviewStates: [f.view], limit: QUEUE_PAGE };
  if (f.roleFamily !== 'any') out.roleFamilies = [f.roleFamily];
  if (f.level !== 'any') out.levels = [f.level];
  if (f.province !== 'any') out.provinces = [f.province];
  const city = f.city.trim();
  if (city !== '') out.cities = [city.slice(0, 100)];
  if (f.remoteOnly) out.remote = ['remote_ca'];
  if (f.source !== 'any') out.sources = [f.source];
  if (f.minScore > 0) out.minScore = f.minScore;
  if (f.includeFrench) out.languages = ['en', 'unknown', 'fr'];
  const text = f.text.trim();
  if (text !== '') out.text = text.slice(0, 200);
  return out;
}

/** Filters other than the view and the sort that are not at their default. */
export function activeFilterCount(f: QueueFilters): number {
  const keys: (keyof QueueFilters)[] = ['roleFamily', 'level', 'province', 'city', 'remoteOnly', 'source', 'minScore', 'includeFrench', 'text'];
  return keys.filter((k) => (typeof f[k] === 'string' ? (f[k]).trim() : f[k]) !== DEFAULT_FILTERS[k]).length;
}

const time = (item: ReviewItem) => Date.parse(item.job.postedAt ?? item.job.discoveredAt) || 0;

/** `score`: main's order (score, then newest). `date`: newest posting first. */
export function sortItems(items: readonly ReviewItem[], sort: QueueFilters['sort']): ReviewItem[] {
  if (sort === 'score') return [...items];
  return [...items].sort((a, b) => time(b) - time(a) || b.job.id - a.job.id);
}
