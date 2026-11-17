/**
 * Read-only view of what the user has already applied to, for discovery's "already applied" and
 * company-cooldown filters (SYSTEM_DESIGN §2, §3.1 step 5). Discovery never writes applications.
 */
import { eq, inArray, isNotNull, or } from 'drizzle-orm';
import { TRACKER_STATUSES } from '../../shared/contracts';
import type { RozgarOrm } from '../db/client';
import { application, company, job } from '../db/schema';

/** One past application. Sources other than the DB (e.g. Tracker.xlsx rows) can supply these too. */
export interface AppliedEntry {
  companyName: string;
  title: string;
  /** Posting URL, when known. */
  url: string | null;
  /** When the user applied; null when only the status is known. */
  appliedAt: string | null;
}

/**
 * Injected into discovery. M2-5 may compose the DB view with tracker read-back (rows the user added
 * by hand); discovery only reads it.
 */
export interface AppliedHistory {
  list(): AppliedEntry[] | Promise<AppliedEntry[]>;
}

/** Applications in the DB that reached `Applied` (or a later tracker status). */
export function createDbAppliedHistory(orm: RozgarOrm): AppliedHistory {
  return {
    list() {
      return orm
        .select({ companyName: company.name, title: job.title, url: job.url, appliedAt: application.appliedAt })
        .from(application)
        .innerJoin(job, eq(job.id, application.jobId))
        .innerJoin(company, eq(company.id, job.companyId))
        .where(or(isNotNull(application.appliedAt), inArray(application.status, [...TRACKER_STATUSES])))
        .all();
    },
  };
}
