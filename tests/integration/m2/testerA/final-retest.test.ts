/**
 * Tester A, M2 final retest: fresh variants of B2-A01–A04 and B2-07 against the round-2 fixes, with
 * the application service + real apply orchestrator + `applications.*` handlers behind the real IPC
 * router (as wired in src/main/index.ts) on a real encrypted DB. The browser is never launched here
 * (its real-browser paths are in tests/e2e/m2-testerA-final.spec.ts). Synthetic data only.
 *
 * Findings were `it.fails` with their B2-FA id until fixed (B2-FA01–FA03: Fixer M2-G, round 3) (docs/loop/M2/BUGS.md, "Final retest — Tester A").
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApplicationService, registerApplicationHandlers } from '../../../../src/main/applications';
import { createApplyService, matchField } from '../../../../src/main/apply';
import { BrowserUnavailableError, type BrowserHost } from '../../../../src/main/apply/browser';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../../src/main/ipc/router';
import { createTrackerSync } from '../../../../src/main/sync';
import { defaultProfile, ProfileSchema, type Profile } from '../../../../src/shared/contracts';
import { normalizeLabel, numbersIn } from '../../../../src/main/apply/text';
import { setup, type Ctx } from '../helpers';

const WORKDAY = 'https://acme.wd3.myworkdayjobs.com/en-US/careers/job/Toronto/Dev_R';
const trusted = { senderFrame: { url: 'app://rozgar/index.html' } } as unknown as IpcSenderEvent;
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

interface Wired {
  handlers: IpcHandlers;
  /** `router.dispatch` → "ok:<outcome|status>" or "FAILED:<message>". */
  call(name: string, input?: unknown): Promise<string>;
  raw(name: string, input?: unknown): Promise<unknown>;
  opened: string[];
}

function wire(c: Ctx, browser?: Partial<BrowserHost>): Wired {
  const opened: string[] = [];
  const host: BrowserHost = {
    openPage: () => Promise.reject(new BrowserUnavailableError('no browser in this test')),
    close: () => Promise.resolve(),
    channel: () => null,
    ...browser,
  };
  const apply = createApplyService({
    loadForFill: (jobId) => c.service.loadForFill(jobId),
    markFilled: (id) => c.service.markFilled(id),
    markApplied: (id) => c.service.markApplied(id),
    onUnconfirmed: (id, reason) => c.service.onUnconfirmed(id, reason),
    onWatchUnfilled: (id) => c.service.watchUnfilled(id),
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
  const router = createIpcRouter({ isTrustedSender: (e) => e.senderFrame?.url === 'app://rozgar/index.html', handlers, onInternalError: () => undefined });
  const raw = (name: string, input?: unknown) => router.dispatch(name, trusted, input);
  const call = async (name: string, input?: unknown) => {
    const r = (await raw(name, input)) as { ok: boolean; data?: { outcome?: string; status?: string; application?: { status: string } }; error?: { code: string; message: string } };
    if (!r.ok) return `${r.error!.code}:${r.error!.message}`;
    return `ok:${r.data?.outcome ?? r.data?.status ?? r.data?.application?.status ?? 'done'}`;
  };
  return { handlers, call, raw, opened };
}

let c: Ctx;
beforeEach(async () => {
  c = await setup();
  c.settings.discovery.companyCooldownDays = 0;
});
afterEach(() => c.cleanup());

let seq = 0;
const mailJob = (ctx: Ctx, company?: string) => {
  seq++;
  return ctx.addJob({ applyUrl: null, url: `https://www.adzuna.ca/details/9${seq}`, applyEmail: `apply${seq}@example.com`, source: 'adzuna', atsType: 'other', ...(company ? { companyName: company } : {}) });
};
const onlyJob = (ctx: Ctx) => {
  seq++;
  return ctx.addJob({ url: `${WORKDAY}${seq}`, applyUrl: `${WORKDAY}${seq}`, atsType: 'workday', source: 'adzuna' });
};
const gate = () => {
  let release!: () => void;
  const p = new Promise<void>((r) => (release = r));
  return { p, release };
};
const appId = (jobId: number) => c.appRepo.getByJob(jobId)!.id;

describe('B2-A01 (fresh variants): status is monotonic under every interleaving', () => {
  it('markApplied while a Gmail draft is being created: the draft finishing does not reset Applied', async () => {
    const g = gate();
    const slow = await setup({ gmail: { createDraft: () => g.p.then(() => ({ draftId: 'd', messageId: null })) } });
    try {
      const w = wire(slow);
      const jobId = mailJob(slow);
      await w.call('applications.prepare', { jobId });
      const id = slow.appRepo.getByJob(jobId)!.id;
      const fill = w.call('applications.fill', { jobId });
      await tick();
      expect(await w.call('applications.markApplied', { id })).toBe('ok:Applied');
      g.release();
      expect(await fill).toBe('ok:gmail_draft_created');
      expect(slow.appRepo.get(id)!.status).toBe('Applied');
      expect(slow.repos.jobs.get(jobId)!.reviewState).toBe('applied');
    } finally {
      slow.cleanup();
    }
  });

  it('a letter-only saveDraft from `filled` that finishes after markApplied is refused and changes nothing', async () => {
    const g = gate();
    let slowProfile = false;
    const s = await setup({
      getProfile: async () => {
        if (slowProfile) await g.p;
        return ProfileSchema.parse({ ...defaultProfile(), contact: { ...defaultProfile().contact, firstName: 'Jordan', lastName: 'Testperson' } });
      },
    });
    try {
      const w = wire(s);
      const jobId = s.addJob();
      await w.call('applications.prepare', { jobId });
      const id = s.appRepo.getByJob(jobId)!.id;
      s.service.markFilled(id);
      const letterBefore = s.appRepo.draft(id)!.coverLetter;
      slowProfile = true;
      const save = w.call('applications.saveDraft', { applicationId: id, edits: { coverLetter: 'Edited letter.' } });
      await tick();
      expect(await w.call('applications.markApplied', { id })).toBe('ok:Applied');
      g.release();
      expect(await save).toBe('FAILED:This application was already submitted.');
      expect(s.appRepo.get(id)!.status).toBe('Applied');
      expect(s.appRepo.draft(id)!.coverLetter).toBe(letterBefore);
    } finally {
      s.cleanup();
    }
  });

  it('a prepare-only re-prepare from `prepared` finishing after the user marked it applied keeps Applied', async () => {
    const w = wire(c);
    const jobId = onlyJob(c);
    await w.call('applications.prepare', { jobId });
    const g = gate();
    c.tailoring.gate = g.p;
    const again = w.call('applications.prepare', { jobId });
    await tick();
    expect(await w.call('applications.markApplied', { id: appId(jobId) })).toBe('ok:Applied');
    g.release();
    expect(await again).toBe('FAILED:You already applied to this job.');
    expect(c.appRepo.get(appId(jobId))!.status).toBe('Applied');
  });

  it('after the tracker sync moved it to Interview: re-prepare, fill, saveDraft, a late confirmation / "did you submit?" never move it back', async () => {
    const w = wire(c);
    const sync = createTrackerSync({ repo: c.appRepo, appendToTracker: (id) => c.service.appendToTracker(id), tracker: c.tracker });
    const jobId = c.addJob();
    await w.call('applications.prepare', { jobId });
    const id = appId(jobId);
    c.service.markFilled(id);
    expect(await w.call('applications.markApplied', { id })).toBe('ok:Applied');
    c.tracker.rows.set(`RZ-${id}`, 'Interview');
    await sync.sync('manual');
    expect(c.appRepo.get(id)!.status).toBe('Interview');

    expect(await w.call('applications.prepare', { jobId })).toBe('FAILED:You already applied to this job.');
    expect(await w.call('applications.fill', { jobId })).toBe('FAILED:This application was already submitted.');
    const d = c.appRepo.draft(id)!;
    expect(await w.call('applications.saveDraft', { applicationId: id, edits: { coverLetter: 'x' } })).toMatch(/^FAILED:This application was already submitted/);
    c.service.markFilled(id);
    c.service.onUnconfirmed(id, 'page_closed');
    expect(await w.call('applications.markApplied', { id })).toBe('ok:Interview');
    expect(await w.raw('applications.pendingConfirmations')).toEqual({ ok: true, data: [] });
    await sync.sync('manual');
    expect(c.appRepo.get(id)!.status).toBe('Interview');
    expect(c.appRepo.draft(id)!.coverLetter).toBe(d.coverLetter);
    expect(c.tracker.rows.size).toBe(1);
  });

  it('markApplied and a tracker sync racing while the tracker was busy: one row, trackerRowId set, Applied', async () => {
    const w = wire(c);
    const sync = createTrackerSync({ repo: c.appRepo, appendToTracker: (id) => c.service.appendToTracker(id), tracker: c.tracker });
    const jobId = c.addJob();
    await w.call('applications.prepare', { jobId });
    const id = appId(jobId);
    c.tracker.failWith = 'busy';
    expect(await w.call('applications.markApplied', { id })).toBe('ok:Applied');
    expect(c.appRepo.get(id)!.trackerRowId).toBeNull();
    c.tracker.failWith = null;
    await Promise.all([sync.sync('manual'), w.call('applications.markApplied', { id }), sync.sync('focus')]);
    expect(c.appRepo.get(id)).toMatchObject({ status: 'Applied', trackerRowId: `RZ-${id}` });
    expect([...c.tracker.rows.keys()]).toEqual([`RZ-${id}`]);
  });
});

describe('B2-A02 (fresh variants): fill and prepare exclude each other through IPC', () => {
  it.each(['ats_form', 'email', 'prepare_only'] as const)('%s: fill sent in the same tick as the prepare is refused; nothing opened or drafted', async (channel) => {
    const w = wire(c);
    const jobId = channel === 'email' ? mailJob(c) : channel === 'prepare_only' ? onlyJob(c) : c.addJob();
    await w.call('applications.prepare', { jobId });
    const g = gate();
    c.tailoring.gate = g.p;
    const [prep, fill] = [w.call('applications.prepare', { jobId }), w.call('applications.fill', { jobId })];
    expect(await fill).toMatch(/being prepared/);
    g.release();
    expect(await prep).toBe('ok:prepared');
    expect(w.opened).toEqual([]);
    expect(c.drafts).toEqual([]);
  });

  it('a prepare is refused while a Gmail draft for that job is being created; afterwards it works', async () => {
    const g = gate();
    const slow = await setup({ gmail: { createDraft: () => g.p.then(() => ({ draftId: 'd', messageId: null })) } });
    try {
      const w = wire(slow);
      const jobId = mailJob(slow);
      await w.call('applications.prepare', { jobId });
      const fill = w.call('applications.fill', { jobId });
      await tick();
      expect(await w.call('applications.prepare', { jobId })).toMatch(/filling this application/);
      g.release();
      expect(await fill).toBe('ok:gmail_draft_created');
      expect(await w.call('applications.prepare', { jobId })).toBe('ok:prepared');
    } finally {
      slow.cleanup();
    }
  });
});

describe('B2-A03 (fresh variants): cap and cooldown under concurrency', () => {
  it('cap 1: a browser fill (fails before acting) and a Gmail draft at once → the draft is refused while the slot is held, then succeeds once it is released', async () => {
    c.settings.discovery.dailySoftCap = 1;
    const g = gate();
    const w = wire(c, { openPage: () => g.p.then(() => Promise.reject(new BrowserUnavailableError('closed'))) });
    const ats = c.addJob();
    const mail = mailJob(c);
    const ats2 = c.addJob();
    for (const j of [ats, mail, ats2]) await w.call('applications.prepare', { jobId: j });
    const first = w.call('applications.fill', { jobId: ats });
    await tick();
    expect(await w.call('applications.fill', { jobId: mail })).toMatch(/today’s limit of 1/);
    g.release();
    expect(await first).toMatch(/^FAILED:/);
    expect(await w.call('applications.fill', { jobId: mail })).toBe('ok:gmail_draft_created');
    expect(c.drafts).toHaveLength(1);
    // The successful draft keeps the slot.
    expect(await w.call('applications.fill', { jobId: ats2 })).toMatch(/today’s limit of 1/);
  });

  it('the slot kept on success survives a restart (a new service on the same DB still refuses)', async () => {
    c.settings.discovery.dailySoftCap = 1;
    const w = wire(c);
    const a = mailJob(c);
    const b = mailJob(c);
    for (const j of [a, b]) await w.call('applications.prepare', { jobId: j });
    expect(await w.call('applications.fill', { jobId: a })).toBe('ok:gmail_draft_created');
    const restarted = createApplicationService({
      repo: c.appRepo,
      jobs: c.repos.jobs,
      tailoring: c.tailoring,
      getProfile: () => ProfileSchema.parse(defaultProfile()),
      tracker: c.tracker,
      settings: { get: () => c.settings },
      artifactsDir: c.artifactsDir,
      gmail: { createDraft: () => Promise.resolve({ draftId: 'x', messageId: null }) },
      now: () => c.clock.now,
    });
    expect(() => restarted.reserveFill(b)).toThrow(/today’s limit of 1/);
  });

  it('cooldown: concurrent Gmail drafts to two postings of one company → one draft', async () => {
    c.settings.discovery.companyCooldownDays = 7;
    const w = wire(c);
    const a = mailJob(c, 'Fabrikam Mail');
    const b = mailJob(c, 'Fabrikam Mail');
    for (const j of [a, b]) await w.call('applications.prepare', { jobId: j });
    const res = await Promise.all([w.call('applications.fill', { jobId: a }), w.call('applications.fill', { jobId: b })]);
    expect(res.filter((r) => r === 'ok:gmail_draft_created')).toHaveLength(1);
    expect(res.find((r) => r !== 'ok:gmail_draft_created')).toMatch(/last 7 days/);
    expect(c.drafts).toHaveLength(1);
  });

  it('cap 3, twelve concurrent Gmail fills in four waves: at most 3 drafts and 3 recorded activities', async () => {
    c.settings.discovery.dailySoftCap = 3;
    const w = wire(c);
    const jobs = Array.from({ length: 12 }, () => mailJob(c));
    for (const j of jobs) await w.call('applications.prepare', { jobId: j });
    const all: string[] = [];
    for (let i = 0; i < 12; i += 3) all.push(...(await Promise.all(jobs.slice(i, i + 3).map((j) => w.call('applications.fill', { jobId: j })))));
    expect(all.filter((r) => r === 'ok:gmail_draft_created')).toHaveLength(3);
    expect(c.drafts).toHaveLength(3);
    expect(c.appRepo.activitySince('2000-01-01T00:00:00Z')).toHaveLength(3);
  });
});

describe('B2-07 (functional, via the router): "Did you submit?" lifecycle', () => {
  it('each reason is listed for filled applications only; dismiss, markApplied, re-fill (markFilled) and re-prepare clear it', async () => {
    const w = wire(c);
    const jobs = [c.addJob(), c.addJob(), c.addJob()];
    for (const j of jobs) await w.call('applications.prepare', { jobId: j });
    const [a, b, d] = jobs.map(appId) as [number, number, number];
    for (const id of [a, b, d]) c.service.markFilled(id);
    c.service.onUnconfirmed(a, 'page_closed');
    c.service.onUnconfirmed(b, 'timeout');
    c.service.onUnconfirmed(d, 'left_ats');
    const listed = (await w.raw('applications.pendingConfirmations')) as { data: { applicationId: number; reason: string }[] };
    expect(listed.data.map((p) => [p.applicationId, p.reason])).toEqual([[a, 'page_closed'], [b, 'timeout'], [d, 'left_ats']]);

    expect(await w.raw('applications.dismissConfirmation', { applicationId: a })).toEqual({ ok: true, data: { ok: true } });
    expect(c.appRepo.get(a)!.status).toBe('filled');
    // Dismissing again (nothing pending) is still ok.
    expect(await w.raw('applications.dismissConfirmation', { applicationId: a })).toEqual({ ok: true, data: { ok: true } });
    expect(await w.call('applications.markApplied', { id: b })).toBe('ok:Applied');
    await w.call('applications.prepare', { jobId: jobs[2]! });
    expect(c.appRepo.get(d)!.status).toBe('prepared');
    expect(await w.raw('applications.pendingConfirmations')).toEqual({ ok: true, data: [] });

    // A re-fill replaces an unanswered entry; an unconfirmed signal for a `prepared` application is dropped.
    c.service.onUnconfirmed(a, 'timeout');
    c.service.markFilled(a);
    c.service.onUnconfirmed(d, 'page_closed');
    expect(await w.raw('applications.pendingConfirmations')).toEqual({ ok: true, data: [] });
  });

  it('a failed re-prepare (AI error) keeps the unanswered entry: the form may still have been submitted', async () => {
    const w = wire(c);
    const jobId = c.addJob();
    await w.call('applications.prepare', { jobId });
    const id = appId(jobId);
    c.service.markFilled(id);
    c.service.onUnconfirmed(id, 'page_closed');
    c.tailoring.failNext = new Error('provider down');
    expect(await w.call('applications.prepare', { jobId })).toMatch(/^FAILED:/);
    expect(c.appRepo.get(id)!.status).toBe('filled');
    expect(((await w.raw('applications.pendingConfirmations')) as { data: unknown[] }).data).toHaveLength(1);
  });
});

describe('B2-A04 (fresh variants): fuzzy answers across technology / negation, without over-blocking', () => {
  const profile = (): Profile => ProfileSchema.parse({ ...defaultProfile(), contact: { ...defaultProfile().contact, firstName: 'Jordan', lastName: 'Testperson' } });
  const m = (label: string, question: string) => matchField(label, profile(), [{ question, answer: 'ANSWER' }]);

  it.each([
    ['How many years of professional experience do you have with Snowflake in production?', 'How many years of professional experience do you have with BigQuery in production?'],
    ['How many years of professional experience do you have with Salesforce in production?', 'How many years of professional experience do you have with SAP in production?'],
    ['Please describe your experience with Java in a production environment', 'Please describe your experience with JavaScript in a production environment'],
    ['Please describe your experience with Vue in a production environment', 'Please describe your experience with Svelte in a production environment'],
    ['Please describe your experience with Rust in a production environment', 'Please describe your experience with Ruby in a production environment'],
    ['Do you hold a current and valid PMP certification from PMI?', 'Do you hold a current and valid CISSP certification from PMI?'],
    ['Are you able to work professionally and fluently in French at a business level?', 'Are you able to work professionally and fluently in English at a business level?'],
  ])('different terms are not filled: %s', (label, question) => {
    expect(m(label, question).status).not.toBe('matched');
  });

  it.each([
    ['Have you ever been convicted of a criminal offence?', 'Have you never been convicted of a criminal offence?'],
    ['Are you willing to relocate to Toronto for this role?', 'Are you unwilling to relocate to Toronto for this role?'],
    ['Do you currently hold a valid security clearance in Canada?', 'Do you currently hold an invalid security clearance in Canada?'],
    ["Can't you start within two weeks of an offer being made?", 'Can you start within two weeks of an offer being made?'],
  ])('negated pairs are not filled: %s', (label, question) => {
    expect(m(label, question).status).not.toBe('matched');
  });

  it.each([
    ['Years of experience with React?', 'How many years of React experience do you have?'],
    ['How many years of React experience do you have?', 'Years of experience with React?'],
    ['How many years of experience do you have with Node.js in production?', 'How many years of experience do you have with Node in production?'],
    ['How many years of experience do you have with Golang in production?', 'How many years of experience do you have with Go in production?'],
    ['How many years of experience do you have with JavaScript in production?', 'How many years of experience do you have with JS in production?'],
    ['Are you currently able to work in an in-office setting five days?', 'Are you currently able to work in an office setting five days?'],
    ['Have you previously worked for this company or any of its subsidiaries?', 'Have you previously worked for this company or any of its subsidiaries before?'],
  ])('legitimate fuzzy matches still fill: %s', (label, question) => {
    expect(m(label, question)).toMatchObject({ status: 'matched', intent: { text: 'ANSWER' } });
  });

  it('B2-FA01: "C++" and "C#" (and "C") normalize to the same label and are filled as an exact match', () => {
    expect(m('Please describe your experience with C++ in a production environment', 'Please describe your experience with C# in a production environment').status).not.toBe('matched');
  });
  it('B2-FA01: "C" vs "C++" exact-match collision', () => {
    expect(m('How many years of C++ experience do you have?', 'How many years of C experience do you have?').status).not.toBe('matched');
  });

  it('B2-FA02: a different number in a threshold question is filled ("at least 5 years" from the "at least 3 years" answer)', () => {
    expect(m('Do you have at least 5 years of professional experience with React?', 'Do you have at least 3 years of professional experience with React?').status).not.toBe('matched');
  });
  it('B2-FA02: team-size threshold (more than 50 from more than 10)', () => {
    expect(m('Do you have experience leading teams of more than 50 engineers?', 'Do you have experience leading teams of more than 10 engineers?').status).not.toBe('matched');
  });

  it('B2-FA03: over-blocking — a "(Yes/No)" hint in the label blocks an otherwise identical question', () => {
    expect(m('Do you have a valid work permit for Canada? (Yes/No)', 'Do you have a valid work permit for Canada?').status).toBe('matched');
  });
  it('B2-FA03: over-blocking — "No. of years" (number) is read as a negation', () => {
    expect(m('No. of years of professional experience with React', 'Number of years of professional experience with React').status).toBe('matched');
  });

  // Fixer M2-G (round 3): more variants of the three fixes.
  it('normalizeLabel keeps technology punctuation and nothing else', () => {
    expect(normalizeLabel('C++, C#, F#, .NET, ASP.NET and Node.js?')).toBe('c++ c# f# .net asp.net and node.js');
    expect(normalizeLabel('Authorized to work in the U.S.? (e.g. citizen) +1 #hashtag')).toBe('authorized to work in the u s e g citizen 1 hashtag');
    expect(normalizeLabel('No. of years / # of years (Yes/No)')).toBe('number of years number of years');
    expect(numbersIn('k8s, EC2 and S3 for 10+ years, $1,000,000, five offices, 3.0')).toEqual(['10', '1000000', '3', '5']);
  });
  it.each([
    ['Please describe your experience with C++ in a production environment', 'Please describe your experience with C in a production environment'],
    ['Please describe your experience with F# in a production environment', 'Please describe your experience with C# in a production environment'],
    ['Please describe your experience with .NET in a production environment', 'Please describe your experience with Node.js in a production environment'],
    ['How many years of C# experience do you have?', 'How many years of C experience do you have?'],
  ])('B2-FA01: technology punctuation keeps different terms apart: %s', (label, question) => {
    expect(m(label, question).status).not.toBe('matched');
  });
  it.each([
    ['How many years of C++ experience do you have?*', 'how many years of c++ experience do you have'],
    ['Please describe your experience with C# in a production environment', 'Please describe your experience with C# in a production environment.'],
  ])('B2-FA01: the same technology still matches exactly: %s', (label, question) => {
    expect(m(label, question)).toMatchObject({ status: 'matched', intent: { confidence: 1 } });
  });
  it.each([
    ['Do you have at least five years of professional experience with React?', 'Do you have at least 3 years of professional experience with React?'],
    ['Do you have 10+ years of professional experience with React in production?', 'Do you have 1+ years of professional experience with React in production?'],
    ['Have you managed a budget of more than $1,000,000 for a software team?', 'Have you managed a budget of more than $100,000 for a software team?'],
    ['Are you able to work in the office 4 days per week?', 'Are you able to work in the office 2 days per week?'],
  ])('B2-FA02: different numbers are at most a suggestion: %s', (label, question) => {
    const r = m(label, question);
    expect(r.status).toBe('unmatched');
  });
  it.each([
    ['Do you have at least 5 years of professional experience with React?', 'Do you have at least five years of professional experience with React?'],
    ['Have you managed a budget of more than $1,000,000 for a software team?', 'Have you managed a budget of more than $1000000 for a software team?'],
  ])('B2-FA02: the same number written differently still fills: %s', (label, question) => {
    expect(m(label, question)).toMatchObject({ status: 'matched', intent: { text: 'ANSWER' } });
  });
  it.each([
    ['Do you have a valid work permit for Canada? [Y/N]', 'Do you have a valid work permit for Canada?'],
    ['Do you have a valid work permit for Canada? Yes/No', 'Do you have a valid work permit for Canada?'],
    ['# of years of professional experience with React', 'Number of years of professional experience with React'],
    ['Do you have 5 years of experience with React in production environments? If not, explain.', 'Do you have 5 years of experience with React in production environments? Explain.'],
  ])('B2-FA03: answer-format hints, "#"/"No." as number and "If not," are not negations: %s', (label, question) => {
    expect(m(label, question)).toMatchObject({ status: 'matched', intent: { text: 'ANSWER' } });
  });
  it('B2-FA03: a real "no" / "not" still blocks', () => {
    expect(m('Do you have no experience with React?', 'Do you have experience with React?').status).not.toBe('matched');
    expect(m('Are you not legally able to relocate to Toronto? (Yes/No)', 'Are you legally able to relocate to Toronto? (Yes/No)').status).not.toBe('matched');
    expect(m('No. Do you have a criminal record in Canada?', 'Do you have a criminal record in Canada?').status).not.toBe('matched');
  });
});
