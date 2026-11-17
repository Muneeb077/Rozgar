/**
 * Discovery run history and the run lock (schema `discovery_run`). A row in state `running` is the
 * lock: the partial unique index allows only one. A crashed run's row is recovered once its lease has
 * expired (marked `failed`), so a crash never blocks discovery for good.
 */
import { desc, eq, sql } from 'drizzle-orm';
import type { DiscoveryError, DiscoveryRunSummary, DiscoverySourceRun } from '../../shared/contracts';
import type { RozgarOrm } from '../db/client';
import { discoveryRun } from '../db/schema';

export type RunTrigger = DiscoveryRunSummary['trigger'];
export type RunState = DiscoveryRunSummary['state'];

export interface RunFinish {
  state: Exclude<RunState, 'running'>;
  finishedAt: string;
  jobsFound: number;
  jobsNew: number;
  perSource: DiscoverySourceRun[];
  errors: DiscoveryError[];
}

export type AcquireResult = { acquired: true } | { acquired: false; runningId: string };

export interface RunRepo {
  /** Takes the run lock by inserting a `running` row. An expired lease is recovered first. */
  tryAcquire(input: { id: string; trigger: RunTrigger; startedAt: string; leaseExpiresAt: string }): AcquireResult;
  /** Extends the lease of a running run; false if the row is no longer running (lost the lock). */
  renewLease(id: string, leaseExpiresAt: string): boolean;
  /** Live counters while running. */
  progress(id: string, counters: { jobsFound: number; jobsNew: number }): void;
  finish(id: string, finish: RunFinish): void;
  /** Marks every running row with an expired lease as failed. Returns how many. */
  recoverExpired(now: string): number;
  running(): DiscoveryRunSummary | null;
  latest(): DiscoveryRunSummary | null;
  /** Start time of the most recent run of any state (scheduler catch-up). */
  lastStartedAt(): string | null;
  history(limit: number): DiscoveryRunSummary[];
}

const MAX_ERRORS = 200;
const MAX_PER_SOURCE = 50;

function toSummary(r: typeof discoveryRun.$inferSelect): DiscoveryRunSummary {
  return {
    runId: r.id,
    trigger: r.trigger,
    state: r.state,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
    jobsFound: r.jobsFound,
    jobsNew: r.jobsNew,
    perSource: r.perSource.slice(0, MAX_PER_SOURCE),
    errors: (r.errors ?? []).slice(0, MAX_ERRORS),
  };
}

function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT');
}

export function createRunRepo(orm: RozgarOrm): RunRepo {
  const runningRow = () => orm.select().from(discoveryRun).where(eq(discoveryRun.state, 'running')).get() ?? null;

  function recoverExpired(now: string): number {
    return orm
      .update(discoveryRun)
      .set({
        state: 'failed',
        finishedAt: now,
        errors: [{ component: 'discovery', message: 'The run stopped unexpectedly (app closed or crashed).' }],
      })
      .where(sql`${discoveryRun.state} = 'running' AND ${discoveryRun.leaseExpiresAt} <= ${now}`)
      .run().changes;
  }

  return {
    tryAcquire({ id, trigger, startedAt, leaseExpiresAt }) {
      return orm.transaction(() => {
        recoverExpired(startedAt);
        try {
          orm.insert(discoveryRun).values({ id, trigger, state: 'running', startedAt, leaseExpiresAt }).run();
          return { acquired: true } as const;
        } catch (err) {
          if (!isUniqueViolation(err)) throw err;
          return { acquired: false, runningId: runningRow()?.id ?? '' } as const;
        }
      });
    },
    renewLease(id, leaseExpiresAt) {
      return (
        orm
          .update(discoveryRun)
          .set({ leaseExpiresAt })
          .where(sql`${discoveryRun.id} = ${id} AND ${discoveryRun.state} = 'running'`)
          .run().changes > 0
      );
    },
    progress(id, { jobsFound, jobsNew }) {
      orm
        .update(discoveryRun)
        .set({ jobsFound, jobsNew })
        .where(sql`${discoveryRun.id} = ${id} AND ${discoveryRun.state} = 'running'`)
        .run();
    },
    finish(id, f) {
      orm
        .update(discoveryRun)
        .set({
          state: f.state,
          finishedAt: f.finishedAt,
          jobsFound: f.jobsFound,
          jobsNew: f.jobsNew,
          perSource: f.perSource.slice(0, MAX_PER_SOURCE),
          errors: f.errors.slice(0, MAX_ERRORS),
        })
        .where(eq(discoveryRun.id, id))
        .run();
    },
    recoverExpired,
    running() {
      const r = runningRow();
      return r ? toSummary(r) : null;
    },
    latest() {
      const r = orm.select().from(discoveryRun).orderBy(desc(discoveryRun.startedAt)).limit(1).get();
      return r ? toSummary(r) : null;
    },
    lastStartedAt() {
      return orm.select({ s: discoveryRun.startedAt }).from(discoveryRun).orderBy(desc(discoveryRun.startedAt)).limit(1).get()?.s ?? null;
    },
    history(limit) {
      const n = Math.max(1, Math.min(100, Math.floor(limit)));
      return orm.select().from(discoveryRun).orderBy(desc(discoveryRun.startedAt), desc(discoveryRun.id)).limit(n).all().map(toSummary);
    },
  };
}
