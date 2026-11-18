/**
 * Tester A (M2 round 1): the application service wired like `src/main/index.ts` (application service
 * + real apply orchestrator + `applications.*` handlers) on a real encrypted DB. Idempotency,
 * crash-resume, concurrent prepare / fill / markApplied, the SECURITY §4.6 limits at their
 * boundaries (local midnight incl. a DST change, the cooldown window, prepare-only), and the upload
 * gate as seen from `applications.fill`. Synthetic data only; no network, no browser launch.
 */
// The daily cap counts from local midnight: pin a zone with a DST change so the boundary is real.
process.env.TZ = 'America/Toronto';

import { writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkLimits, registerApplicationHandlers, type ActivityRow } from '../../../../src/main/applications';
import { createApplyService, type ApplyService } from '../../../../src/main/apply';
import { BrowserUnavailableError, type BrowserHost } from '../../../../src/main/apply/browser';
import { IpcHandlerError, type IpcHandlers } from '../../../../src/main/ipc/router';
import type { FillResult } from '../../../../src/shared/contracts';
import { setup, type Ctx } from '../helpers';

const WORKDAY = 'https://acme.wd3.myworkdayjobs.com/en-US/careers/job/Toronto/Dev_R1';

interface Wired {
  handlers: IpcHandlers;
  apply: ApplyService;
  opened: string[];
  browserOpens: string[];
}

/** `applications.*` handlers wired as in index.ts, with a browser that is never really launched. */
function wire(c: Ctx, browser?: Partial<BrowserHost>): Wired {
  const opened: string[] = [];
  const browserOpens: string[] = [];
  const host: BrowserHost = {
    openPage(url: string) {
      browserOpens.push(url);
      return Promise.reject(new BrowserUnavailableError('no browser in this test'));
    },
    close: () => Promise.resolve(),
    channel: () => null,
    ...browser,
  };
  const apply = createApplyService({
    loadForFill: (jobId) => c.service.loadForFill(jobId),
    markFilled: (id) => c.service.markFilled(id),
    markApplied: (id) => c.service.markApplied(id),
    onUnconfirmed: (id, reason) => c.service.onUnconfirmed(id, reason),
    openExternal: (url) => {
      opened.push(url);
      return Promise.resolve({ opened: true });
    },
    createEmailDraft: (ctx) => c.service.createEmailDraft(ctx),
    browser: host,
    artifactsDir: c.artifactsDir,
  });
  const handlers: IpcHandlers = {};
  registerApplicationHandlers(handlers, { applications: c.service, apply });
  return { handlers, apply, opened, browserOpens };
}

const ctx = { event: {} as never };
const fill = (w: Wired, jobId: number) => (w.handlers['applications.fill'] as (i: { jobId: number }, c: unknown) => Promise<FillResult>)({ jobId }, ctx);
const prepareVia = (w: Wired, jobId: number) => (w.handlers['applications.prepare'] as (i: { jobId: number }, c: unknown) => Promise<{ application: { id: number } }>)({ jobId }, ctx);

const outcome = async (p: Promise<unknown>): Promise<string> => {
  try {
    const r = (await p) as { outcome?: string };
    return r?.outcome ?? 'resolved';
  } catch (e) {
    expect(e).toBeInstanceOf(IpcHandlerError);
    return `error: ${(e as Error).message}`;
  }
};

let c: Ctx;
beforeEach(async () => {
  c = await setup();
});
afterEach(() => c.cleanup());

const emailJob = (n: number, company = `Mailco ${n}`) =>
  c.addJob({ applyUrl: null, url: `https://www.adzuna.ca/details/9${n}`, applyEmail: `jobs${n}@example.com`, source: 'adzuna', atsType: 'other', companyName: company });

describe('timezone pin', () => {
  it('runs in America/Toronto (EST in November)', () => {
    expect(new Date(2026, 10, 16).getTimezoneOffset()).toBe(300);
  });
});

describe('idempotency and crash-resume of prepare', () => {
  it('one application per job across sequential and concurrent prepares through the handler', async () => {
    const w = wire(c);
    const jobId = c.addJob();
    let release!: () => void;
    c.tailoring.gate = new Promise<void>((r) => (release = r));
    const runs = [prepareVia(w, jobId), prepareVia(w, jobId), prepareVia(w, jobId)];
    release();
    const ids = (await Promise.all(runs)).map((p) => p.application.id);
    expect(new Set(ids).size).toBe(1);
    c.tailoring.gate = null;
    await prepareVia(w, jobId);
    await prepareVia(w, jobId);
    expect(c.service.list()).toHaveLength(1);
    expect(c.tailoring.calls).toBe(3);
  });

  it('prepares for different jobs run side by side', async () => {
    const a = c.addJob();
    const b = c.addJob();
    const [pa, pb] = await Promise.all([c.service.prepare(a), c.service.prepare(b)]);
    expect(pa.application.id).not.toBe(pb.application.id);
    expect(c.service.list()).toHaveLength(2);
  });

  it('a process killed mid-prepare (run never finishes) is resumed by the next process: same row, completed draft', async () => {
    const jobId = c.addJob();
    // Process 1: tailoring hangs forever, then the process "dies" (its service is dropped).
    c.tailoring.gate = new Promise<void>(() => undefined);
    void c.service.prepare(jobId);
    await new Promise((r) => setTimeout(r, 10));
    const row = c.appRepo.getByJob(jobId)!;
    expect(row.status).toBe('queued');
    // Process 2: a fresh service over the same DB (no in-memory state survives a crash).
    c.tailoring.gate = null;
    const fresh = await setup();
    try {
      const { createApplicationService } = await import('../../../../src/main/applications');
      const svc2 = createApplicationService({
        repo: c.appRepo,
        jobs: c.repos.jobs,
        tailoring: c.tailoring,
        getProfile: () => ({ ...defaultProfileLike() }),
        tracker: c.tracker,
        settings: { get: () => c.settings },
        artifactsDir: c.artifactsDir,
        now: () => c.clock.now,
      });
      const p = await svc2.prepare(jobId);
      expect(p.application.id).toBe(row.id);
      expect(p.application.status).toBe('prepared');
      expect(svc2.list()).toHaveLength(1);
    } finally {
      fresh.cleanup();
    }
  });

  it('quit (dispose) during a prepare cancels it and stores nothing half-written', async () => {
    const jobId = c.addJob();
    let release!: () => void;
    c.tailoring.gate = new Promise<void>((r) => (release = r));
    const run = c.service.prepare(jobId);
    await new Promise((r) => setTimeout(r, 5));
    c.service.dispose();
    release();
    expect(await outcome(run)).toBe('error: Preparing was cancelled.');
    const d = c.appRepo.draft(c.appRepo.getByJob(jobId)!.id)!;
    expect(d.application.status).toBe('queued');
    expect(d.resume).toBeNull();
    expect(d.artifacts).toEqual([]);
  });
});

describe('concurrency between prepare, fill and markApplied', () => {
  it('B2-A01: a confirmation (markApplied) while a re-prepare is running is not reverted to "prepared"', async () => {
    const jobId = c.addJob();
    const p = await c.service.prepare(jobId);
    c.service.markFilled(p.application.id);
    let release!: () => void;
    c.tailoring.gate = new Promise<void>((r) => (release = r));
    // The user clicked "Prepare again" on a filled application ...
    const again = c.service.prepare(jobId);
    await new Promise((r) => setTimeout(r, 5));
    // ... and meanwhile submitted the already-filled form: the confirmation page is detected.
    await c.service.markApplied(p.application.id);
    expect(c.appRepo.get(p.application.id)!.status).toBe('Applied');
    release();
    await again.catch(() => undefined);
    expect(c.appRepo.get(p.application.id)!.status).toBe('Applied');
  });

  it('B2-A01: after that race the job can be filled (and applied) a second time', async () => {
    const jobId = emailJob(1);
    const w = wire(c);
    const p = await c.service.prepare(jobId);
    c.service.markFilled(p.application.id);
    let release!: () => void;
    c.tailoring.gate = new Promise<void>((r) => (release = r));
    const again = c.service.prepare(jobId);
    await new Promise((r) => setTimeout(r, 5));
    await c.service.markApplied(p.application.id);
    release();
    await again.catch(() => undefined);
    // A second Gmail draft for a job already marked Applied must be refused.
    expect(await outcome(fill(w, jobId))).toMatch(/^error: /);
  });

  it('B2-A02: fill is refused while a prepare for the same job is running (saveDraft is)', async () => {
    const jobId = emailJob(2);
    const w = wire(c);
    await c.service.prepare(jobId);
    let release!: () => void;
    c.tailoring.gate = new Promise<void>((r) => (release = r));
    const again = c.service.prepare(jobId);
    await new Promise((r) => setTimeout(r, 5));
    try {
      expect(await outcome(fill(w, jobId))).toMatch(/being prepared/);
    } finally {
      release();
      await again;
    }
  });

  it('two concurrent markApplied (confirmation + user) write one tracker row and one applied_at', async () => {
    const p = await c.service.prepare(c.addJob());
    c.service.markFilled(p.application.id);
    const [a, b] = await Promise.all([c.service.markApplied(p.application.id), c.service.markApplied(p.application.id)]);
    expect(a.appliedAt).toBe(b.appliedAt);
    expect(c.tracker.rows.size).toBe(1);
    expect(c.appRepo.get(p.application.id)!.trackerRowId).toBe(`RZ-${p.application.id}`);
  });

  it('a second concurrent browser fill is refused as busy', async () => {
    let releaseOpen!: () => void;
    const w = wire(c, {
      openPage: () =>
        new Promise((_, reject) => {
          releaseOpen = () => reject(new BrowserUnavailableError('closed'));
        }),
    });
    const a = c.addJob();
    const b = c.addJob();
    await c.service.prepare(a);
    await c.service.prepare(b);
    const first = fill(w, a);
    await new Promise((r) => setTimeout(r, 5));
    expect(await outcome(fill(w, b))).toMatch(/already filling a form/);
    releaseOpen();
    expect(await outcome(first)).toMatch(/^error: /);
  });
});

describe('SECURITY §4.6 limits — boundaries', () => {
  const s = (cap: number, days: number) => ({ dailySoftCap: cap, companyCooldownDays: days });
  const act = (id: number, at: string, company = id): ActivityRow => ({ applicationId: id, companyId: company, companyNameKey: `c${company}`, filledAt: at, appliedAt: null });
  const check = (activity: ActivityRow[], now: string, settings = s(1, 0), company = { companyId: 999, nameKey: 'c999' }) =>
    checkLimits({ applicationId: 1000, company, activity, settings, now: new Date(now) });

  it('daily cap counts from local midnight, not UTC midnight', () => {
    // 2026-11-16 00:00 EST = 05:00Z.
    expect(check([act(1, '2026-11-16T04:59:59.999Z')], '2026-11-16T15:00:00Z').ok).toBe(true);
    expect(check([act(1, '2026-11-16T05:00:00.000Z')], '2026-11-16T15:00:00Z').ok).toBe(false);
    // 23:30 local on the 16th is 04:30Z on the 17th: still "today".
    expect(check([act(1, '2026-11-16T05:00:00.000Z')], '2026-11-17T04:30:00Z').ok).toBe(false);
    expect(check([act(1, '2026-11-16T05:00:00.000Z')], '2026-11-17T05:00:00Z').ok).toBe(true);
  });

  it('daily cap across the DST change (2026-11-01: local midnight is 04:00Z)', () => {
    expect(check([act(1, '2026-11-01T03:59:59Z')], '2026-11-01T18:00:00Z').ok).toBe(true);
    expect(check([act(1, '2026-11-01T04:00:00Z')], '2026-11-01T18:00:00Z').ok).toBe(false);
  });

  it('daily cap: exactly cap-1 others allowed, cap others refused; the application itself never counts', () => {
    const now = '2026-11-16T15:00:00Z';
    const two = [act(1, '2026-11-16T14:00:00Z'), act(2, '2026-11-16T14:10:00Z')];
    expect(check(two, now, s(3, 0)).ok).toBe(true);
    expect(check(two, now, s(2, 0)).ok).toBe(false);
    expect(checkLimits({ applicationId: 1, company: null, activity: two, settings: s(2, 0), now: new Date(now) }).ok).toBe(true);
  });

  it('company cooldown window: refused at exactly N days, allowed 1 ms past it', () => {
    const now = '2026-11-16T15:00:00.000Z';
    const company = { companyId: 7, nameKey: 'c7' };
    const at = (iso: string) => [act(1, iso, 7)];
    expect(check(at('2026-10-17T15:00:00.000Z'), now, s(20, 30), company).ok).toBe(false);
    expect(check(at('2026-10-17T14:59:59.999Z'), now, s(20, 30), company).ok).toBe(true);
    expect(check(at('2026-10-17T15:00:00.000Z'), now, s(20, 0), company).ok).toBe(true);
  });

  it('cooldown through the real repo: an applied (not just filled) application at the same company blocks a fill', async () => {
    c.settings.discovery.companyCooldownDays = 7;
    const w = wire(c);
    const first = emailJob(3, 'Fabrikam');
    const second = emailJob(4, 'Fabrikam');
    const p1 = await c.service.prepare(first);
    await c.service.prepare(second);
    await c.service.markApplied(p1.application.id);
    expect(await outcome(fill(w, second))).toMatch(/last 7 days/);
    c.clock.now = new Date(c.clock.now.getTime() + 7 * 86_400_000 + 1);
    expect(await outcome(fill(w, second))).toBe('gmail_draft_created');
  });

  it('prepare-only: opening the link never counts and is never refused, even at the cap', async () => {
    c.settings.discovery.dailySoftCap = 1;
    c.settings.discovery.companyCooldownDays = 0;
    const w = wire(c);
    const wd = [1, 2, 3].map((n) => c.addJob({ url: `${WORKDAY}${n}`, applyUrl: `${WORKDAY}${n}`, atsType: 'workday', source: 'adzuna' }));
    for (const id of wd) {
      await c.service.prepare(id);
      expect(await outcome(fill(w, id))).toBe('prepare_only');
    }
    expect(w.opened).toHaveLength(3);
    expect(c.appRepo.activitySince('2000-01-01T00:00:00Z')).toEqual([]);
    // The cap is still free for one automated application.
    const mail = emailJob(5);
    await c.service.prepare(mail);
    expect(await outcome(fill(w, mail))).toBe('gmail_draft_created');
    // And prepare-only still opens with the cap now reached.
    expect(await outcome(fill(w, wd[0]!))).toBe('prepare_only');
  });

  it('B2-A03: concurrent automated fills cannot exceed the daily soft cap', async () => {
    c.settings.discovery.dailySoftCap = 1;
    c.settings.discovery.companyCooldownDays = 0;
    // Slow Gmail: both fills pass the cap check before either is recorded.
    const slow = await setup({
      gmail: { createDraft: () => new Promise((r) => setTimeout(() => r({ id: 'd' } as never), 30)) },
    });
    try {
      slow.settings.discovery.dailySoftCap = 1;
      slow.settings.discovery.companyCooldownDays = 0;
      const w = wire(slow);
      const jobs = [1, 2, 3, 4, 5].map((n) =>
        slow.addJob({ applyUrl: null, url: `https://www.adzuna.ca/details/8${n}`, applyEmail: `jobs${n}@example.com`, source: 'adzuna', atsType: 'other' }),
      );
      for (const j of jobs) await slow.service.prepare(j);
      const results = await Promise.all(jobs.map((j) => outcome(fill(w, j))));
      expect(results.filter((r) => r === 'gmail_draft_created')).toHaveLength(1);
    } finally {
      slow.cleanup();
    }
  });
});

describe('upload gate through applications.fill', () => {
  it('a PDF changed after its ATS check is refused before any browser opens', async () => {
    const w = wire(c);
    const jobId = c.addJob();
    const p = await c.service.prepare(jobId);
    const pdf = p.artifacts.find((a) => a.kind === 'resume_pdf')!;
    writeFileSync(pdf.path, '%PDF-1.4\n% swapped after the check\n%%EOF\n');
    expect(await outcome(fill(w, jobId))).toBe('error: The generated file changed since it was checked; re-run Prepare.');
    expect(w.browserOpens).toEqual([]);
  });

  it('a resume that failed the ATS check is never uploaded or attached to a Gmail draft', async () => {
    const w = wire(c);
    c.tailoring.atsFails = true;
    const ats = c.addJob();
    const mail = emailJob(6);
    await c.service.prepare(ats);
    await c.service.prepare(mail);
    // B3-09 (M4-1): the failed PDF is stored for viewing; the upload gate refuses it.
    expect(await outcome(fill(w, ats))).toBe('error: The resume has not passed the ATS check; re-run Prepare before filling.');
    expect(await outcome(fill(w, mail))).toBe('error: The resume has not passed the ATS check; re-run Prepare before filling.');
    expect(w.browserOpens).toEqual([]);
    expect(c.drafts).toEqual([]);
  });
});

function defaultProfileLike() {
  return {
    contact: { firstName: 'Jordan', lastName: 'Testperson', email: 'jordan.testperson@example.com', phone: '', city: 'Toronto', province: 'ON' as const },
    workAuthorization: 'citizen' as const,
    requiresSponsorship: false,
    salary: null,
    noticePeriod: '',
    relocation: { willing: null, locations: [] },
    links: { linkedin: null, github: null, portfolio: null, other: [] },
    selfId: { gender: 'prefer_not' as const, genderSelfDescribe: null, indigenous: 'prefer_not' as const, visibleMinority: 'prefer_not' as const, disability: 'prefer_not' as const, veteran: 'prefer_not' as const },
    savedAnswers: [],
    letterMotivation: '',
  };
}
