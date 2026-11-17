/**
 * Fixer M2-D (round 2) regression tests: B2-A01 (monotonic status), B2-A02 (no fill while
 * preparing, all channels), B2-A03 (atomic cap/cooldown reservation, released on failure before
 * acting; email fills serialized), B2-04 matcher cases, B2-07 (`applications.pendingConfirmations`
 * / `applications.dismissConfirmation`). Synthetic data, no network, no browser launch.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerApplicationHandlers } from '../../../src/main/applications';
import { createApplyService, matchField } from '../../../src/main/apply';
import { BrowserUnavailableError, type BrowserHost } from '../../../src/main/apply/browser';
import { distinctTerms } from '../../../src/main/apply/text';
import { createIpcRouter, IpcHandlerError, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { channels, defaultProfile, ProfileSchema, type FillResult } from '../../../src/shared/contracts';
import { setup, type Ctx } from './helpers';

const WORKDAY = 'https://acme.wd3.myworkdayjobs.com/en-US/careers/job/Toronto/Dev_R';

function wire(c: Ctx, browser?: Partial<BrowserHost>) {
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
  return { handlers, opened };
}

const call = <T>(h: IpcHandlers, name: string, input: unknown): Promise<T> =>
  Promise.resolve((h as Record<string, (i: unknown, c: unknown) => unknown>)[name]!(input, { event: {} as never }) as T);
const fill = (h: IpcHandlers, jobId: number) => call<FillResult>(h, 'applications.fill', { jobId });

const outcome = async (p: Promise<unknown>): Promise<string> => {
  try {
    const r = (await p) as { outcome?: string };
    return r?.outcome ?? 'resolved';
  } catch (e) {
    expect(e).toBeInstanceOf(IpcHandlerError);
    return `error: ${(e as Error).message}`;
  }
};
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

let c: Ctx;
beforeEach(async () => {
  c = await setup();
});
afterEach(() => c.cleanup());

let mailSeq = 0;
const emailJob = (company?: string) => {
  mailSeq++;
  return c.addJob({
    applyUrl: null,
    url: `https://www.adzuna.ca/details/7${mailSeq}`,
    applyEmail: `jobs${mailSeq}@example.com`,
    source: 'adzuna',
    atsType: 'other',
    companyName: company ?? `Mailco ${mailSeq}`,
  });
};

describe('B2-A01: status is monotonic', () => {
  it('a re-prepare finishing after the user applied leaves Applied, the job applied and the stored draft', async () => {
    const jobId = c.addJob();
    const p = await c.service.prepare(jobId);
    c.service.markFilled(p.application.id);
    const before = c.appRepo.draft(p.application.id)!;
    let release!: () => void;
    c.tailoring.gate = new Promise<void>((r) => (release = r));
    const again = c.service.prepare(jobId);
    await tick();
    await c.service.markApplied(p.application.id);
    release();
    expect(await outcome(again)).toBe('error: You already applied to this job.');
    const after = c.appRepo.draft(p.application.id)!;
    expect(after.application.status).toBe('Applied');
    expect(after.application.preparedAt).toBe(before.application.preparedAt);
    expect(after.artifacts.map((a) => a.path)).toEqual(before.artifacts.map((a) => a.path));
    expect(c.repos.jobs.get(jobId)!.reviewState).toBe('applied');
  });

  it('re-prepare of an applied application is refused', async () => {
    const jobId = c.addJob();
    const p = await c.service.prepare(jobId);
    await c.service.markApplied(p.application.id);
    expect(await outcome(c.service.prepare(jobId))).toBe('error: You already applied to this job.');
  });

  it('repo: writeDraft (compare-and-set) and markFilled never move an Applied application back', async () => {
    const p = await c.service.prepare(c.addJob());
    const id = p.application.id;
    await c.service.markApplied(id);
    const d = c.appRepo.draft(id)!;
    const base = { resume: d.resume!, groundingIssues: [], missingSkills: [], coverLetter: 'x' };
    expect(c.appRepo.writeDraft(id, { ...base, status: 'prepared' })).toBe(false);
    expect(c.appRepo.writeDraft(id, { ...base, expectStatus: 'filled' })).toBe(false);
    c.appRepo.markFilled(id, new Date().toISOString(), 'filled');
    expect(c.appRepo.get(id)!.status).toBe('Applied');
    expect(c.appRepo.draft(id)!.coverLetter).not.toBe('x');
  });

  it('a saveDraft that finishes after the user applied does not reset the status', async () => {
    const jobId = c.addJob();
    const p = await c.service.prepare(jobId);
    c.service.markFilled(p.application.id);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const build = c.tailoring.build.bind(c.tailoring);
    c.tailoring.build = async (resume) => {
      await gate;
      return build(resume);
    };
    const save = c.service.saveDraft(p.application.id, { resume: p.resume });
    await tick();
    await c.service.markApplied(p.application.id);
    release();
    expect(await outcome(save)).toBe('error: This application was already submitted.');
    expect(c.appRepo.get(p.application.id)!.status).toBe('Applied');
  });
});

describe('B2-A02: fill refused while a prepare of the same job runs (every channel)', () => {
  it.each(['ats_form', 'email', 'prepare_only'] as const)('%s', async (channel) => {
    const jobId =
      channel === 'email' ? emailJob() : channel === 'prepare_only' ? c.addJob({ url: `${WORKDAY}1`, applyUrl: `${WORKDAY}1`, atsType: 'workday', source: 'adzuna' }) : c.addJob();
    const w = wire(c);
    await c.service.prepare(jobId);
    let release!: () => void;
    c.tailoring.gate = new Promise<void>((r) => (release = r));
    const again = c.service.prepare(jobId);
    await tick();
    try {
      expect(await outcome(fill(w.handlers, jobId))).toMatch(/being prepared/);
      expect(w.opened).toEqual([]);
      expect(c.drafts).toEqual([]);
    } finally {
      release();
      await again;
    }
    // After the prepare, fill works again.
    expect(await outcome(fill(w.handlers, jobId))).not.toMatch(/being prepared/);
  });

  it('a prepare of a job while its automated fill runs is refused', async () => {
    let releaseOpen!: () => void;
    const w = wire(c, {
      openPage: () => new Promise((_, reject) => (releaseOpen = () => reject(new BrowserUnavailableError('closed')))),
    });
    const jobId = c.addJob();
    await c.service.prepare(jobId);
    const first = fill(w.handlers, jobId);
    await tick();
    expect(await outcome(c.service.prepare(jobId))).toMatch(/filling this application/);
    releaseOpen();
    await outcome(first);
  });
});

describe('B2-A03: atomic cap / cooldown reservation', () => {
  it('concurrent email fills at cap 2 create at most 2 drafts, even when Gmail is slow', async () => {
    const slow = await setup({
      gmail: { createDraft: () => new Promise((r) => setTimeout(() => r({ id: 'd' } as never), 20)) },
    });
    try {
      slow.settings.discovery.dailySoftCap = 2;
      slow.settings.discovery.companyCooldownDays = 0;
      const w = wire(slow);
      const jobs = [1, 2, 3, 4, 5, 6].map((n) =>
        slow.addJob({ applyUrl: null, url: `https://www.adzuna.ca/details/6${n}`, applyEmail: `j${n}@example.com`, source: 'adzuna', atsType: 'other' }),
      );
      for (const j of jobs) await slow.service.prepare(j);
      // Sequential batches of concurrent calls: the cap holds across both.
      const r1 = await Promise.all(jobs.slice(0, 3).map((j) => outcome(fill(w.handlers, j))));
      const r2 = await Promise.all(jobs.slice(3).map((j) => outcome(fill(w.handlers, j))));
      expect([...r1, ...r2].filter((r) => r === 'gmail_draft_created').length).toBeLessThanOrEqual(2);
      expect(slow.appRepo.activitySince('2000-01-01T00:00:00Z').length).toBeLessThanOrEqual(2);
    } finally {
      slow.cleanup();
    }
  });

  it('the company cooldown also counts a fill that is still running', async () => {
    c.settings.discovery.companyCooldownDays = 7;
    c.settings.discovery.dailySoftCap = 20;
    let releaseOpen!: () => void;
    const w = wire(c, {
      openPage: () => new Promise((_, reject) => (releaseOpen = () => reject(new BrowserUnavailableError('closed')))),
    });
    const a = c.addJob({ companyName: 'Contoso', boardSlug: 'contoso' });
    const mail = emailJob('Contoso');
    await c.service.prepare(a);
    await c.service.prepare(mail);
    const first = fill(w.handlers, a);
    await tick();
    expect(await outcome(fill(w.handlers, mail))).toMatch(/last 7 days/);
    expect(c.drafts).toEqual([]);
    releaseOpen();
    await outcome(first);
  });

  it('a fill that fails before acting releases its slot', async () => {
    c.settings.discovery.dailySoftCap = 1;
    c.settings.discovery.companyCooldownDays = 0;
    const w = wire(c);
    const ats = c.addJob();
    const mail = emailJob();
    await c.service.prepare(ats);
    await c.service.prepare(mail);
    // The browser is unavailable: nothing was filled.
    expect(await outcome(fill(w.handlers, ats))).toMatch(/neither could be started/);
    expect(await outcome(fill(w.handlers, mail))).toBe('gmail_draft_created');
    // Now the cap is really used.
    expect(await outcome(fill(w.handlers, ats))).toMatch(/today’s limit of 1/);
  });

  it('a Gmail failure releases the slot', async () => {
    let fail = true;
    const g = await setup({
      gmail: {
        createDraft: () => (fail ? Promise.reject(new Error('offline')) : Promise.resolve({ id: 'd' } as never)),
      },
    });
    try {
      g.settings.discovery.dailySoftCap = 1;
      g.settings.discovery.companyCooldownDays = 0;
      const w = wire(g);
      const ids = [1, 2].map((n) =>
        g.addJob({ applyUrl: null, url: `https://www.adzuna.ca/details/5${n}`, applyEmail: `k${n}@example.com`, source: 'adzuna', atsType: 'other' }),
      );
      for (const j of ids) await g.service.prepare(j);
      expect(await outcome(fill(w.handlers, ids[0]!))).toMatch(/^error: /);
      fail = false;
      expect(await outcome(fill(w.handlers, ids[1]!))).toBe('gmail_draft_created');
    } finally {
      g.cleanup();
    }
  });

  it('email fills are serialized: a second concurrent one is refused as busy', async () => {
    let releaseDraft!: () => void;
    const g = await setup({
      gmail: { createDraft: () => new Promise((r) => (releaseDraft = () => r({ id: 'd' } as never))) },
    });
    try {
      g.settings.discovery.companyCooldownDays = 0;
      const w = wire(g);
      const ids = [1, 2].map((n) =>
        g.addJob({ applyUrl: null, url: `https://www.adzuna.ca/details/4${n}`, applyEmail: `m${n}@example.com`, source: 'adzuna', atsType: 'other' }),
      );
      for (const j of ids) await g.service.prepare(j);
      const first = fill(w.handlers, ids[0]!);
      await tick();
      expect(await outcome(fill(w.handlers, ids[1]!))).toMatch(/already filling/);
      releaseDraft();
      expect(await outcome(first)).toBe('gmail_draft_created');
    } finally {
      g.cleanup();
    }
  });
});

describe('B2-A04: fuzzy answers never cross distinct terms', () => {
  const profile = () => ProfileSchema.parse({ ...defaultProfile(), contact: { ...defaultProfile().contact, firstName: 'Jordan', lastName: 'Testperson' } });
  const m = (label: string, question: string) => matchField(label, profile(), [{ question, answer: 'A' }]);

  it.each([
    ['How many years of experience do you have with Angular?', 'How many years of experience do you have with React?'],
    ['Years of professional Python experience in production', 'Years of professional Java experience in production'],
    ['Describe your experience building apps with React Native', 'Describe your experience building apps with React'],
    ['Describe your production experience with Kubernetes clusters', 'Describe your production experience with Docker clusters'],
    ['Describe your production experience running PostgreSQL', 'Describe your production experience running MySQL'],
  ])('technology: %s', (label, question) => {
    expect(m(label, question).status).not.toBe('matched');
    expect(m(label, question)).toMatchObject({ suggestion: { question } });
  });

  it.each([
    ['Are you not currently employed?', 'Are you currently employed?'],
    ['Have you never worked remotely full time?', 'Have you worked remotely full time?'],
    ['Do you have no professional references available?', 'Do you have professional references available?'],
    ["Don't you hold a valid driver licence today?", 'Do you hold a valid driver licence today?'],
    ['Are you currently unemployed and available?', 'Are you currently employed and available?'],
    ['Have you worked in a non-technical support role?', 'Have you worked in a technical support role?'],
  ])('negation: %s', (label, question) => {
    expect(m(label, question).status).not.toBe('matched');
  });

  it('aliases and same terms still match; an unblocked lower candidate is used', () => {
    expect(distinctTerms('Years of experience with k8s in production?', 'Years of Kubernetes experience in production')).toBe(false);
    expect(m('Describe largest distributed system built', 'Describe largest distributed platform built').status).toBe('matched');
    expect(m('How many years of React experience do you have professionally?', 'How many years of React experience do you have?').status).toBe('matched');
    const r = matchField('How many years of experience do you have with Angular?', profile(), [
      { question: 'How many years of experience do you have with React?', answer: 'R' },
      { question: 'How many years of experience have you got with Angular?', answer: 'NG' },
    ]);
    expect(r).toMatchObject({ status: 'matched', intent: { text: 'NG' } });
  });
});

describe('B2-07: "Did you submit?" over IPC', () => {
  const trusted = { senderFrame: { url: 'app://rozgar/index.html' } } as unknown as IpcSenderEvent;
  const routed = (h: IpcHandlers) =>
    createIpcRouter({ isTrustedSender: (e) => e.senderFrame?.url === 'app://rozgar/index.html', handlers: h, onInternalError: () => undefined });

  it('lists unconfirmed fills; "yes" = markApplied; "no" = dismiss, which keeps the application filled', async () => {
    const w = wire(c);
    const r = routed(w.handlers);
    const a = await c.service.prepare(c.addJob());
    const b = await c.service.prepare(c.addJob());
    c.service.markFilled(a.application.id);
    c.service.markFilled(b.application.id);
    c.service.onUnconfirmed(a.application.id, 'page_closed');
    c.service.onUnconfirmed(b.application.id, 'timeout');

    const listed = await r.dispatch('applications.pendingConfirmations', trusted, undefined);
    expect(listed).toEqual({
      ok: true,
      data: [
        { applicationId: a.application.id, reason: 'page_closed', at: c.clock.now.toISOString() },
        { applicationId: b.application.id, reason: 'timeout', at: c.clock.now.toISOString() },
      ],
    });

    await r.dispatch('applications.markApplied', trusted, { id: a.application.id });
    expect(await r.dispatch('applications.dismissConfirmation', trusted, { applicationId: b.application.id })).toEqual({ ok: true, data: { ok: true } });
    expect(await r.dispatch('applications.pendingConfirmations', trusted, undefined)).toEqual({ ok: true, data: [] });
    expect(c.appRepo.get(a.application.id)!.status).toBe('Applied');
    expect(c.appRepo.get(b.application.id)!.status).toBe('filled');
  });

  it('validates inputs: no argument for the list; a positive id for dismiss; unknown applications refused', async () => {
    const r = routed(wire(c).handlers);
    expect(await r.dispatch('applications.pendingConfirmations', trusted, { x: 1 })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    for (const bad of [undefined, {}, { applicationId: 0 }, { applicationId: 'x' }, { applicationId: 1, extra: true }]) {
      expect(await r.dispatch('applications.dismissConfirmation', trusted, bad)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    }
    expect(await r.dispatch('applications.dismissConfirmation', trusted, { applicationId: 999 })).toMatchObject({ ok: false, error: { code: 'FAILED' } });
    const out = channels['applications.pendingConfirmations'].output;
    expect(out.safeParse([{ applicationId: 1, reason: 'clicked', at: '2026-11-16T15:00:00.000Z' }]).success).toBe(false);
    expect(out.safeParse([{ applicationId: 1, reason: 'timeout', at: '2026-11-16T15:00:00.000Z', extra: 1 }]).success).toBe(false);
  });

  it('a new fill or a re-prepare replaces an old unanswered entry', async () => {
    const jobId = c.addJob();
    const a = await c.service.prepare(jobId);
    c.service.markFilled(a.application.id);
    c.service.onUnconfirmed(a.application.id, 'left_ats');
    expect(c.service.pendingConfirmations()).toHaveLength(1);
    c.service.markFilled(a.application.id);
    expect(c.service.pendingConfirmations()).toEqual([]);
    c.service.onUnconfirmed(a.application.id, 'left_ats');
    await c.service.prepare(jobId);
    expect(c.service.pendingConfirmations()).toEqual([]);
  });
});
