/**
 * M2 final retest, Tester B: fresh variants for B2-R07 (Job Bank probe budget), B2-R08 (`data.wipe`
 * `gmailRevoked`) and the security side of Fixer M2-D (B2-A03 slot reservation across channels and
 * concurrency; `applications.pendingConfirmations` / `applications.dismissConfirmation` inputs and
 * effects). Synthetic data, fake HTTP / Gmail / browser, no network.
 * Fixer M2-G (round 3) added B2-F08 (wipe without services), B2-F09 (fill that throws after typing)
 * and the health-check note (watched `prepared` applications) at the end.
 */
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createGrowthBudget, probeJobBankEmployers } from '../../../src/main/discovery';
import { createWipeHandler, wipeGmail } from '../../../src/main/db/wipe';
import { GMAIL_TOKEN_FILE } from '../../../src/main/gmail';
import { createDiscoveryRepos } from '../../../src/main/repos';
import { registerApplicationHandlers } from '../../../src/main/applications';
import { ADAPTERS, createApplyService } from '../../../src/main/apply';
import { BrowserUnavailableError, type BrowserHost } from '../../../src/main/apply/browser';
import { createIpcRouter, IpcHandlerError, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import type { FillResult } from '../../../src/shared/contracts';
import { openTestDb } from '../../helpers/discovery-db';
import { FakeHttpClient, makeCtx, respond } from '../../unit/sources/helpers';
import { setup, type Ctx } from '../../integration/m2/helpers';

describe('B2-R07 final: Job Bank probe finds stay inside the run budget (holds)', () => {
  it('with 3 of the budget left, 25 probe hits add exactly 3 boards and stop probing', async () => {
    const t = await openTestDb('rozgar-fb-probe-');
    try {
      const repos = createDiscoveryRepos(t.db.orm);
      const budget = createGrowthBudget(3);
      repos.companies.upsertEmployers(Array.from({ length: 25 }, (_, i) => ({ name: `Final Probe ${String.fromCharCode(97 + i)}co`, discoveredVia: 'jobbank' as const })));
      let requests = 0;
      const http = new FakeHttpClient((req) => {
        requests++;
        return req.url.includes('boards-api.greenhouse.io')
          ? respond({ jobs: [{ id: 1, title: 'Engineer', absolute_url: 'https://job-boards.greenhouse.io/x/jobs/1', location: { name: 'Toronto, ON' }, updated_at: '2026-11-01T00:00:00Z' }], meta: { total: 1 } })
          : respond({}, 404);
      });
      const before = repos.companies.count().boards;
      const out = await probeJobBankEmployers(repos, makeCtx(http), { maxProbesPerRun: 25, probeTtlDays: 90, budget, backlog: repos.backlog });
      expect(repos.companies.count().boards - before).toBe(3);
      expect(out.found).toBe(3);
      expect(budget.remaining).toBe(0);
      // Probing stops once the budget is used: no request for the other 22 employers.
      expect(requests).toBe(3);
    } finally {
      t.cleanup();
    }
  });
});

describe('B2-R08 final: data.wipe reports whether Google revoked the token (holds)', () => {
  const rig = (gmailRevoked: unknown, failDelete = false) => {
    const events: string[] = [];
    const h = createWipeHandler<object>({
      confirm: () => Promise.resolve(true),
      close: () => events.push('close'),
      wipe: () => (failDelete ? Promise.reject(new Error('EPERM')) : Promise.resolve({ gmailRevoked } as { gmailRevoked: boolean })),
      restart: () => events.push('restart'),
      log: { info: () => undefined, warn: (m: string) => events.push(`warn ${m}`), error: () => undefined } as never,
    });
    return { h, events };
  };
  it('false is passed through and logged; the app still restarts', async () => {
    const { h, events } = rig(false);
    expect(await h({})).toEqual({ ok: true, gmailRevoked: false });
    expect(events).toContain('restart');
    expect(events.some((e) => e.includes('did not confirm'))).toBe(true);
  });
  it('only a real `true` reports revoked (no truthy coercion)', async () => {
    expect(await rig(true).h({})).toEqual({ ok: true, gmailRevoked: true });
    expect(await rig('yes').h({})).toEqual({ ok: true, gmailRevoked: false });
    expect(await rig(undefined).h({})).toEqual({ ok: true, gmailRevoked: false });
  });
  it('a failing delete still restarts the app', async () => {
    const { h, events } = rig(true, true);
    await expect(h({})).rejects.toThrow();
    expect(events).toContain('restart');
  });
});

// --- Fixer M2-D: B2-A03 reservation and the B2-07 channels ------------------------------------------

function wire(c: Ctx, browser?: Partial<BrowserHost>) {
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
    openExternal: () => Promise.resolve({ opened: true }),
    createEmailDraft: (ctx) => c.service.createEmailDraft(ctx),
    browser: host,
    artifactsDir: c.artifactsDir,
  });
  const handlers: IpcHandlers = {};
  registerApplicationHandlers(handlers, { applications: c.service, apply });
  return handlers;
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
let mailSeq = 0;
const emailJob = (c: Ctx, company?: string) => {
  mailSeq++;
  return c.addJob({ applyUrl: null, url: `https://www.adzuna.ca/details/9${mailSeq}`, applyEmail: `final${mailSeq}@example.com`, source: 'adzuna', atsType: 'other', companyName: company ?? `Finalmail ${mailSeq}` });
};

let c: Ctx;
beforeEach(async () => {
  c = await setup();
});
afterEach(() => c.cleanup());

describe('B2-A03 final: the reservation holds across channels and concurrency (holds)', () => {
  it('ten concurrent fills of the same email job create one draft', async () => {
    let releaseDraft!: () => void;
    const g = await setup({ gmail: { createDraft: () => new Promise((r) => (releaseDraft = () => r({ id: 'd' } as never))) } });
    try {
      const h = wire(g);
      const job = emailJob(g);
      await g.service.prepare(job);
      const all = Array.from({ length: 10 }, () => outcome(fill(h, job)));
      await tick();
      releaseDraft();
      const r = await Promise.all(all);
      expect(r.filter((x) => x === 'gmail_draft_created')).toHaveLength(1);
      expect(g.appRepo.activitySince('2000-01-01T00:00:00Z')).toHaveLength(1);
    } finally {
      g.cleanup();
    }
  });

  it('at cap 1, a browser fill in progress blocks an email fill of another company and a prepare of its own job', async () => {
    c.settings.discovery.dailySoftCap = 1;
    c.settings.discovery.companyCooldownDays = 0;
    let rejectOpen!: () => void;
    const h = wire(c, { openPage: () => new Promise((_, reject) => (rejectOpen = () => reject(new BrowserUnavailableError('closed')))) });
    const ats = c.addJob({ companyName: 'Fabrikam' });
    const mail = emailJob(c, 'Tailspin');
    await c.service.prepare(ats);
    await c.service.prepare(mail);
    const first = outcome(fill(h, ats));
    await tick();
    expect(await outcome(fill(h, mail))).toMatch(/limit of 1/);
    expect(await outcome(c.service.prepare(ats))).toMatch(/filling this application/);
    expect(c.drafts).toEqual([]);
    rejectOpen();
    expect(await first).toMatch(/neither could be started/);
    // Nothing was filled, so the slot is free again.
    expect(await outcome(fill(h, mail))).toBe('gmail_draft_created');
  });

  it('a fill of an application the user already marked Applied is refused and takes no slot', async () => {
    c.settings.discovery.dailySoftCap = 1;
    c.settings.discovery.companyCooldownDays = 0;
    const h = wire(c);
    const done = emailJob(c);
    const next = emailJob(c);
    const p = await c.service.prepare(done);
    await c.service.markApplied(p.application.id);
    await c.service.prepare(next);
    expect(await outcome(fill(h, done))).toMatch(/already submitted/);
    // The Applied one counts as today's activity (cap 1), so the next fill is refused.
    expect(await outcome(fill(h, next))).toMatch(/limit of 1/);
    expect(c.drafts).toEqual([]);
  });
});

describe('B2-07 final: pendingConfirmations / dismissConfirmation (holds)', () => {
  const trusted = { senderFrame: { url: 'app://rozgar/index.html' } } as unknown as IpcSenderEvent;
  const untrusted = { senderFrame: { url: 'https://evil.example/' } } as unknown as IpcSenderEvent;
  const routed = (h: IpcHandlers) =>
    createIpcRouter({ isTrustedSender: (e) => e.senderFrame?.url === 'app://rozgar/index.html', handlers: h, onInternalError: () => undefined });

  it('rejects malformed ids and untrusted senders', async () => {
    const r = routed(wire(c));
    for (const bad of [{ applicationId: -1 }, { applicationId: 1.5 }, { applicationId: '1' }, { applicationId: Number.NaN }, { applicationId: 2 ** 60 }, { applicationId: null }, [1], 'x']) {
      expect(await r.dispatch('applications.dismissConfirmation', trusted, bad), JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    }
    expect(await r.dispatch('applications.pendingConfirmations', untrusted, undefined)).toMatchObject({ ok: false });
    expect(await r.dispatch('applications.dismissConfirmation', untrusted, { applicationId: 1 })).toMatchObject({ ok: false });
  });

  it('dismissing never changes a status, never touches another entry, and works only on the list', async () => {
    const r = routed(wire(c));
    const a = await c.service.prepare(c.addJob());
    const b = await c.service.prepare(c.addJob());
    const applied = await c.service.prepare(c.addJob());
    const prepared = await c.service.prepare(c.addJob());
    c.service.markFilled(a.application.id);
    c.service.markFilled(b.application.id);
    c.service.onUnconfirmed(a.application.id, 'page_closed');
    c.service.onUnconfirmed(b.application.id, 'timeout');
    await c.service.markApplied(applied.application.id);
    // An Applied or never-filled application is never offered for confirmation.
    c.service.onUnconfirmed(applied.application.id, 'timeout');
    c.service.onUnconfirmed(prepared.application.id, 'timeout');
    const list = (await r.dispatch('applications.pendingConfirmations', trusted, undefined)) as { ok: true; data: { applicationId: number }[] };
    expect(list.data.map((x) => x.applicationId).sort()).toEqual([a.application.id, b.application.id].sort());

    for (const id of [applied.application.id, prepared.application.id, a.application.id]) {
      expect(await r.dispatch('applications.dismissConfirmation', trusted, { applicationId: id })).toEqual({ ok: true, data: { ok: true } });
    }
    expect(c.appRepo.get(applied.application.id)!.status).toBe('Applied');
    expect(c.appRepo.get(prepared.application.id)!.status).toBe('prepared');
    expect(c.appRepo.get(a.application.id)!.status).toBe('filled');
    const after = (await r.dispatch('applications.pendingConfirmations', trusted, undefined)) as { ok: true; data: { applicationId: number }[] };
    expect(after.data.map((x) => x.applicationId)).toEqual([b.application.id]);
    // Only the application the user marked Applied reached the tracker; dismissing appends nothing.
    expect(c.tracker.rows.size).toBe(1);
  });
});

// --- Fixer M2-G (round 3): B2-F08, B2-F09, the health-check note -----------------------------------

/**
 * A scripted Greenhouse page for the real `fillApplicationForm`: the structure check passes (or
 * not), the name/email fields accept typing, and attaching the resume throws (B2-F09).
 */
function scriptedPage(opts: { healthy: boolean; uploadThrows: boolean }) {
  const adapter = ADAPTERS.greenhouse;
  const anchors = adapter.health.filter((a) => a.label);
  const fields = anchors.map((a, i) => ({
    ref: `r${i}`,
    kind: /resume/.test(a.name) ? ('file' as const) : ('text' as const),
    label: a.name,
    required: true,
    options: [],
    multiple: false,
    id: '',
    name: '',
    inputType: 'text',
    hasValue: false,
  }));
  const typed: string[] = [];
  let url = '';
  const emitter = new EventEmitter();
  const locator = (sel: string): unknown => {
    const anchorIdx = adapter.health.findIndex((a) => a.selector === sel);
    const self = {
      first: () => self,
      waitFor: () => Promise.resolve(),
      count: () => Promise.resolve(anchorIdx >= 0 ? (opts.healthy ? 1 : 0) : /^\[data-rozgar-ref="[^"]+"\]$/.test(sel) ? 1 : 0),
      getAttribute: (name: string) => {
        if (name !== 'data-rozgar-ref' || anchorIdx < 0) return Promise.resolve(null);
        const a = adapter.health[anchorIdx]!;
        return Promise.resolve(`r${anchors.indexOf(a)}`);
      },
      fill: (text: string) => {
        typed.push(`${sel} ${text}`);
        return Promise.resolve();
      },
      inputValue: () => Promise.resolve(''),
      setInputFiles: () => (opts.uploadThrows ? Promise.reject(new Error('Target page, context or browser has been closed')) : Promise.resolve()),
    };
    return self;
  };
  const page = Object.assign(emitter, {
    url: () => url,
    mainFrame: () => null,
    locator,
    evaluate: (fn: { name: string }) =>
      Promise.resolve(fn.name === 'scanFormInPage' ? fields : fn.name === 'removeSubmitBlocker' ? 0 : fn.name === 'readConfirmationState' ? null : undefined),
  });
  const host: Partial<BrowserHost> = {
    openPage: (u: string) => {
      url = u;
      return Promise.resolve(page as never);
    },
  };
  return { host, typed, close: () => emitter.emit('close') };
}

describe('B2-F09 (Fixer M2-G): a fill that throws after typing keeps its slot', () => {
  it('at cap 1: typed fields, then the resume upload throws → user-facing error, status filled, the next fill is refused', async () => {
    c.settings.discovery.dailySoftCap = 1;
    c.settings.discovery.companyCooldownDays = 0;
    const page = scriptedPage({ healthy: true, uploadThrows: true });
    const h = wire(c, page.host);
    const ats = c.addJob({ companyName: 'Northwind' });
    const mail = emailJob(c, 'Contoso');
    const a = await c.service.prepare(ats);
    await c.service.prepare(mail);
    expect(await outcome(fill(h, ats))).toMatch(/stopped partway/);
    expect(page.typed.length).toBeGreaterThan(0);
    expect(c.appRepo.get(a.application.id)!.status).toBe('filled');
    expect(c.appRepo.activitySince('2000-01-01T00:00:00Z')).toHaveLength(1);
    // The slot stays taken: the partly filled page counts toward the cap.
    expect(await outcome(fill(h, mail))).toMatch(/limit of 1/);
    expect(c.drafts).toEqual([]);
    // The page is still watched: closing it asks "Did you submit?".
    page.close();
    await tick();
    const listed = await call<{ applicationId: number }[]>(h, 'applications.pendingConfirmations', undefined);
    expect(listed.map((x) => x.applicationId)).toEqual([a.application.id]);
  });

  it('a fill that fails before typing anything (structure check) still frees its slot', async () => {
    c.settings.discovery.dailySoftCap = 1;
    c.settings.discovery.companyCooldownDays = 0;
    const page = scriptedPage({ healthy: false, uploadThrows: true });
    const h = wire(c, page.host);
    const ats = c.addJob({ companyName: 'Northwind' });
    const mail = emailJob(c, 'Contoso');
    await c.service.prepare(ats);
    await c.service.prepare(mail);
    expect(await outcome(fill(h, ats))).toBe('prepare_only');
    expect(page.typed).toEqual([]);
    expect(await outcome(fill(h, mail))).toBe('gmail_draft_created');
  });

  it('the unreserved `registerApplyHandlers` no longer exists', async () => {
    const mod: Record<string, unknown> = await import('../../../src/main/apply');
    expect(mod.registerApplyHandlers).toBeUndefined();
    expect(existsSync(join(__dirname, '../../../src/main/apply/handlers.ts'))).toBe(false);
  });
});

describe('Health-check note (Fixer M2-G): a watched structure-check failure asks "Did you submit?"', () => {
  it('listed while `prepared`; markApplied from there works; a re-prepare clears it', async () => {
    const page = scriptedPage({ healthy: false, uploadThrows: false });
    const h = wire(c, page.host);
    const job = c.addJob();
    const a = await c.service.prepare(job);
    const id = a.application.id;
    expect(await outcome(fill(h, job))).toBe('prepare_only');
    expect(c.appRepo.get(id)!.status).toBe('prepared');
    page.close();
    await tick();
    const listed = await call<{ applicationId: number; reason: string }[]>(h, 'applications.pendingConfirmations', undefined);
    expect(listed).toMatchObject([{ applicationId: id, reason: 'page_closed' }]);
    expect(c.appRepo.get(id)!.status).toBe('prepared');

    // A re-prepare clears it (a new draft, nothing watched).
    await c.service.prepare(job);
    expect(await call<unknown[]>(h, 'applications.pendingConfirmations', undefined)).toEqual([]);

    // Watched again, then "yes, I submitted" from `prepared`.
    const again = scriptedPage({ healthy: false, uploadThrows: false });
    const h2 = wire(c, again.host);
    expect(await outcome(fill(h2, job))).toBe('prepare_only');
    again.close();
    await tick();
    expect((await call<unknown[]>(h2, 'applications.pendingConfirmations', undefined)).length).toBe(1);
    expect((await call<{ status: string }>(h2, 'applications.markApplied', { id })).status).toBe('Applied');
    expect(await call<unknown[]>(h2, 'applications.pendingConfirmations', undefined)).toEqual([]);
    expect(c.tracker.rows.size).toBe(1);
  });

  it('an unwatched `prepared` application is still never listed', async () => {
    const h = wire(c);
    const a = await c.service.prepare(c.addJob());
    c.service.onUnconfirmed(a.application.id, 'timeout');
    expect(await call<unknown[]>(h, 'applications.pendingConfirmations', undefined)).toEqual([]);
  });
});

describe('B2-F08 (Fixer M2-G): wipe without running services', () => {
  let d: string;
  beforeEach(() => {
    d = mkdtempSync(join(tmpdir(), 'rozgar-f08-'));
  });
  afterEach(() => rmSync(d, { recursive: true, force: true }));

  it('a Gmail token file that nothing could revoke reports false; no file reports true', async () => {
    const file = join(d, GMAIL_TOKEN_FILE);
    expect(await wipeGmail(null, file)).toBe(true);
    writeFileSync(file, '{}');
    expect(await wipeGmail(null, file)).toBe(false);
    expect(await wipeGmail(undefined, file)).toBe(false);
  });

  it('with the Gmail service running, its revoke result is passed through (only a real true)', async () => {
    const file = join(d, GMAIL_TOKEN_FILE);
    writeFileSync(file, '{}');
    expect(await wipeGmail({ wipe: () => Promise.resolve({ revoked: true }) }, file)).toBe(true);
    expect(await wipeGmail({ wipe: () => Promise.resolve({ revoked: false }) }, file)).toBe(false);
    expect(await wipeGmail({ wipe: () => Promise.resolve({ revoked: 'yes' as never }) }, file)).toBe(false);
  });

  it('main wires the wipe through it with the userData token file', () => {
    const src = readFileSync(join(__dirname, '../../../src/main/index.ts'), 'utf8');
    expect(src).toMatch(/wipeGmail\(services\?\.gmail, join\(c\.paths\.userData, GMAIL_TOKEN_FILE\)\)/);
    expect(src).not.toMatch(/services\?\.gmail \? .*: true/);
  });
});
