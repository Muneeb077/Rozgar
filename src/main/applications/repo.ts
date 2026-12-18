/**
 * Application repository (SYSTEM_DESIGN §4 APPLICATION, ARTIFACT, ANSWER). One application per job
 * (`application_job_uq`). Draft writes (resume, issues, letter, answers, artifacts, status) happen in
 * one transaction, so a crash leaves either the old draft or the new one, never a mix.
 */
import { and, desc, eq, gte, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm';
import {
  TRACKER_STATUSES,
  type Application,
  type ApplicationListItem,
  type ApplicationStatus,
  type Artifact,
  type ArtifactKind,
  type ApplicationGroundingIssue,
  type AtsReport,
  type Channel,
  type DraftSentence,
  type GroundingIssue,
  type GroundingIssueArea,
  type ScreeningAnswer,
  type TailoredResume,
} from '../../shared/contracts';
import { createAnswerCodec } from '../db/answer-crypto';
import type { RozgarOrm } from '../db/client';
import type { FieldCipher } from '../db/field-crypto';
import { answer, application, artifact, company, job } from '../db/schema';

export interface StoredDraft {
  application: Application;
  resume: TailoredResume | null;
  /** M3-0c: with their area (issues stored before migration 0007 read as `resume`). */
  groundingIssues: ApplicationGroundingIssue[];
  missingSkills: string[];
  coverLetter: string | null;
  /** M3-0c: the kept AI body sentences of the letter with their citations. */
  letterSentences: DraftSentence[];
  answers: ScreeningAnswer[];
  artifacts: Artifact[];
  filledAt: string | null;
}

export interface NewArtifact {
  kind: ArtifactKind;
  path: string;
  sha256: string;
  atsReport: AtsReport | null;
}

export interface DraftWrite {
  resume: TailoredResume;
  groundingIssues: readonly ApplicationGroundingIssue[];
  missingSkills: readonly string[];
  coverLetter: string;
  /** M3-0c: replaces the letter's citations when given (`[]` = the letter is the user's text). */
  letterSentences?: readonly DraftSentence[];
  /** Replaces every answer when given (`sentences`: the citations of an `ai_draft` answer). */
  answers?: readonly { question: string; answer: string; origin: ScreeningAnswer['origin']; sentences?: readonly DraftSentence[] }[];
  /** Replaces every artifact when given. */
  artifacts?: readonly NewArtifact[];
  /** Edits of single answers (text only, marked `origin: 'user'`, citations cleared), in the same transaction. */
  answerEdits?: readonly { id: number; answer: string }[];
  /** New status (prepare: `prepared`). */
  status?: ApplicationStatus;
  preparedAt?: string;
  /**
   * Compare-and-set (B2-A01): write only while the stored status is still this one. A finishing
   * re-prepare must not undo a submission (`Applied`) or a fill that happened meanwhile.
   */
  expectStatus?: ApplicationStatus;
}

/** For the daily soft cap / company cooldown (SECURITY §4.6). */
export interface ActivityRow {
  applicationId: number;
  companyId: number;
  companyNameKey: string;
  filledAt: string | null;
  appliedAt: string | null;
}

export interface ApplicationRepo {
  get(id: number): Application | null;
  getByJob(jobId: number): Application | null;
  /** Creates the `queued` row for a job, or returns the existing one (one application per job). */
  ensureForJob(jobId: number, channel: Channel): Application;
  draft(id: number): StoredDraft | null;
  /**
   * False (nothing written) when `expectStatus` no longer matches, or the write would move a
   * submitted application (`Applied` or later) back to `prepared`/`filled` (status is monotonic).
   * A write is a new draft revision: `revision` + 1 and the approval cleared (M3-0b).
   */
  writeDraft(id: number, draft: DraftWrite): boolean;
  /**
   * Updates only the given answers' text, marking them `origin: 'user'` and clearing their citations
   * (M3-0c). Unknown ids are ignored.
   * Also a new revision (approval cleared).
   */
  editAnswers(id: number, edits: readonly { id: number; answer: string }[]): void;
  /**
   * Approval gate (M3-0b): records `revision` as approved when it is still the current revision and
   * the application is `prepared`/`filled` with a draft. Returns the stored application, or null
   * when nothing was recorded.
   */
  approve(id: number, revision: number): Application | null;
  setChannel(id: number, channel: Channel): void;
  setStatus(id: number, status: ApplicationStatus): void;
  /** Sets `filled_at` once (first automation action) and the status; never un-submits (B2-A01). */
  markFilled(id: number, at: string, status: ApplicationStatus): void;
  /** `Applied` + `applied_at` (kept if already set); the job leaves the review queue. */
  markApplied(id: number, at: string): void;
  setTrackerRowId(id: number, rowId: string): void;
  /**
   * Deletes an application the user has not submitted (`queued`/`prepared`/`filled`), with its
   * answers, artifact rows and captured questions (FK cascade). Returns false (nothing deleted) when
   * it does not exist or was submitted meanwhile. The job keeps its review state.
   */
  remove(id: number): boolean;
  list(statuses?: readonly ApplicationStatus[]): ApplicationListItem[];
  /** Applied (or later) applications whose tracker row has not been written yet. */
  pendingTrackerAppends(): Application[];
  /** Applications with a tracker row: `RZ-<id>` → id/status. */
  withTrackerRows(): Array<{ id: number; trackerRowId: string; status: ApplicationStatus }>;
  /** Activity (filled or applied) at or after `since`, plus every activity at `companyId` / its name. */
  activitySince(since: string): ActivityRow[];
  /** The company id and name key of an application's job. */
  companyOf(id: number): { companyId: number; nameKey: string } | null;
}

type AppRow = typeof application.$inferSelect;

function toApplication(r: AppRow): Application {
  return {
    id: r.id,
    jobId: r.jobId,
    channel: r.channel,
    status: r.status,
    preparedAt: r.preparedAt,
    appliedAt: r.appliedAt,
    trackerRowId: r.trackerRowId,
    revision: r.revision,
    approvedRevision: r.approvedRevision,
  };
}

const nowIso = () => new Date().toISOString();

const AREAS: ReadonlySet<string> = new Set<GroundingIssueArea>(['resume', 'letter', 'answers']);

/** Stored issues with their area; one stored before migration 0007 has none and reads as `resume`. */
function withArea(issues: readonly (GroundingIssue & { area?: unknown })[]): ApplicationGroundingIssue[] {
  return issues.map((i) => ({ ...i, area: typeof i.area === 'string' && AREAS.has(i.area) ? (i.area as GroundingIssueArea) : 'resume' }));
}

/** `Applied` and later: submitted by the user; status never goes back (B2-A01). */
const SUBMITTED: ReadonlySet<ApplicationStatus> = new Set(TRACKER_STATUSES);

/**
 * `cipher`: the Profile's field cipher; answer text and citations are field-encrypted (B4-X01,
 * `db/answer-crypto.ts`).
 */
export function createApplicationRepo(orm: RozgarOrm, cipher: FieldCipher): ApplicationRepo {
  const codec = createAnswerCodec(cipher);
  const row = (id: number) => orm.select().from(application).where(eq(application.id, id)).get();

  const answersOf = (id: number): ScreeningAnswer[] =>
    orm
      .select()
      .from(answer)
      .where(eq(answer.applicationId, id))
      .orderBy(answer.id)
      .all()
      .map((a) => {
        const sentences = a.origin === 'ai_draft' ? codec.openSentences(a.applicationId, a.sentences) : null;
        return {
          id: a.id,
          applicationId: a.applicationId,
          question: a.question,
          answer: codec.openAnswer(a.applicationId, a.answer),
          origin: a.origin,
          ...(sentences ? { sentences } : {}),
        };
      });

  const artifactsOf = (id: number): Artifact[] =>
    orm
      .select()
      .from(artifact)
      .where(eq(artifact.applicationId, id))
      .orderBy(artifact.id)
      .all()
      .map((a) => ({ id: a.id, applicationId: a.applicationId, kind: a.kind, path: a.path, sha256: a.sha256, atsReport: a.atsReport ?? null }));

  const applyAnswerEdits = (id: number, edits: readonly { id: number; answer: string }[]) => {
    for (const e of edits) {
      orm
        .update(answer)
        .set({ answer: codec.sealAnswer(id, e.answer), origin: 'user', sentences: null })
        .where(and(eq(answer.id, e.id), eq(answer.applicationId, id)))
        .run();
    }
  };

  const touch = (id: number, set: Partial<typeof application.$inferInsert>) =>
    orm
      .update(application)
      .set({ ...set, updatedAt: nowIso() })
      .where(eq(application.id, id))
      .run();

  return {
    get(id) {
      const r = row(id);
      return r ? toApplication(r) : null;
    },

    getByJob(jobId) {
      const r = orm.select().from(application).where(eq(application.jobId, jobId)).get();
      return r ? toApplication(r) : null;
    },

    ensureForJob(jobId, channel) {
      return orm.transaction(() => {
        const existing = orm.select().from(application).where(eq(application.jobId, jobId)).get();
        if (existing) return toApplication(existing);
        const inserted = orm.insert(application).values({ jobId, channel, status: 'queued' }).returning().get();
        return toApplication(inserted);
      });
    },

    draft(id) {
      const r = row(id);
      if (!r) return null;
      return {
        application: toApplication(r),
        resume: r.tailoredResume ?? null,
        groundingIssues: withArea(r.groundingIssues),
        missingSkills: r.missingSkills,
        coverLetter: r.coverLetter,
        letterSentences: r.letterSentences,
        answers: answersOf(id),
        artifacts: artifactsOf(id),
        filledAt: r.filledAt,
      };
    },

    writeDraft(id, d) {
      return orm.transaction(() => {
        const cur = row(id);
        if (!cur) return false;
        if (d.expectStatus !== undefined && cur.status !== d.expectStatus) return false;
        if (d.status && SUBMITTED.has(cur.status) && !SUBMITTED.has(d.status)) return false;
        touch(id, {
          // A new revision of the draft; the user must review and approve it again.
          revision: cur.revision + 1,
          approvedRevision: null,
          tailoredResume: d.resume,
          groundingIssues: [...d.groundingIssues],
          missingSkills: [...d.missingSkills],
          coverLetter: d.coverLetter,
          ...(d.letterSentences ? { letterSentences: [...d.letterSentences] } : {}),
          ...(d.status ? { status: d.status } : {}),
          ...(d.preparedAt ? { preparedAt: d.preparedAt } : {}),
        });
        if (d.answers) {
          orm.delete(answer).where(eq(answer.applicationId, id)).run();
          if (d.answers.length > 0) {
            orm
              .insert(answer)
              .values(
                d.answers.map((a) => ({
                  applicationId: id,
                  question: a.question,
                  answer: codec.sealAnswer(id, a.answer),
                  origin: a.origin,
                  sentences: a.origin === 'ai_draft' ? codec.sealSentences(id, a.sentences) : null,
                })),
              )
              .run();
          }
        }
        if (d.artifacts) {
          orm.delete(artifact).where(eq(artifact.applicationId, id)).run();
          if (d.artifacts.length > 0) {
            orm
              .insert(artifact)
              .values(d.artifacts.map((a) => ({ applicationId: id, kind: a.kind, path: a.path, sha256: a.sha256, atsReport: a.atsReport })))
              .run();
          }
        }
        if (d.answerEdits) applyAnswerEdits(id, d.answerEdits);
        return true;
      });
    },

    editAnswers(id, edits) {
      orm.transaction(() => {
        const cur = row(id);
        if (!cur) return;
        applyAnswerEdits(id, edits);
        touch(id, { revision: cur.revision + 1, approvedRevision: null });
      });
    },

    approve(id, revision) {
      return orm.transaction(() => {
        const cur = row(id);
        if (!cur || cur.revision !== revision || cur.tailoredResume === null) return null;
        if (cur.status !== 'prepared' && cur.status !== 'filled') return null;
        // Approving is the user's latest change (B4-A01): `updated_at` moves, so artifact retention,
        // which keeps files "not older than the limit since the last change", keeps the approved PDFs.
        touch(id, { approvedRevision: revision });
        return toApplication(row(id)!);
      });
    },

    setChannel(id, channel) {
      touch(id, { channel });
    },

    setStatus(id, status) {
      touch(id, { status });
    },

    markFilled(id, at, status) {
      orm.transaction(() => {
        const r = row(id);
        if (!r) return;
        if (SUBMITTED.has(r.status) && !SUBMITTED.has(status)) return;
        touch(id, { status, ...(r.filledAt ? {} : { filledAt: at }) });
      });
    },

    markApplied(id, at) {
      orm.transaction(() => {
        const r = row(id);
        if (!r) return;
        touch(id, { status: 'Applied', appliedAt: r.appliedAt ?? at });
        orm.update(job).set({ reviewState: 'applied' }).where(eq(job.id, r.jobId)).run();
      });
    },

    setTrackerRowId(id, rowId) {
      touch(id, { trackerRowId: rowId });
    },

    remove(id) {
      return orm.transaction(() => {
        const r = row(id);
        if (!r || SUBMITTED.has(r.status) || r.trackerRowId !== null) return false;
        orm.delete(application).where(eq(application.id, id)).run();
        return true;
      });
    },

    list(statuses) {
      const base = orm
        .select({ app: application, jobTitle: job.title, companyName: company.name, jobUrl: job.url })
        .from(application)
        .innerJoin(job, eq(job.id, application.jobId))
        .innerJoin(company, eq(company.id, job.companyId));
      const rows = (statuses && statuses.length > 0 ? base.where(inArray(application.status, [...statuses])) : base)
        .orderBy(desc(application.updatedAt), desc(application.id))
        .all();
      return rows.map((r) => ({ application: toApplication(r.app), jobTitle: r.jobTitle, companyName: r.companyName, jobUrl: r.jobUrl }));
    },

    pendingTrackerAppends() {
      return orm
        .select()
        .from(application)
        .where(and(isNull(application.trackerRowId), inArray(application.status, [...TRACKER_STATUSES])))
        .orderBy(application.id)
        .all()
        .map(toApplication);
    },

    withTrackerRows() {
      return orm
        .select({ id: application.id, trackerRowId: application.trackerRowId, status: application.status })
        .from(application)
        .where(isNotNull(application.trackerRowId))
        .all()
        .map((r) => ({ id: r.id, trackerRowId: r.trackerRowId!, status: r.status }));
    },

    activitySince(since) {
      return orm
        .select({
          applicationId: application.id,
          companyId: job.companyId,
          companyNameKey: company.nameKey,
          filledAt: application.filledAt,
          appliedAt: application.appliedAt,
        })
        .from(application)
        .innerJoin(job, eq(job.id, application.jobId))
        .innerJoin(company, eq(company.id, job.companyId))
        .where(and(or(gte(application.filledAt, since), gte(application.appliedAt, since)), ne(application.status, 'queued')))
        .all();
    },

    companyOf(id) {
      const r = orm
        .select({ companyId: job.companyId, nameKey: company.nameKey })
        .from(application)
        .innerJoin(job, eq(job.id, application.jobId))
        .innerJoin(company, eq(company.id, job.companyId))
        .where(eq(application.id, id))
        .get();
      return r ?? null;
    },
  };
}
