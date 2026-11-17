/**
 * M2 exit retest (combined tester): fresh variants of B2-F08 (wipe without running services),
 * B2-F09 (a fill that throws at different steps keeps its slot) and the health-check note, against
 * the real apply orchestrator + `applications.*` handlers on a real encrypted DB. Synthetic data,
 * scripted page, no browser, no network.
 */
import { EventEmitter } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { wipeGmail } from '../../../src/main/db/wipe';
import { GMAIL_TOKEN_FILE } from '../../../src/main/gmail';
import { registerApplicationHandlers } from '../../../src/main/applications';
import { ADAPTERS, createApplyService } from '../../../src/main/apply';
import { BrowserUnavailableError, type BrowserHost } from '../../../src/main/apply/browser';
import { IpcHandlerError, type IpcHandlers } from '../../../src/main/ipc/router';
import type { FillResult } from '../../../src/shared/contracts';
import { setup, type Ctx } from '../../integration/m2/helpers';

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
const emailJob = (c: Ctx, company: string) => {
  mailSeq++;
  return c.addJob({ applyUrl: null, url: `https://www.adzuna.ca/details/8${mailSeq}`, applyEmail: `exit${mailSeq}@example.com`, source: 'adzuna', atsType: 'other', companyName: company });
};

type ThrowAt = 'none' | 'first_field' | 'second_field' | 'resume' | 'disarm' | 'scan' | 'arm';

/** A scripted Greenhouse page for the real `fillApplicationForm` that throws at one chosen step. */
function scriptedPage(opts: { healthy: boolean; throwAt: ThrowAt }) {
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
  let fills = 0;
  let url = '';
  const emitter = new EventEmitter();
  const closed = () => Promise.reject(new Error('Target page, context or browser has been closed'));
  const locator = (sel: string): unknown => {
    const anchorIdx = adapter.health.findIndex((a) => a.selector === sel);
    const self = {
      first: () => self,
      waitFor: () => Promise.resolve(),
      count: () => Promise.resolve(anchorIdx >= 0 ? (opts.healthy ? 1 : 0) : /^\[data-rozgar-ref="[^"]+"\]$/.test(sel) ? 1 : 0),
      getAttribute: (name: string) => {
        if (name !== 'data-rozgar-ref' || anchorIdx < 0) return Promise.resolve(null);
        return Promise.resolve(`r${anchors.indexOf(adapter.health[anchorIdx]!)}`);
      },
      fill: (text: string) => {
        fills++;
        if (opts.throwAt === 'first_field' && fills === 1) return closed();
        if (opts.throwAt === 'second_field' && fills === 2) return closed();
        typed.push(`${sel} ${text}`);
        return Promise.resolve();
      },
      inputValue: () => Promise.resolve(''),
      setInputFiles: () => (opts.throwAt === 'resume' ? closed() : Promise.resolve()),
    };
    return self;
  };
  const page = Object.assign(emitter, {
    url: () => url,
    mainFrame: () => null,
    locator,
    evaluate: (fn: { name: string }) => {
      if (fn.name === 'scanFormInPage') return opts.throwAt === 'scan' ? closed() : Promise.resolve(fields);
      if (fn.name === 'removeSubmitBlocker') return opts.throwAt === 'disarm' ? closed() : Promise.resolve(0);
      if (fn.name === 'installSubmitBlocker' || /arm|block/i.test(fn.name)) return opts.throwAt === 'arm' ? closed() : Promise.resolve(undefined);
      if (fn.name === 'readConfirmationState') return Promise.resolve(null);
      return Promise.resolve(undefined);
    },
  });
  const host: Partial<BrowserHost> = {
    openPage: (u: string) => {
      url = u;
      return Promise.resolve(page as never);
    },
  };
  return { host, typed, close: () => emitter.emit('close') };
}

let c: Ctx;
beforeEach(async () => {
  c = await setup();
});
afterEach(() => c.cleanup());

describe('B2-F09 exit: a fill that throws after its first page write keeps its slot, at every step', () => {
  it.each([
    ['first_field', /^browser_filled$/],
    ['second_field', /^browser_filled$/],
    ['resume', /stopped partway/],
    ['disarm', /^browser_filled$/],
  ] as const)('throws at %s → outcome %s, status filled, next fill refused, page watched', async (throwAt, expected) => {
    c.settings.discovery.dailySoftCap = 1;
    c.settings.discovery.companyCooldownDays = 0;
    const page = scriptedPage({ healthy: true, throwAt });
    const h = wire(c, page.host);
    const ats = c.addJob({ companyName: 'Northwind' });
    const mail = emailJob(c, 'Contoso');
    const a = await c.service.prepare(ats);
    await c.service.prepare(mail);
    // A field that throws is caught per field and the removal of the submit blocker cannot throw,
    // so only the resume step escapes as "stopped partway"; every path keeps the slot.
    expect(await outcome(fill(h, ats))).toMatch(expected);
    expect(c.appRepo.get(a.application.id)!.status).toBe('filled');
    expect(await outcome(fill(h, mail))).toMatch(/limit of 1/);
    expect(c.drafts).toEqual([]);
    page.close();
    await tick();
    const listed = await call<{ applicationId: number }[]>(h, 'applications.pendingConfirmations', undefined);
    expect(listed.map((x) => x.applicationId)).toEqual([a.application.id]);
  });

  it('a throw while scanning (before any write) frees the slot and keeps `prepared`', async () => {
    c.settings.discovery.dailySoftCap = 1;
    c.settings.discovery.companyCooldownDays = 0;
    const page = scriptedPage({ healthy: true, throwAt: 'scan' });
    const h = wire(c, page.host);
    const ats = c.addJob({ companyName: 'Northwind' });
    const mail = emailJob(c, 'Contoso');
    const a = await c.service.prepare(ats);
    await c.service.prepare(mail);
    await expect(fill(h, ats)).rejects.toThrow();
    expect(page.typed).toEqual([]);
    expect(c.appRepo.get(a.application.id)!.status).toBe('prepared');
    expect(await outcome(fill(h, mail))).toBe('gmail_draft_created');
  });
});

describe('Health-check note exit: a failed structure check is listed while `prepared`', () => {
  it('each unconfirmed reason path (page closed) lists it; dismiss keeps `prepared`; a later successful fill clears it', async () => {
    const bad = scriptedPage({ healthy: false, throwAt: 'none' });
    const h = wire(c, bad.host);
    const job = c.addJob({ companyName: 'Fabrikam' });
    const a = await c.service.prepare(job);
    const id = a.application.id;
    expect(await outcome(fill(h, job))).toBe('prepare_only');
    bad.close();
    await tick();
    expect(await call<{ applicationId: number }[]>(h, 'applications.pendingConfirmations', undefined)).toMatchObject([{ applicationId: id, reason: 'page_closed' }]);
    await call(h, 'applications.dismissConfirmation', { applicationId: id });
    expect(c.appRepo.get(id)!.status).toBe('prepared');
    expect(await call<unknown[]>(h, 'applications.pendingConfirmations', undefined)).toEqual([]);

    // Watched again, then a healthy fill replaces it with a normal `filled` watch.
    const bad2 = scriptedPage({ healthy: false, throwAt: 'none' });
    const h2 = wire(c, bad2.host);
    expect(await outcome(fill(h2, job))).toBe('prepare_only');
    const good = scriptedPage({ healthy: true, throwAt: 'none' });
    const h3 = wire(c, good.host);
    expect(await outcome(fill(h3, job))).toBe('browser_filled');
    expect(c.appRepo.get(id)!.status).toBe('filled');
    bad2.close();
    await tick();
    // The stale unhealthy page closing does not resurrect a second entry.
    const listed = await call<{ applicationId: number }[]>(h3, 'applications.pendingConfirmations', undefined);
    expect(listed.filter((x) => x.applicationId === id).length).toBeLessThanOrEqual(1);
  });
});

describe('B2-F08 exit: wipe without running services, odd token-file states', () => {
  let d: string;
  beforeEach(() => {
    d = mkdtempSync(join(tmpdir(), 'rozgar-x08-'));
  });
  afterEach(() => {
    try {
      chmodSync(join(d, 'locked'), 0o700);
    } catch {
      /* already gone */
    }
    rmSync(d, { recursive: true, force: true });
  });

  it('a directory, a dangling symlink and an empty file at the token path each report false', async () => {
    const file = join(d, GMAIL_TOKEN_FILE);
    mkdirSync(file);
    expect(await wipeGmail(null, file)).toBe(false);
    rmSync(file, { recursive: true });
    symlinkSync(join(d, 'nowhere'), file);
    expect(await wipeGmail(null, file)).toBe(false);
    rmSync(file);
    writeFileSync(file, '');
    expect(await wipeGmail(null, file)).toBe(false);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a token path that cannot be checked (no search permission) reports false', async () => {
    const sub = join(d, 'locked');
    mkdirSync(sub);
    writeFileSync(join(sub, GMAIL_TOKEN_FILE), '{}');
    chmodSync(sub, 0o000);
    expect(await wipeGmail(null, join(sub, GMAIL_TOKEN_FILE))).toBe(false);
  });

  it('a running service that throws inside wipe is not reported as revoked', async () => {
    const file = join(d, GMAIL_TOKEN_FILE);
    writeFileSync(file, '{}');
    await expect(wipeGmail({ wipe: () => Promise.reject(new Error('boom')) }, file)).rejects.toThrow();
    // The real service's wipe never throws (it catches and reports false); see gmail/service.ts.
    expect(await wipeGmail({ wipe: () => Promise.resolve({ revoked: false }) }, file)).toBe(false);
  });
});
