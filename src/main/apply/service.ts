/**
 * Apply orchestrator (SYSTEM_DESIGN §2, §3.2–3.3): `applications.fill(jobId)`.
 *
 * - Greenhouse / Lever / Ashby posting on an allow-listed host → open the form in the Rozgar browser,
 *   check its structure, fill it, attach the generated resume, **stop**, then watch for the ATS
 *   confirmation after the user submits → `markApplied`; otherwise `onUnconfirmed` ("Did you submit?").
 * - Email application → `createEmailDraft` (Gmail draft, wired by M2-5); nothing is sent.
 * - Anything else (Workday, LinkedIn, Indeed, company sites) → prepare-only: the link opens in the
 *   system browser through `app.openExternal`'s opener; nothing is filled.
 *
 * Electron-free: every side effect is injected (M2-5 wires it in `src/main/index.ts`).
 */
import type {
  Application,
  Artifact,
  FillResult,
  JobRecord,
  Profile,
  ScreeningAnswer,
} from '../../shared/contracts';
import { IpcHandlerError } from '../ipc/router';
import type { Logger } from '../log/logger';
import { ADAPTERS } from './adapters';
import { resolveUploadArtifact, UploadRefusedError } from './artifacts';
import { BrowserUnavailableError, type BrowserHost } from './browser';
import { watchForConfirmation, type UnconfirmedReason } from './confirmation';
import { DEFAULT_FILL_TIMINGS, fillApplicationForm, summarizeReport, type FillReport, type FillTimings } from './fill';
import { applicationFormUrl, detectFillableAts, isPrepareOnlyAts } from './hosts';
import type { AnswerCandidate } from './matcher';

/** Everything `fill` needs about one prepared application (M2-5 loads it from the repos). */
export interface FillContext {
  application: Application;
  job: Pick<JobRecord, 'url' | 'applyUrl' | 'applyEmail' | 'atsType' | 'companyName' | 'title'>;
  profile: Profile;
  answers: readonly ScreeningAnswer[];
  artifacts: readonly Artifact[];
  coverLetter: string | null;
}

export interface ApplyServiceDeps {
  loadForFill(jobId: number): FillContext | null | Promise<FillContext | null>;
  /** Persists `status = 'filled'` and returns the updated application. */
  markFilled(applicationId: number): Application | Promise<Application>;
  /** The ATS confirmation was seen after the user submitted: `applications.markApplied` logic (DB + tracker). */
  markApplied(applicationId: number): unknown;
  /** Fill finished but no confirmation was seen: the UI asks "Did you submit?". */
  onUnconfirmed(applicationId: number, reason: UnconfirmedReason): void;
  /**
   * The page is watched although nothing was filled (the form-structure check failed): the user may
   * fill and submit it by hand, so its `onUnconfirmed` must still be asked about while the
   * application stays `prepared`.
   */
  onWatchUnfilled?(applicationId: number): void;
  /** `app.openExternal`'s opener (https only, rate-limited, confirm for unknown hosts). */
  openExternal(url: string): Promise<{ opened: boolean }>;
  /** Gmail draft for email applications (§3.3). Absent → email applications are refused. */
  createEmailDraft?(ctx: FillContext): Promise<void>;
  browser: BrowserHost;
  /** Rozgar's generated-files directory; uploads must resolve inside it. */
  artifactsDir: string;
  log?: Logger;
  timings?: Partial<FillTimings>;
  confirmation?: { pollMs?: number; timeoutMs?: number };
}

export interface ApplyService {
  fill(jobId: number): Promise<FillResult>;
  /** Last fill report per application (for diagnostics / the UI's "left blank" list). */
  lastReport(applicationId: number): FillReport | null;
  /** Stops watchers and closes the browser. */
  dispose(): Promise<void>;
}

const FILLABLE_STATUSES: ReadonlySet<Application['status']> = new Set(['prepared', 'filled']);

export function createApplyService(deps: ApplyServiceDeps): ApplyService {
  const timings: FillTimings = { ...DEFAULT_FILL_TIMINGS, ...deps.timings };
  const reports = new Map<number, FillReport>();
  const watchers = new Map<number, () => void>();
  let busy = false;
  const log = deps.log?.child('apply');

  const prepareOnly = async (ctx: FillContext, url: string, why: string): Promise<FillResult> => {
    const { opened } = await deps.openExternal(url);
    return {
      application: ctx.application,
      outcome: 'prepare_only',
      detail: opened ? `${why} The job link is open in your browser; your files are ready in Rozgar.` : `${why} Opening the link was cancelled.`,
    };
  };

  const watch = (ctx: FillContext, page: Parameters<typeof watchForConfirmation>[0], adapter: (typeof ADAPTERS)[keyof typeof ADAPTERS]) => {
    const id = ctx.application.id;
    watchers.get(id)?.();
    const stop = watchForConfirmation(page, adapter, {
      ...deps.confirmation,
      onConfirmed: async () => {
        watchers.delete(id);
        log?.info('confirmation detected', { applicationId: id, ats: adapter.id });
        await deps.markApplied(id);
      },
      onUnconfirmed: (reason) => {
        watchers.delete(id);
        log?.info('no confirmation', { applicationId: id, reason });
        deps.onUnconfirmed(id, reason);
      },
    });
    watchers.set(id, stop);
  };

  return {
    async fill(jobId) {
      const ctx = await deps.loadForFill(jobId);
      if (!ctx) throw new IpcHandlerError('Prepare this application first.');
      const app = ctx.application;
      if (!FILLABLE_STATUSES.has(app.status)) {
        throw new IpcHandlerError(app.status === 'queued' ? 'Prepare this application first.' : 'This application was already submitted.');
      }

      if (app.channel === 'email') {
        if (!deps.createEmailDraft) throw new IpcHandlerError('Email applications are not available yet.');
        // Serialized like browser fills (B2-A03): one automated action at a time.
        if (busy) throw new IpcHandlerError('Rozgar is already filling an application. Finish that one first.');
        busy = true;
        try {
          await deps.createEmailDraft(ctx);
        } finally {
          busy = false;
        }
        return { application: app, outcome: 'gmail_draft_created', detail: 'A Gmail draft is ready. Review and send it from Gmail.' };
      }

      const url = ctx.job.applyUrl ?? ctx.job.url;
      // M5-2: SmartRecruiters / Workable / Recruitee / Workday jobs never reach the form filler.
      if (isPrepareOnlyAts(ctx.job.atsType)) return prepareOnly(ctx, url, 'Rozgar only fills Greenhouse, Lever and Ashby forms.');
      const formUrl = app.channel === 'ats_form' ? applicationFormUrl(url) : null;
      const ats = formUrl ? detectFillableAts(formUrl) : null;
      if (!formUrl || !ats) return prepareOnly(ctx, url, 'Rozgar only fills Greenhouse, Lever and Ashby forms.');

      let resumePath: string | null;
      let coverLetterPath: string | null;
      try {
        resumePath = resolveUploadArtifact(ctx.artifacts, app.id, 'resume_pdf', deps.artifactsDir);
        coverLetterPath = resolveUploadArtifact(ctx.artifacts, app.id, 'cover_letter_pdf', deps.artifactsDir);
      } catch (e) {
        if (e instanceof UploadRefusedError) throw new IpcHandlerError(e.message);
        throw e;
      }
      if (!resumePath) throw new IpcHandlerError('No generated resume for this application; re-run Prepare.');

      if (busy) throw new IpcHandlerError('Rozgar is already filling a form. Finish that one first.');
      busy = true;
      try {
        let page;
        try {
          page = await deps.browser.openPage(formUrl);
        } catch (e) {
          if (e instanceof BrowserUnavailableError) throw new IpcHandlerError(e.message);
          throw new IpcHandlerError('The application page could not be opened.');
        }
        const adapter = ADAPTERS[ats];
        // Redirects (e.g. boards.greenhouse.io → a company site) end prepare-only, in the same tab.
        if (detectFillableAts(page.url()) !== ats) {
          return { application: app, outcome: 'prepare_only', detail: 'The posting moved to a site Rozgar does not fill. The page is open for you.' };
        }
        const savedAnswers = ctx.profile.savedAnswers;
        const answers: AnswerCandidate[] = [
          ...ctx.answers.map((a) => ({ question: a.question, answer: a.answer })),
          ...savedAnswers,
        ];
        // B2-F09: the first write into the page records the fill (status `filled`, `filled_at`), so a
        // step that throws afterwards still counts toward the daily cap and the company cooldown.
        let wrote = false;
        let report: FillReport;
        try {
          report = await fillApplicationForm(
            page,
            adapter,
            {
              profile: ctx.profile,
              answers,
              resumePath,
              coverLetterPath,
              coverLetterText: ctx.coverLetter,
              onFirstWrite: async () => {
                if (wrote) return;
                wrote = true;
                await deps.markFilled(app.id);
              },
            },
            timings,
          );
        } catch (e) {
          if (!wrote) throw e;
          // Partly filled: the page is the user's now, and a manual submit is still detected.
          log?.warn('fill stopped after writing', { applicationId: app.id, error: e instanceof Error ? e.name : 'unknown' });
          watch(ctx, page, adapter);
          throw new IpcHandlerError('Filling stopped partway. Check the form in the Rozgar browser before you submit it.');
        }
        reports.set(app.id, report);
        watch(ctx, page, adapter);
        if (report.blockedSubmitAttempts > 0) {
          log?.error('submit attempt blocked during fill', { applicationId: app.id, count: report.blockedSubmitAttempts });
        }
        if (!report.health.ok) {
          log?.warn('form structure changed', { ats, problems: report.health.problems });
          // Watched although nothing was filled: an unconfirmed outcome must still be asked about.
          deps.onWatchUnfilled?.(app.id);
          return { application: app, outcome: 'prepare_only', detail: summarizeReport(report) };
        }
        const application = await deps.markFilled(app.id);
        return { application, outcome: 'browser_filled', detail: summarizeReport(report) };
      } finally {
        busy = false;
      }
    },
    lastReport: (id) => reports.get(id) ?? null,
    async dispose() {
      for (const stop of watchers.values()) stop();
      watchers.clear();
      await deps.browser.close();
    },
  };
}
