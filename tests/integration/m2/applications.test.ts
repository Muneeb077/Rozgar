/**
 * M2-5 application service on a real encrypted DB: prepare (stored draft, artifacts, one application
 * per job, concurrent calls share a run, crash-safe), saveDraft, markApplied (DB first, then tracker,
 * idempotent), email drafts, the daily soft cap and company cooldown (SECURITY §4.6), "Did you
 * submit?" bookkeeping, and the tracker sync (pending appends, read-back).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applicationDir, channelFor, checkLimits, localDayStart, type ActivityRow } from '../../../src/main/applications';
import { resolveUploadArtifact } from '../../../src/main/apply/artifacts';
import { IpcHandlerError } from '../../../src/main/ipc/router';
import { LlmError } from '../../../src/main/llm/errors';
import { createTrackerSync } from '../../../src/main/sync';
import { TailoringError } from '../../../src/main/tailoring';
import { setup, type Ctx } from './helpers';

let c: Ctx;
beforeEach(async () => {
  c = await setup();
});
afterEach(() => c.cleanup());

const message = async (p: Promise<unknown> | (() => unknown)): Promise<string> => {
  try {
    await (typeof p === 'function' ? p() : p);
    return 'resolved';
  } catch (e) {
    expect(e).toBeInstanceOf(IpcHandlerError);
    return (e as Error).message;
  }
};

describe('channelFor', () => {
  it('fillable ATS form, else email, else prepare-only', () => {
    expect(channelFor({ url: 'https://boards.greenhouse.io/a/jobs/1', applyUrl: 'https://boards.greenhouse.io/a/jobs/1', applyEmail: null })).toBe('ats_form');
    expect(channelFor({ url: 'https://www.adzuna.ca/details/1', applyUrl: 'https://www.adzuna.ca/land/1', applyEmail: 'jobs@example.com' })).toBe('email');
    expect(channelFor({ url: 'https://acme.wd3.myworkdayjobs.com/x', applyUrl: 'https://acme.wd3.myworkdayjobs.com/x', applyEmail: null })).toBe('prepare_only');
    expect(channelFor({ url: 'https://jobs.lever.co/acme/0f6b6b8e-1c1e-4f43-9a51-3b9e9f6f2a10', applyUrl: null, applyEmail: null })).toBe('ats_form');
  });
});

describe('prepare', () => {
  it('stores the draft, answers and artifacts; the PDF passes the upload gate', async () => {
    const jobId = c.addJob();
    const p = await c.service.prepare(jobId);
    expect(p.application).toMatchObject({ jobId, channel: 'ats_form', status: 'prepared', appliedAt: null, trackerRowId: null });
    expect(p.application.preparedAt).toBe(c.clock.now.toISOString());
    expect(p.resume.jobId).toBe(jobId);
    expect(p.groundingIssues).toHaveLength(1);
    expect(p.missingSkills).toEqual(['Go']);
    expect(p.coverLetter).toContain('I build dashboards');
    expect(p.answers).toEqual([expect.objectContaining({ question: 'Are you legally entitled to work in Canada?', answer: 'Yes', origin: 'profile' })]);
    expect(p.atsReport.passed).toBe(true);
    expect(p.artifacts.map((a) => a.kind).sort()).toEqual(['cover_letter_txt', 'resume_pdf', 'resume_tex']);
    const pdf = p.artifacts.find((a) => a.kind === 'resume_pdf')!;
    expect(pdf.path.endsWith('Jordan Testperson Resume.pdf')).toBe(true);
    expect(resolveUploadArtifact(p.artifacts, p.application.id, 'resume_pdf', c.artifactsDir)).not.toBeNull();
    // Re-open without re-tailoring.
    expect(c.service.get(p.application.id)).toEqual(p);
    expect(c.tailoring.calls).toBe(1);
  });

  it('one application per job; concurrent prepares share one run; a re-prepare replaces the files', async () => {
    const jobId = c.addJob();
    let release!: () => void;
    c.tailoring.gate = new Promise<void>((r) => (release = r));
    const a = c.service.prepare(jobId);
    const b = c.service.prepare(jobId);
    release();
    const [pa, pb] = await Promise.all([a, b]);
    expect(pa.application.id).toBe(pb.application.id);
    expect(c.tailoring.calls).toBe(1);
    c.tailoring.gate = null;
    const again = await c.service.prepare(jobId);
    expect(again.application.id).toBe(pa.application.id);
    expect(c.service.list()).toHaveLength(1);
    // Only the newest revision directory is left.
    expect(readdirSync(applicationDir(c.artifactsDir, pa.application.id))).toHaveLength(1);
    expect(existsSync(pa.artifacts[0]!.path)).toBe(false);
  });

  it('a failed run keeps the previous draft; errors are user-facing', async () => {
    const jobId = c.addJob();
    const first = await c.service.prepare(jobId);
    c.tailoring.failNext = new LlmError('rate_limited', 'The AI provider is busy. Try again in a minute.');
    expect(await message(c.service.prepare(jobId))).toBe('The AI provider is busy. Try again in a minute.');
    expect(c.service.get(first.application.id)).toEqual(first);
    c.tailoring.failNext = new TailoringError('no_template', 'Import your master resume (.tex) first');
    expect(await message(c.service.prepare(jobId))).toBe('Import your master resume (.tex) first');
    c.tailoring.failNext = new Error('boom /Users/secret/path');
    expect(await message(c.service.prepare(jobId))).toBe('The application could not be prepared.');
  });

  it('a crash before the draft is stored leaves a queued row; the next prepare completes it and removes the orphan files', async () => {
    const jobId = c.addJob();
    const app = c.appRepo.ensureForJob(jobId, 'ats_form');
    // Simulate a crash after files were written but before the DB transaction: an unreferenced revision.
    const { writeRevision } = await import('../../../src/main/applications/artifacts');
    const orphan = writeRevision(c.artifactsDir, app.id, [{ kind: 'resume_tex', name: 'resume.tex', data: 'x' }]);
    expect(() => c.service.get(app.id)).toThrow(/not been prepared/);
    const p = await c.service.prepare(jobId);
    expect(p.application.id).toBe(app.id);
    expect(existsSync(orphan[0]!.path)).toBe(false);
  });

  it('a failed ATS check stores the PDF only marked as failed (B3-09: viewable, never uploaded)', async () => {
    c.tailoring.atsFails = true;
    const p = await c.service.prepare(c.addJob());
    expect(p.atsReport.passed).toBe(false);
    const pdfs = p.artifacts.filter((a) => a.kind === 'resume_pdf');
    expect(pdfs).toHaveLength(1);
    expect(pdfs[0]!.atsReport?.passed).toBe(false);
  });

  it('refuses an applied job and an unknown job', async () => {
    const jobId = c.addJob();
    const p = await c.service.prepare(jobId);
    await c.service.markApplied(p.application.id);
    expect(await message(c.service.prepare(jobId))).toBe('You already applied to this job.');
    expect(await message(c.service.prepare(99_999))).toBe('That job no longer exists.');
  });
});

describe('saveDraft', () => {
  it('re-verifies and re-renders an edited resume; answers become origin user; a filled form returns to prepared', async () => {
    const p = await c.service.prepare(c.addJob());
    c.service.markFilled(p.application.id);
    const edited = await c.service.saveDraft(p.application.id, {
      resume: p.resume,
      coverLetter: 'Dear team,\n\nEdited.',
      answers: [{ id: p.answers[0]!.id, answer: 'Yes, I am.' }],
    });
    expect(edited.application.status).toBe('prepared');
    expect(edited.coverLetter).toBe('Dear team,\n\nEdited.');
    expect(edited.answers[0]).toMatchObject({ answer: 'Yes, I am.', origin: 'user' });
    expect(edited.groundingIssues).toEqual([]);
    const letter = edited.artifacts.find((a) => a.kind === 'cover_letter_txt')!;
    expect(readFileSync(letter.path, 'utf8')).toBe('Dear team,\n\nEdited.');
  });

  it('a cover-letter-only edit keeps the resume files', async () => {
    const p = await c.service.prepare(c.addJob());
    const edited = await c.service.saveDraft(p.application.id, { coverLetter: 'Short letter.' });
    const pdf = (x: typeof p) => x.artifacts.find((a) => a.kind === 'resume_pdf')!;
    expect(pdf(edited).sha256).toBe(pdf(p).sha256);
    expect(existsSync(pdf(edited).path)).toBe(true);
  });

  it('rejects a resume for another job and edits after submit', async () => {
    const p = await c.service.prepare(c.addJob());
    expect(await message(c.service.saveDraft(p.application.id, { resume: { ...p.resume, jobId: p.resume.jobId + 1 } }))).toBe('The resume belongs to another job.');
    await c.service.markApplied(p.application.id);
    expect(await message(c.service.saveDraft(p.application.id, { coverLetter: 'x' }))).toBe('This application was already submitted.');
  });
});

describe('markApplied', () => {
  it('DB first, then one tracker row; idempotent', async () => {
    const p = await c.service.prepare(c.addJob());
    const a = await c.service.markApplied(p.application.id);
    expect(a).toMatchObject({ status: 'Applied', appliedAt: c.clock.now.toISOString(), trackerRowId: `RZ-${p.application.id}` });
    expect(c.tracker.rows.get(`RZ-${p.application.id}`)).toBe('Applied');
    c.clock.now = new Date('2026-11-17T10:00:00Z');
    const again = await c.service.markApplied(p.application.id);
    expect(again.appliedAt).toBe(a.appliedAt);
    expect(c.tracker.appends).toBe(1);
    // The job left the review queue.
    expect(c.repos.jobs.get(p.application.jobId)!.reviewState).toBe('applied');
  });

  it('a busy tracker keeps Applied and leaves the row pending for the sync', async () => {
    const p = await c.service.prepare(c.addJob());
    c.tracker.failWith = 'busy';
    const a = await c.service.markApplied(p.application.id);
    expect(a).toMatchObject({ status: 'Applied', trackerRowId: null });
    expect(c.appRepo.pendingTrackerAppends().map((x) => x.id)).toEqual([p.application.id]);
  });

  it('refuses a queued application', async () => {
    const jobId = c.addJob();
    const app = c.appRepo.ensureForJob(jobId, 'ats_form');
    expect(await message(c.service.markApplied(app.id))).toBe('Prepare this application first.');
    expect(await message(c.service.markApplied(424_242))).toBe('That application does not exist.');
  });
});

describe('remove (delete an unsubmitted application)', () => {
  it('deletes a prepared application, its answers and files; the job can be prepared again', async () => {
    const jobId = c.addJob();
    const p = await c.service.prepare(jobId);
    const id = p.application.id;
    expect(existsSync(applicationDir(c.artifactsDir, id))).toBe(true);
    c.service.remove(id);
    expect(c.appRepo.get(id)).toBeNull();
    expect(c.appRepo.getByJob(jobId)).toBeNull();
    expect(existsSync(applicationDir(c.artifactsDir, id))).toBe(false);
    expect(c.t.db.sqlite.prepare('SELECT count(*) AS n FROM answer WHERE application_id = ?').get(id)).toEqual({ n: 0 });
    expect(c.t.db.sqlite.prepare('SELECT count(*) AS n FROM artifact WHERE application_id = ?').get(id)).toEqual({ n: 0 });
    expect(c.service.list().map((i) => i.application.id)).not.toContain(id);
    // The job stays reviewable and can be prepared again.
    expect(c.repos.jobs.get(jobId)?.reviewState).not.toBe('applied');
    const again = await c.service.prepare(jobId);
    expect(again.application.status).toBe('prepared');
    expect(again.application.id).not.toBe(id);
  });

  it('deletes a filled application and drops its "Did you submit?" prompt', async () => {
    const jobId = c.addJob();
    const { application } = await c.service.prepare(jobId);
    c.service.markFilled(application.id);
    c.service.onUnconfirmed(application.id, 'page_closed');
    expect(c.service.pendingConfirmations()).toHaveLength(1);
    c.service.remove(application.id);
    expect(c.service.pendingConfirmations()).toEqual([]);
    expect(c.appRepo.get(application.id)).toBeNull();
  });

  it('refuses submitted, unknown, preparing and filling applications', async () => {
    const jobId = c.addJob();
    const { application } = await c.service.prepare(jobId);
    await c.service.markApplied(application.id);
    expect(await message(() => c.service.remove(application.id))).toMatch(/already submitted/);
    expect(c.appRepo.get(application.id)?.status).toBe('Applied');
    expect(await message(() => c.service.remove(999_999))).toBe('That application does not exist.');

    const busyJob = c.addJob();
    const first = await c.service.prepare(busyJob);
    let release!: () => void;
    c.tailoring.gate = new Promise((r) => (release = r));
    const running = c.service.prepare(busyJob);
    expect(await message(() => c.service.remove(first.application.id))).toMatch(/being prepared/);
    release();
    await running;

    const free = c.service.reserveFill(busyJob);
    expect(await message(() => c.service.remove(first.application.id))).toMatch(/filling/);
    free();
    c.service.remove(first.application.id);
    expect(c.appRepo.get(first.application.id)).toBeNull();
  });
});

describe('email channel', () => {
  it('creates one Gmail draft (to, subject, letter, the checked PDF) and marks the application filled', async () => {
    const jobId = c.addJob({ applyUrl: null, url: 'https://www.adzuna.ca/details/77', applyEmail: 'jobs@example.com', source: 'adzuna', atsType: 'other' });
    const p = await c.service.prepare(jobId);
    expect(p.application.channel).toBe('email');
    const ctx = (await c.service.loadForFill(jobId))!;
    await c.service.createEmailDraft(ctx);
    expect(c.drafts).toHaveLength(1);
    expect(c.drafts[0]!.to).toBe('jobs@example.com');
    expect(c.drafts[0]!.subject).toContain('Jordan Testperson');
    expect(c.drafts[0]!.body).toContain('I build dashboards');
    expect(c.drafts[0]!.attachment!.filename).toBe('Jordan Testperson Resume.pdf');
    expect(c.drafts[0]!.attachment!.data.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(c.appRepo.get(p.application.id)!.status).toBe('filled');
    // The user sent it from Gmail and confirms.
    expect((await c.service.markApplied(p.application.id)).status).toBe('Applied');
  });

  it('without Gmail the draft is refused with a clear message', async () => {
    const d = await setup({ gmail: undefined as never });
    try {
      const jobId = d.addJob({ applyUrl: null, url: 'https://www.adzuna.ca/details/78', applyEmail: 'jobs@example.com', source: 'adzuna', atsType: 'other' });
      await d.service.prepare(jobId);
      const ctx = (await d.service.loadForFill(jobId))!;
      expect(await message(d.service.createEmailDraft(ctx))).toBe('Connect Gmail in Settings to create email applications.');
    } finally {
      d.cleanup();
    }
  });
});

describe('SECURITY §4.6 limits', () => {
  it('daily soft cap: the next automated fill is refused once the cap is reached; the same application may re-fill', async () => {
    c.settings.discovery.dailySoftCap = 2;
    c.settings.discovery.companyCooldownDays = 0;
    const ids: number[] = [];
    for (let i = 0; i < 3; i++) {
      const jobId = c.addJob();
      const p = await c.service.prepare(jobId);
      ids.push(jobId);
      if (i < 2) {
        c.service.checkFillAllowed(jobId);
        c.service.markFilled(p.application.id);
      }
    }
    expect(await message(() => c.service.checkFillAllowed(ids[2]!))).toMatch(/today’s limit of 2 applications/);
    expect(await message(() => c.service.checkFillAllowed(ids[0]!))).toBe('resolved');
    // Next local day: allowed again.
    c.clock.now = new Date(localDayStart(c.clock.now).getTime() + 36 * 3_600_000);
    expect(await message(() => c.service.checkFillAllowed(ids[2]!))).toBe('resolved');
  });

  it('company cooldown: a second job at the same company is refused within the window, allowed after', async () => {
    c.settings.discovery.companyCooldownDays = 30;
    const first = c.addJob({ companyName: 'Northwind', boardSlug: 'northwind' });
    const second = c.addJob({ companyName: 'Northwind', boardSlug: 'northwind' });
    const other = c.addJob({ companyName: 'Contoso', boardSlug: 'contoso' });
    const p1 = await c.service.prepare(first);
    await c.service.prepare(second);
    await c.service.prepare(other);
    await c.service.markApplied(p1.application.id);
    expect(await message(() => c.service.checkFillAllowed(second))).toMatch(/last 30 days/);
    expect(await message(() => c.service.checkFillAllowed(other))).toBe('resolved');
    c.clock.now = new Date(c.clock.now.getTime() + 31 * 86_400_000);
    expect(await message(() => c.service.checkFillAllowed(second))).toBe('resolved');
  });

  it('prepare-only postings are never limited (nothing is automated)', async () => {
    c.settings.discovery.dailySoftCap = 1;
    const a = c.addJob();
    const pa = await c.service.prepare(a);
    c.service.markFilled(pa.application.id);
    const wd = c.addJob({ url: 'https://acme.wd3.myworkdayjobs.com/x/1', applyUrl: 'https://acme.wd3.myworkdayjobs.com/x/1', atsType: 'workday', source: 'adzuna' });
    await c.service.prepare(wd);
    expect(await message(() => c.service.checkFillAllowed(wd))).toBe('resolved');
  });

  it('checkLimits: cooldown matches the employer name across company rows', () => {
    const now = new Date('2026-11-16T12:00:00Z');
    const act: ActivityRow[] = [{ applicationId: 1, companyId: 5, companyNameKey: 'northwind', filledAt: null, appliedAt: '2026-11-10T12:00:00Z' }];
    expect(checkLimits({ applicationId: 2, company: { companyId: 9, nameKey: 'northwind' }, activity: act, settings: { dailySoftCap: 20, companyCooldownDays: 30 }, now }).ok).toBe(false);
    expect(checkLimits({ applicationId: 2, company: { companyId: 9, nameKey: 'other' }, activity: act, settings: { dailySoftCap: 20, companyCooldownDays: 30 }, now }).ok).toBe(true);
    expect(checkLimits({ applicationId: 2, company: { companyId: 5, nameKey: 'x' }, activity: act, settings: { dailySoftCap: 20, companyCooldownDays: 0 }, now }).ok).toBe(true);
  });
});

describe('"Did you submit?"', () => {
  it('records and notifies an unconfirmed fill; markApplied clears it; applied applications are ignored', async () => {
    const p = await c.service.prepare(c.addJob());
    c.service.markFilled(p.application.id);
    c.service.onUnconfirmed(p.application.id, 'page_closed');
    expect(c.unconfirmed).toEqual([[p.application.id, 'page_closed']]);
    expect(c.service.pendingConfirmations()).toEqual([expect.objectContaining({ applicationId: p.application.id, reason: 'page_closed' })]);
    expect(c.service.list(['filled']).map((x) => x.application.id)).toEqual([p.application.id]);
    await c.service.markApplied(p.application.id);
    expect(c.service.pendingConfirmations()).toEqual([]);
    c.service.onUnconfirmed(p.application.id, 'timeout');
    expect(c.unconfirmed).toHaveLength(1);
  });
});

describe('tracker sync', () => {
  it('retries pending appends, then applies statuses the user changed in Tracker.xlsx', async () => {
    const sync = createTrackerSync({ repo: c.appRepo, appendToTracker: (id) => c.service.appendToTracker(id), tracker: c.tracker });
    const p1 = await c.service.prepare(c.addJob());
    const p2 = await c.service.prepare(c.addJob());
    c.tracker.failWith = 'numbers_detected';
    await c.service.markApplied(p1.application.id);
    const first = (await sync.sync('discovery'))!;
    expect(first).toMatchObject({ appended: 0, pending: 1 });
    expect(first.errors.map((e) => `${e.step}:${e.reason}`)).toContain('append:numbers_detected');
    c.tracker.failWith = null;
    expect(await sync.sync('discovery')).toMatchObject({ appended: 1, pending: 0, updated: 0 });
    expect(c.appRepo.get(p1.application.id)!.trackerRowId).toBe(`RZ-${p1.application.id}`);
    // The user edits the Status cell; a row for an unknown id is ignored.
    c.tracker.rows.set(`RZ-${p1.application.id}`, 'Interview');
    c.tracker.rows.set(`RZ-${p2.application.id}`, 'Offer');
    c.tracker.rows.set('RZ-999', 'Rejected');
    expect(await sync.sync('manual')).toMatchObject({ updated: 1 });
    expect(c.appRepo.get(p1.application.id)!.status).toBe('Interview');
    // p2 was never applied: the tracker can't change it.
    expect(c.appRepo.get(p2.application.id)!.status).toBe('prepared');
  });

  it('focus syncs are throttled; concurrent calls share one run', async () => {
    let t = 0;
    let reads = 0;
    const sync = createTrackerSync({
      repo: c.appRepo,
      appendToTracker: (id) => c.service.appendToTracker(id),
      tracker: { readStatuses: () => (reads++, c.tracker.readStatuses()) },
      now: () => t,
      focusIntervalMs: 1000,
    });
    const [a, b] = await Promise.all([sync.sync('focus'), sync.sync('focus')]);
    expect(a).toBe(b);
    expect(await sync.sync('focus')).toBeNull();
    t = 2000;
    expect(await sync.sync('focus')).not.toBeNull();
    expect(reads).toBe(2);
  });

  it('no tracker folder chosen: nothing is read or written, pending appends are counted', async () => {
    let reads = 0;
    const sync = createTrackerSync({
      repo: c.appRepo,
      appendToTracker: (id) => c.service.appendToTracker(id),
      tracker: { readStatuses: () => (reads++, c.tracker.readStatuses()) },
      configured: () => false,
    });
    const p = await c.service.prepare(c.addJob());
    c.tracker.failWith = 'not_configured';
    await c.service.markApplied(p.application.id);
    const appendsBefore = c.tracker.appends;
    expect(await sync.sync('focus')).toMatchObject({ appended: 0, pending: 1, errors: [] });
    expect(reads).toBe(0);
    expect(c.tracker.appends).toBe(appendsBefore);
  });

  it('a missing tracker folder is not an error; a locked file is reported and skipped', async () => {
    const sync = createTrackerSync({ repo: c.appRepo, appendToTracker: (id) => c.service.appendToTracker(id), tracker: c.tracker });
    c.tracker.failWith = 'not_configured';
    expect((await sync.sync('startup'))!.errors).toEqual([]);
    c.tracker.failWith = 'busy';
    expect((await sync.sync('manual'))!.errors).toEqual([expect.objectContaining({ step: 'read', reason: 'busy' })]);
  });
});

describe('files', () => {
  it('artifacts are private (0600 files, 0700 dirs) on POSIX', async () => {
    if (process.platform === 'win32') return;
    const p = await c.service.prepare(c.addJob());
    const { statSync } = await import('node:fs');
    for (const a of p.artifacts) expect(statSync(a.path).mode & 0o777).toBe(0o600);
    expect(statSync(join(applicationDir(c.artifactsDir, p.application.id))).mode & 0o777).toBe(0o700);
  });
});
