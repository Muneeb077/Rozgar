import { isPolledAtsType, type CompanyCandidate, type Job, type RawJob, type SourceId } from '../../shared/contracts';
import { detectBoard } from './board-slug';
import { normalizeAdzuna } from './adzuna';
import { normalizeAshby } from './ashby';
import { normalizeGreenhouse } from './greenhouse';
import { normalizeJooble } from './jooble';
import { normalizeLever } from './lever';
import { normalizeRecruitee } from './recruitee';
import { normalizeSmartRecruiters } from './smartrecruiters';
import { normalizeWorkable } from './workable';
import { normalizeWorkday } from './workday';

export { createAdzunaSource, normalizeAdzuna, ADZUNA_API, type AdzunaSearch, type AdzunaSourceOptions } from './adzuna';
export { createAshbySource, normalizeAshby, ASHBY_API } from './ashby';
export {
  API_BOARD_DEFAULTS,
  companyNameFromSlug,
  type ApiBoardInput,
  type ApiBoardOptions,
  type ApiBoardPayload,
  type ApiBoardSource,
  type BoardPayload,
  type BoardRef,
  type BoardSourceOptions,
  type DetailBudget,
} from './board';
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
export { createRecruiteeSource, normalizeRecruitee } from './recruitee';
export { createSmartRecruitersSource, normalizeSmartRecruiters, SMARTRECRUITERS_API } from './smartrecruiters';
export { createWorkableSource, normalizeWorkable, WORKABLE_API } from './workable';
export { createWorkdaySource, normalizeWorkday } from './workday';

const NORMALIZERS: Record<SourceId, (raw: RawJob) => Job | null> = {
  greenhouse: normalizeGreenhouse,
  lever: normalizeLever,
  ashby: normalizeAshby,
  adzuna: normalizeAdzuna,
  jooble: normalizeJooble,
  smartrecruiters: normalizeSmartRecruiters,
  workable: normalizeWorkable,
  recruitee: normalizeRecruitee,
  workday: normalizeWorkday,
};

/** Normalizes any raw job by its `source` (same as calling that adapter's `normalize`). */
export function normalizeRawJob(raw: RawJob): Job | null {
  const fn = (NORMALIZERS as Partial<Record<string, (raw: RawJob) => Job | null>>)[raw.source];
  return fn ? fn(raw) : null;
}

/**
 * Company-registry growth (SYSTEM_DESIGN §2 (1)): boards found in aggregator postings' apply URLs,
 * one candidate per (atsType, slug), for every polled ATS (M5). SmartRecruiters and Workday boards also
 * need their original-case `boardRef`, which a `Job` does not carry: it is read again from the
 * posting's apply / posting URL, and a board whose URL does not give it back is skipped.
 */
export function boardsFromJobs(jobs: readonly Job[]): CompanyCandidate[] {
  const seen = new Set<string>();
  const out: CompanyCandidate[] = [];
  for (const j of jobs) {
    if (j.boardSlug === null || !isPolledAtsType(j.atsType)) continue;
    const key = `${j.atsType}:${j.boardSlug}`;
    if (seen.has(key)) continue;
    if (j.atsType === 'smartrecruiters' || j.atsType === 'workday') {
      const ref = [j.applyUrl, j.url]
        .map((u) => (u ? detectBoard(u) : null))
        .find((b) => b !== null && b.atsType === j.atsType && b.slug === j.boardSlug)?.ref;
      if (ref === undefined) continue;
      seen.add(key);
      out.push({ name: j.companyName, atsType: j.atsType, boardSlug: j.boardSlug, boardRef: ref });
      continue;
    }
    seen.add(key);
    out.push({ name: j.companyName, atsType: j.atsType, boardSlug: j.boardSlug });
  }
  return out;
}
