/**
 * Application service (SYSTEM_DESIGN §3.2–3.3, M2-5): the `applications.*` flow around the tailoring
 * pipeline (M2-2), the apply orchestrator (M2-3), Gmail drafts (M2-4) and the tracker (M1-5).
 *
 * - `prepare(jobId)`: score → tailor → ground → render + ATS → cover letter → answers, then the draft,
 *   answers and generated files are stored in one transaction (`PreparedApplication`). One
 *   application per job; concurrent calls for a job share one run. A crash leaves the previous draft
 *   (or the `queued` row) intact and the next `prepare` starts over: nothing half-written is used.
 * - `saveDraft`: the user's edits; the resume is re-verified, re-rendered and ATS-checked.
 * - `fill` (with the apply orchestrator): `reserveFill` checks the daily soft cap and company cooldown
 *   (SECURITY §4.6) and reserves the slot in one synchronous step before any browser/Gmail work
 *   (B2-A03); a fill is refused while a prepare of the same job runs (B2-A02). `markFilled` /
 *   `createEmailDraft` / `markApplied` / `onUnconfirmed` are the orchestrator's hooks.
 * - Status is monotonic (B2-A01): once `Applied`, nothing returns the application to
 *   `prepared`/`filled`; a finishing prepare or save writes only if the status did not move meanwhile.
 * - `markApplied`: `Applied` in SQLite first (the source of truth), then the tracker row. A tracker
 *   failure (busy, Numbers, corrupt, not configured) keeps `Applied`; the sync service retries.
 *
 * Electron-free; every side effect is injected.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import {
  TRACKER_STATUSES,
  type Application,
  type ApplicationDraftEdits,
  type ApplicationListItem,
  type ApplicationStatus,
  type AtsReport,
  type Channel,
  type FillResult,
  type JobRecord,
  type PreparedApplication,
  type Profile,
  type Settings,
} from '../../shared/contracts';
import { applicationFormUrl, detectFillableAts } from '../apply/hosts';
import { resolveUploadArtifact, UploadRefusedError } from '../apply/artifacts';
import type { UnconfirmedReason } from '../apply/confirmation';
import type { FillContext } from '../apply/service';
import type { CreatedDraft, DraftInput } from '../gmail';
import { GmailError } from '../gmail/errors';
import { IpcHandlerError } from '../ipc/router';
import { isLlmError } from '../llm/errors';
import type { Logger } from '../log/logger';
import type { JobRepo } from '../repos';
import type { PrepareResult, TailoringService } from '../tailoring';
import { TailoringError } from '../tailoring';
import { trackerRowIdFor, type TrackerResult, type TrackerService } from '../tracker';
import type { AppendAppliedResult } from '../tracker/service';
import { displayFileName, pruneRevisions, writeRevision, type ArtifactFile } from './artifacts';
import { activityWindowStart, checkLimits } from './limits';
import type { ActivityRow, ApplicationRepo, NewArtifact, StoredDraft } from './repo';

export interface ApplicationServiceDeps {
  repo: ApplicationRepo;
  jobs: Pick<JobRepo, 'get'>;
  tailoring: Pick<TailoringService, 'prepare' | 'verify' | 'build'>;
  getProfile: () => Profile | Promise<Profile>;
  tracker: Pick<TrackerService, 'appendApplied'>;
  settings: { get(): Settings };
  /** Rozgar's generated-files directory (`userData/artifacts`). */
  artifactsDir: string;
  /** Gmail drafts for email applications (`GmailService.createDraft`); absent → refused. */
  gmail?: { createDraft(input: DraftInput): Promise<CreatedDraft> };
  /**
   * "Did you submit?" (SYSTEM_DESIGN §3.2): the fill ended without a detected confirmation. The
   * application stays `filled`; the user marks it with `applications.markApplied`.
   */
  notifyUnconfirmed?: (applicationId: number, reason: UnconfirmedReason) => void;
  /** Screening questions for a job (none are captured before fill in M2). */
  questionsFor?: (job: JobRecord) => readonly string[];
  log?: Logger;
  now?: () => Date;
}

export interface PendingConfirmation {
  applicationId: number;
  reason: UnconfirmedReason;
  at: string;
}

export interface ApplicationService {
  prepare(jobId: number): Promise<PreparedApplication>;
  get(applicationId: number): PreparedApplication;
  saveDraft(applicationId: number, edits: ApplicationDraftEdits): Promise<PreparedApplication>;
  list(statuses?: readonly ApplicationStatus[]): ApplicationListItem[];
  /** User or confirmation page: `Applied` in the DB, then the tracker row. Idempotent. */
  markApplied(applicationId: number): Promise<Application>;
  /** Writes the tracker row of an applied application (sync retries use this). */
  appendToTracker(applicationId: number): Promise<TrackerResult<AppendAppliedResult> | null>;
  /**
   * Throws (user-facing) when `jobId` is being prepared, or the daily soft cap or the company
   * cooldown (counting fills reserved right now) forbids filling it.
   */
  checkFillAllowed(jobId: number): void;
  /**
   * `checkFillAllowed` and, when the fill will automate (form or Gmail draft), a reservation of the
   * cap/cooldown slot, in one synchronous step (B2-A03). Call the returned release when the fill
   * ends: by then an automated action is recorded in the DB (`filled_at`), and a fill that failed
   * before acting leaves nothing behind.
   */
  reserveFill(jobId: number): () => void;
  /** The apply result with the application re-read (status after fill / draft). */
  afterFill(result: FillResult): FillResult;
  /** Hooks for `createApplyService`. */
  loadForFill(jobId: number): Promise<FillContext | null>;
  markFilled(applicationId: number): Application;
  createEmailDraft(ctx: FillContext): Promise<void>;
  onUnconfirmed(applicationId: number, reason: UnconfirmedReason): void;
  /**
   * The apply orchestrator watches this application's page although nothing was filled (its form
   * failed the structure check). Until it is re-prepared, filled or applied, an unconfirmed outcome
   * is listed even though the application is still `prepared`.
   */
  watchUnfilled(applicationId: number): void;
  /** Fills (and watched structure-check failures) that ended without a confirmation and are not marked applied yet. */
  pendingConfirmations(): PendingConfirmation[];
  /** "No, I did not submit": drops the entry; the application stays `filled` (B2-07). */
  dismissConfirmation(applicationId: number): void;
  /** Cancels prepares in flight (quit / wipe). */
  dispose(): void;
}

const SUBMITTED: ReadonlySet<ApplicationStatus> = new Set(TRACKER_STATUSES);
const EDITABLE: ReadonlySet<ApplicationStatus> = new Set(['prepared', 'filled']);

/** How a posting is delivered: a fillable ATS form, else email, else prepare-only. */
export function channelFor(job: Pick<JobRecord, 'url' | 'applyUrl' | 'applyEmail'>): Channel {
  const form = applicationFormUrl(job.applyUrl ?? job.url);
  if (form && detectFillableAts(form)) return 'ats_form';
  if (job.applyEmail) return 'email';
  return 'prepare_only';
}

/** True when `fill` will automate something (fill a form or create a draft) rather than open a link. */
function automates(channel: Channel, job: Pick<JobRecord, 'url' | 'applyUrl'>): boolean {
  if (channel === 'email') return true;
  if (channel !== 'ats_form') return false;
  const form = applicationFormUrl(job.applyUrl ?? job.url);
  return form !== null && detectFillableAts(form) !== null;
}

function notBuiltReport(detail: string): AtsReport {
  return { passed: false, pageCount: 0, checks: [{ name: 'compile', passed: false, detail: detail.slice(0, 2000) }] };
}

function userFacing(err: unknown, fallback: string, log?: Logger): never {
  if (err instanceof IpcHandlerError) throw err;
  if (err instanceof TailoringError) throw new IpcHandlerError(err.message);
  if (isLlmError(err)) throw new IpcHandlerError(err.message);
  if (err instanceof GmailError) throw new IpcHandlerError(err.message);
  log?.error(fallback, { error: err instanceof Error ? err.name : 'unknown' });
  throw new IpcHandlerError(fallback);
}

export function createApplicationService(deps: ApplicationServiceDeps): ApplicationService {
  const { repo } = deps;
  const log = deps.log?.child('applications');
  const now = deps.now ?? (() => new Date());
  const inFlight = new Map<number, Promise<PreparedApplication>>();
  const controllers = new Set<AbortController>();
  const pending = new Map<number, PendingConfirmation>();
  /** `prepared` applications whose page is watched after a failed structure check. */
  const watchedUnfilled = new Set<number>();
  const awaitsConfirmation = (app: Application | null | undefined): boolean =>
    !!app && (app.status === 'filled' || (app.status === 'prepared' && watchedUnfilled.has(app.id)));
  /** Automated fills running now, by application id (B2-A03): they count against the limits. */
  const reserved = new Map<number, { jobId: number; row: ActivityRow }>();
  let reservationSeq = 0;

  const jobOf = (jobId: number): JobRecord => {
    const job = deps.jobs.get(jobId);
    if (!job) throw new IpcHandlerError('That job no longer exists.');
    return job;
  };

  const personName = async (): Promise<string> => {
    const p = await deps.getProfile();
    return [p.contact.firstName, p.contact.lastName].filter(Boolean).join(' ');
  };

  function toPrepared(d: StoredDraft): PreparedApplication {
    if (!d.resume) throw new IpcHandlerError('This application has not been prepared yet.');
    const withReport = [...d.artifacts].reverse().find((a) => (a.kind === 'resume_pdf' || a.kind === 'resume_tex') && a.atsReport);
    return {
      application: d.application,
      resume: d.resume,
      groundingIssues: d.groundingIssues,
      atsReport: withReport?.atsReport ?? notBuiltReport('The resume was not built.'),
      coverLetter: d.coverLetter ?? '',
      answers: d.answers,
      artifacts: d.artifacts,
      missingSkills: d.missingSkills,
    };
  }

  function draftOf(id: number): StoredDraft {
    const d = repo.draft(id);
    if (!d) throw new IpcHandlerError('That application does not exist.');
    return d;
  }

  /** Files of a built resume (+ letter text): PDF only when it compiled and passed the ATS check. */
  async function resumeFiles(
    build: PrepareResult['build'],
    coverLetter: string,
  ): Promise<{ files: ArtifactFile[]; report: AtsReport }> {
    const name = await personName();
    const files: ArtifactFile[] = [];
    const r = build.result;
    const report = r.ok ? r.report : notBuiltReport(r.error.message);
    if (r.ok && r.report.passed) files.push({ kind: 'resume_pdf', name: displayFileName(name, 'Resume', 'pdf'), data: r.pdf, atsReport: r.report });
    files.push({ kind: 'resume_tex', name: 'resume.tex', data: r.tex, atsReport: report });
    if (coverLetter.trim() !== '') files.push({ kind: 'cover_letter_txt', name: displayFileName(name, 'Cover Letter', 'txt'), data: coverLetter });
    return { files, report };
  }

  function storeFiles(applicationId: number, files: readonly ArtifactFile[]): NewArtifact[] {
    return writeRevision(deps.artifactsDir, applicationId, files);
  }

  /** Removes revisions that were written but not stored (a discarded write). */
  function keepStoredFiles(applicationId: number): void {
    const d = repo.draft(applicationId);
    pruneRevisions(deps.artifactsDir, applicationId, d ? d.artifacts.map((a) => a.path) : []);
  }

  function limitsCheck(jobId: number): { app: Application; company: { companyId: number; nameKey: string } | null } | null {
    if (inFlight.has(jobId)) throw new IpcHandlerError('This application is being prepared. Try again when it is done.');
    const app = repo.getByJob(jobId);
    if (!app) return null; // apply reports "Prepare this application first."
    const job = deps.jobs.get(jobId);
    if (!job || !automates(app.channel, job) || !EDITABLE.has(app.status)) return null;
    const s = deps.settings.get().discovery;
    const limits = { dailySoftCap: s.dailySoftCap, companyCooldownDays: s.companyCooldownDays };
    const t = now();
    const company = repo.companyOf(app.id);
    const verdict = checkLimits({
      applicationId: app.id,
      company,
      activity: [...repo.activitySince(activityWindowStart(t, limits).toISOString()), ...[...reserved.values()].map((r) => r.row)],
      settings: limits,
      now: t,
    });
    if (!verdict.ok) {
      log?.info('fill refused by limits', { applicationId: app.id, reason: verdict.reason });
      throw new IpcHandlerError(verdict.message);
    }
    return { app, company };
  }

  async function runPrepare(jobId: number): Promise<PreparedApplication> {
    const job = jobOf(jobId);
    const existing = repo.getByJob(jobId);
    if (existing && SUBMITTED.has(existing.status)) throw new IpcHandlerError('You already applied to this job.');
    const channel = channelFor(job);
    const app = repo.ensureForJob(jobId, channel);
    if (app.channel !== channel) repo.setChannel(app.id, channel);
    // Compare-and-set target: the finishing write must find the status this prepare started from.
    const startStatus = app.status;

    const controller = new AbortController();
    controllers.add(controller);
    let result: PrepareResult;
    try {
      result = await deps.tailoring.prepare(job, { signal: controller.signal, questions: deps.questionsFor?.(job) ?? [] });
    } catch (err) {
      log?.warn('prepare failed', { jobId, applicationId: app.id, error: err instanceof Error ? err.name : 'unknown' });
      return userFacing(err, 'The application could not be prepared.', log);
    } finally {
      controllers.delete(controller);
    }
    if (controller.signal.aborted) throw new IpcHandlerError('Preparing was cancelled.');

    const letter = result.coverLetter.text;
    const { files } = await resumeFiles(result.build, letter);
    const artifacts = storeFiles(app.id, files);
    const written = repo.writeDraft(app.id, {
      resume: result.resume,
      groundingIssues: [...result.groundingIssues, ...result.coverLetter.issues, ...result.answers.issues].slice(0, 500),
      missingSkills: result.missingSkills.slice(0, 200),
      coverLetter: letter,
      answers: result.answers.answers.map((a) => ({ question: a.question, answer: a.answer, origin: a.origin })),
      artifacts,
      status: 'prepared',
      preparedAt: now().toISOString(),
      expectStatus: startStatus,
    });
    if (!written) {
      // The application moved on (submitted or filled) while this prepare ran: keep the stored draft.
      keepStoredFiles(app.id);
      const cur = repo.get(app.id);
      log?.info('prepare result discarded', { applicationId: app.id, from: startStatus, now: cur?.status ?? 'missing' });
      if (cur && SUBMITTED.has(cur.status)) throw new IpcHandlerError('You already applied to this job.');
      throw new IpcHandlerError('This application changed while it was being prepared. Prepare it again.');
    }
    pruneRevisions(deps.artifactsDir, app.id, artifacts.map((a) => a.path));
    pending.delete(app.id);
    watchedUnfilled.delete(app.id);
    log?.info('prepared', { applicationId: app.id, jobId, channel, pdf: artifacts.some((a) => a.kind === 'resume_pdf') });
    return toPrepared(draftOf(app.id));
  }

  async function appendToTracker(applicationId: number): Promise<TrackerResult<AppendAppliedResult> | null> {
    const app = repo.get(applicationId);
    if (!app || !SUBMITTED.has(app.status)) return null;
    const job = deps.jobs.get(app.jobId);
    if (!job) return null;
    const rozgarId = trackerRowIdFor(app.id);
    const res = await deps.tracker.appendApplied({
      rozgarId,
      appliedAt: app.appliedAt ?? now().toISOString(),
      company: job.companyName,
      position: job.title,
      jobLink: job.applyUrl ?? job.url,
      jobDescription: job.description,
    });
    if (res.ok) {
      if (app.trackerRowId !== rozgarId) repo.setTrackerRowId(app.id, rozgarId);
    } else {
      log?.warn('tracker append pending', { applicationId, reason: res.reason });
    }
    return res;
  }

  return {
    prepare(jobId) {
      const running = inFlight.get(jobId);
      if (running) return running;
      if ([...reserved.values()].some((r) => r.jobId === jobId)) {
        return Promise.reject(new IpcHandlerError('Rozgar is filling this application. Try again when it is done.'));
      }
      const run = runPrepare(jobId).finally(() => inFlight.delete(jobId));
      inFlight.set(jobId, run);
      return run;
    },

    get(applicationId) {
      return toPrepared(draftOf(applicationId));
    },

    async saveDraft(applicationId, edits) {
      const d = draftOf(applicationId);
      if (!EDITABLE.has(d.application.status) || !d.resume) {
        throw new IpcHandlerError(d.resume ? 'This application was already submitted.' : 'Prepare this application first.');
      }
      if (inFlight.has(d.application.jobId)) throw new IpcHandlerError('This application is being prepared. Try again when it is done.');
      try {
        let resume = d.resume;
        let issues = d.groundingIssues;
        const letter = edits.coverLetter ?? d.coverLetter ?? '';
        let artifacts: NewArtifact[] | undefined;
        if (edits.resume) {
          if (edits.resume.jobId !== d.application.jobId) throw new IpcHandlerError('The resume belongs to another job.');
          const verified = deps.tailoring.verify(edits.resume);
          const built = await deps.tailoring.build(verified.resume);
          resume = built.resume;
          issues = verified.issues;
          const { files } = await resumeFiles(built, letter);
          artifacts = storeFiles(applicationId, files);
        } else if (edits.coverLetter !== undefined) {
          // Keep the resume files; replace only the letter text.
          const name = await personName();
          const kept = d.artifacts.filter((a) => a.kind !== 'cover_letter_txt');
          const letterFiles = letter.trim() === '' ? [] : storeFiles(applicationId, [{ kind: 'cover_letter_txt', name: displayFileName(name, 'Cover Letter', 'txt'), data: letter }]);
          artifacts = [...kept.map((a) => ({ kind: a.kind, path: a.path, sha256: a.sha256, atsReport: a.atsReport })), ...letterFiles];
        }
        const written = repo.writeDraft(applicationId, {
          expectStatus: d.application.status,
          resume,
          groundingIssues: issues,
          missingSkills: d.missingSkills,
          coverLetter: letter,
          ...(artifacts ? { artifacts } : {}),
          // New files: the form must be filled again with them.
          ...(artifacts && d.application.status === 'filled' ? { status: 'prepared' as const } : {}),
        });
        if (!written) {
          if (artifacts) keepStoredFiles(applicationId);
          const cur = repo.get(applicationId);
          throw new IpcHandlerError(
            cur && SUBMITTED.has(cur.status) ? 'This application was already submitted.' : 'This application changed meanwhile. Reopen it and try again.',
          );
        }
        if (edits.answers && edits.answers.length > 0) repo.editAnswers(applicationId, edits.answers);
        if (artifacts) pruneRevisions(deps.artifactsDir, applicationId, artifacts.map((a) => a.path));
        return toPrepared(draftOf(applicationId));
      } catch (err) {
        return userFacing(err, 'The changes could not be saved.', log);
      }
    },

    list(statuses) {
      return repo.list(statuses);
    },

    async markApplied(applicationId) {
      const app = repo.get(applicationId);
      if (!app) throw new IpcHandlerError('That application does not exist.');
      if (app.status === 'queued') throw new IpcHandlerError('Prepare this application first.');
      if (!SUBMITTED.has(app.status)) {
        repo.markApplied(applicationId, now().toISOString());
        log?.info('applied', { applicationId });
      }
      pending.delete(applicationId);
      watchedUnfilled.delete(applicationId);
      const current = repo.get(applicationId)!;
      if (current.trackerRowId === null) {
        try {
          await appendToTracker(applicationId);
        } catch (err) {
          // The tracker never throws by contract; SQLite stays the source of truth either way.
          log?.warn('tracker append failed', { applicationId, error: err instanceof Error ? err.name : 'unknown' });
        }
      }
      return repo.get(applicationId)!;
    },

    appendToTracker,

    checkFillAllowed(jobId) {
      limitsCheck(jobId);
    },

    reserveFill(jobId) {
      // Synchronous from the check to the reservation: no other fill can interleave (B2-A03).
      const ok = limitsCheck(jobId);
      if (!ok || reserved.has(ok.app.id)) return () => undefined;
      const id = ok.app.id;
      const token = ++reservationSeq;
      reserved.set(id, {
        jobId,
        row: {
          applicationId: id,
          companyId: ok.company?.companyId ?? -token,
          companyNameKey: ok.company?.nameKey ?? `reserved:${token}`,
          filledAt: now().toISOString(),
          appliedAt: null,
        },
      });
      let released = false;
      return () => {
        if (released) return;
        released = true;
        reserved.delete(id);
      };
    },

    afterFill(result) {
      return { ...result, application: repo.get(result.application.id) ?? result.application };
    },

    async loadForFill(jobId) {
      const app = repo.getByJob(jobId);
      if (!app) return null;
      const d = repo.draft(app.id);
      const job = deps.jobs.get(jobId);
      if (!d || !job) return null;
      return {
        application: d.application,
        job: { url: job.url, applyUrl: job.applyUrl, applyEmail: job.applyEmail, atsType: job.atsType, companyName: job.companyName, title: job.title },
        profile: await deps.getProfile(),
        answers: d.answers,
        artifacts: d.artifacts,
        coverLetter: d.coverLetter && d.coverLetter.trim() !== '' ? d.coverLetter : null,
      };
    },

    markFilled(applicationId) {
      repo.markFilled(applicationId, now().toISOString(), 'filled');
      // A new fill replaces an older unanswered "Did you submit?".
      pending.delete(applicationId);
      watchedUnfilled.delete(applicationId);
      return repo.get(applicationId)!;
    },

    async createEmailDraft(ctx) {
      if (!deps.gmail) throw new IpcHandlerError('Connect Gmail in Settings to create email applications.');
      const to = ctx.job.applyEmail;
      if (!to) throw new IpcHandlerError('This posting has no email address to apply to.');
      let resumePath: string | null;
      try {
        resumePath = resolveUploadArtifact(ctx.artifacts, ctx.application.id, 'resume_pdf', deps.artifactsDir);
      } catch (e) {
        if (e instanceof UploadRefusedError) throw new IpcHandlerError(e.message);
        throw e;
      }
      if (!resumePath) throw new IpcHandlerError('No generated resume for this application; re-run Prepare.');
      const name = await personName();
      const subject = `Application: ${ctx.job.title}${name ? ` (${name})` : ''}`.slice(0, 250);
      const body = ctx.coverLetter ?? `Dear Hiring Manager,\n\nPlease find my resume attached for the ${ctx.job.title} position.\n\nSincerely,\n${name}`;
      try {
        await deps.gmail.createDraft({
          to,
          subject,
          body,
          attachment: { filename: basename(resumePath), data: readFileSync(resumePath) },
        });
      } catch (err) {
        return userFacing(err, 'The Gmail draft could not be created.', log);
      }
      repo.markFilled(ctx.application.id, now().toISOString(), 'filled');
      log?.info('gmail draft created', { applicationId: ctx.application.id });
    },

    onUnconfirmed(applicationId, reason) {
      const app = repo.get(applicationId);
      if (!app || SUBMITTED.has(app.status)) return;
      pending.set(applicationId, { applicationId, reason, at: now().toISOString() });
      log?.info('awaiting submit confirmation', { applicationId, reason });
      try {
        deps.notifyUnconfirmed?.(applicationId, reason);
      } catch {
        // Notification is best effort; the application stays `filled` and listed.
      }
    },

    watchUnfilled(applicationId) {
      const app = repo.get(applicationId);
      if (!app || app.status !== 'prepared') return;
      watchedUnfilled.add(applicationId);
      // A new watch replaces an older unanswered "Did you submit?".
      pending.delete(applicationId);
    },

    pendingConfirmations() {
      for (const id of [...pending.keys()]) {
        if (!awaitsConfirmation(repo.get(id))) pending.delete(id);
      }
      return [...pending.values()];
    },

    dismissConfirmation(applicationId) {
      if (!repo.get(applicationId)) throw new IpcHandlerError('That application does not exist.');
      if (pending.delete(applicationId)) log?.info('submit confirmation dismissed', { applicationId });
    },

    dispose() {
      for (const c of controllers) c.abort();
      controllers.clear();
    },
  };
}
