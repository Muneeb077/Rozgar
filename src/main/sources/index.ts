import type { CompanyCandidate, Job, RawJob, SourceId } from '../../shared/contracts';
import { normalizeAdzuna } from './adzuna';
import { normalizeAshby } from './ashby';
import { normalizeGreenhouse } from './greenhouse';
import { normalizeJooble } from './jooble';
import { normalizeLever } from './lever';

export { createAdzunaSource, normalizeAdzuna, ADZUNA_API, type AdzunaSearch, type AdzunaSourceOptions } from './adzuna';
export { createAshbySource, normalizeAshby, ASHBY_API } from './ashby';
export { companyNameFromSlug, type BoardPayload, type BoardRef, type BoardSourceOptions } from './board';
export { detectAtsType, detectBoard, type DetectedBoard } from './board-slug';
export {
  toDiscoveryErrors,
  type ConditionalValidators,
  type ReportingJobSource,
  type SourceError,
  type SourceErrorKind,
  type SourceFetchReport,
  type TargetOutcome,
  type TargetResult,
} from './core';
export { createGreenhouseSource, normalizeGreenhouse, GREENHOUSE_API } from './greenhouse';
export {
  createJobBankCompanySource,
  csvRecords,
  parseJobBankCsv,
  type JobBankReport,
  type JobBankSourceOptions,
  type ReportingCompanySource,
} from './jobbank';
export { createJoobleSource, normalizeJooble, JOOBLE_API, type JoobleSearch, type JoobleSourceOptions } from './jooble';
export { createLeverSource, normalizeLever, LEVER_API } from './lever';

const NORMALIZERS: Record<SourceId, (raw: RawJob) => Job | null> = {
  greenhouse: normalizeGreenhouse,
  lever: normalizeLever,
  ashby: normalizeAshby,
  adzuna: normalizeAdzuna,
  jooble: normalizeJooble,
};

/** Normalizes any raw job by its `source` (same as calling that adapter's `normalize`). */
export function normalizeRawJob(raw: RawJob): Job | null {
  const fn = (NORMALIZERS as Partial<Record<string, (raw: RawJob) => Job | null>>)[raw.source];
  return fn ? fn(raw) : null;
}

/**
 * Company-registry growth (SYSTEM_DESIGN §2 (1)): boards found in aggregator postings' apply URLs,
 * one candidate per (atsType, slug).
 */
export function boardsFromJobs(jobs: readonly Job[]): CompanyCandidate[] {
  const seen = new Set<string>();
  const out: CompanyCandidate[] = [];
  for (const j of jobs) {
    if (j.boardSlug === null || (j.atsType !== 'greenhouse' && j.atsType !== 'lever' && j.atsType !== 'ashby')) continue;
    const key = `${j.atsType}:${j.boardSlug}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: j.companyName, atsType: j.atsType, boardSlug: j.boardSlug });
  }
  return out;
}
