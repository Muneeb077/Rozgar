import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADAPTERS } from '../../../src/main/apply/adapters';
import { resolveUploadArtifact, UploadRefusedError } from '../../../src/main/apply/artifacts';
import {
  applyLaunchOptions,
  applyProfileDir,
  BrowserUnavailableError,
  createBrowserHost,
  type BrowserHost,
} from '../../../src/main/apply/browser';
import { isConfirmation } from '../../../src/main/apply/confirmation';
import { applicationFormUrl, detectFillableAts } from '../../../src/main/apply/hosts';
import { createApplyService, type ApplyServiceDeps, type FillContext } from '../../../src/main/apply/service';
import { IpcHandlerError } from '../../../src/main/ipc/router';
import { MINIMAL_PDF, preparedContext } from '../../helpers/apply-fixtures';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rozgar-apply-unit-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('hosts', () => {
  it('only the four exact ATS hosts over plain https are fillable', () => {
    expect(detectFillableAts('https://job-boards.greenhouse.io/x/jobs/1')).toBe('greenhouse');
    expect(detectFillableAts('https://boards.greenhouse.io/x/jobs/1')).toBe('greenhouse');
    expect(detectFillableAts('https://jobs.lever.co/x/y')).toBe('lever');
    expect(detectFillableAts('https://jobs.ashbyhq.com/x/y')).toBe('ashby');
    for (const bad of [
      'http://jobs.lever.co/x/y',
      'https://evil.jobs.lever.co/x/y',
      'https://jobs.lever.co.evil.com/x',
      'https://user:pw@jobs.lever.co/x',
      'https://jobs.lever.co:8443/x',
      'https://greenhouse.io/x',
      'https://acme.myworkdayjobs.com/x',
      'not a url',
    ]) {
      expect(detectFillableAts(bad), bad).toBeNull();
    }
  });

  it('maps posting URLs to their form page; non-postings are null', () => {
    const lever = 'https://jobs.lever.co/acme/ccdecc93-aef2-4b2b-a981-6843f3c16221';
    expect(applicationFormUrl(lever)).toBe(`${lever}/apply`);
    expect(applicationFormUrl(`${lever}/apply`)).toBe(`${lever}/apply`);
    const ashby = 'https://jobs.ashbyhq.com/acme/7133d205-5421-4336-a8e2-6037b5f55073';
    expect(applicationFormUrl(ashby)).toBe(`${ashby}/application`);
    expect(applicationFormUrl('https://job-boards.greenhouse.io/acme/jobs/123?gh_src=x')).toBe('https://job-boards.greenhouse.io/acme/jobs/123?gh_src=x');
    expect(applicationFormUrl('https://job-boards.greenhouse.io/acme')).toBeNull();
    expect(applicationFormUrl('https://jobs.lever.co/acme')).toBeNull();
    expect(applicationFormUrl('https://boards.greenhouse.io/embed/job_app?for=acme&token=1')).toBeNull();
  });
});

describe('resolveUploadArtifact (only the generated, ATS-checked PDF of this application)', () => {
  const art = (over: Partial<FillContext['artifacts'][number]> = {}) => ({
    id: 1,
    applicationId: 7,
    kind: 'resume_pdf' as const,
    path: join(dir, 'artifacts', 'r.pdf'),
    sha256: createHash('sha256').update(MINIMAL_PDF).digest('hex'),
    atsReport: { passed: true, pageCount: 1, checks: [] },
    ...over,
  });
  beforeEach(() => {
    rmSync(join(dir, 'artifacts'), { recursive: true, force: true });
    mkdirSync(join(dir, 'artifacts'));
    writeFileSync(join(dir, 'artifacts', 'r.pdf'), MINIMAL_PDF);
  });
  const ad = () => join(dir, 'artifacts');

  it('accepts the valid file', () => {
    expect(resolveUploadArtifact([art()], 7, 'resume_pdf', ad())).toMatch(/r\.pdf$/);
    expect(resolveUploadArtifact([art()], 8, 'resume_pdf', ad())).toBeNull(); // another application's file
    expect(resolveUploadArtifact([art()], 7, 'cover_letter_pdf', ad())).toBeNull();
  });

  it('refuses an ATS-failed resume, a changed file, a non-PDF, or a path outside the artifacts dir', () => {
    expect(() => resolveUploadArtifact([art({ atsReport: { passed: false, pageCount: 3, checks: [] } })], 7, 'resume_pdf', ad())).toThrow(UploadRefusedError);
    expect(() => resolveUploadArtifact([art({ atsReport: null })], 7, 'resume_pdf', ad())).toThrow(UploadRefusedError);
    expect(() => resolveUploadArtifact([art({ sha256: 'a'.repeat(64) })], 7, 'resume_pdf', ad())).toThrow(/changed/);
    writeFileSync(join(dir, 'secret.pdf'), MINIMAL_PDF);
    expect(() => resolveUploadArtifact([art({ path: join(dir, 'secret.pdf') })], 7, 'resume_pdf', ad())).toThrow(/outside/);
    symlinkSync(join(dir, 'secret.pdf'), join(dir, 'artifacts', 'link.pdf'));
    expect(() => resolveUploadArtifact([art({ path: join(dir, 'artifacts', 'link.pdf') })], 7, 'resume_pdf', ad())).toThrow(/outside/);
    expect(() => resolveUploadArtifact([art({ path: join(dir, 'artifacts', '..', 'secret.pdf') })], 7, 'resume_pdf', ad())).toThrow(/outside/);
    writeFileSync(join(dir, 'artifacts', 'r.txt'), MINIMAL_PDF);
    expect(() => resolveUploadArtifact([art({ path: join(dir, 'artifacts', 'r.txt') })], 7, 'resume_pdf', ad())).toThrow(/PDF/);
    writeFileSync(join(dir, 'artifacts', 'fake.pdf'), 'hello world');
    const sha = createHash('sha256').update('hello world').digest('hex');
    expect(() => resolveUploadArtifact([art({ path: join(dir, 'artifacts', 'fake.pdf'), sha256: sha })], 7, 'resume_pdf', ad())).toThrow(/not a PDF/);
    expect(() => resolveUploadArtifact([art({ path: join(dir, 'artifacts', 'missing.pdf') })], 7, 'resume_pdf', ad())).toThrow(/missing/);
  });
});

function fakeContext(): BrowserContext & { emitClose(): void } {
  const handlers: (() => void)[] = [];
  const ctx = {
    on: (ev: string, fn: () => void) => {
      if (ev === 'close') handlers.push(fn);
    },
    pages: () => [],
    close: vi.fn(() => Promise.resolve()),
    emitClose: () => handlers.forEach((h) => h()),
  };
  return ctx as unknown as BrowserContext & { emitClose(): void };
}

describe('createBrowserHost', () => {
  it('launches Chrome headed in userData/apply-browser (0700), sandboxed, no downloads', async () => {
    const launch = vi.fn((_d: string, _o: unknown) => Promise.resolve(fakeContext()));
    const host = createBrowserHost({ userData: dir, launch });
    await expect(host.openPage('https://jobs.lever.co/x/y')).rejects.toThrow(); // fake context has no newPage
    expect(launch).toHaveBeenCalledTimes(1);
    const [profile, opts] = launch.mock.calls[0]!;
    expect(profile).toBe(applyProfileDir(dir));
    expect(profile).toBe(join(dir, 'apply-browser'));
    expect(opts).toEqual(applyLaunchOptions('chrome'));
    expect(opts).toMatchObject({ headless: false, chromiumSandbox: true, acceptDownloads: false, ignoreHTTPSErrors: false, permissions: [] });
    if (process.platform !== 'win32') expect(statSync(profile).mode & 0o777).toBe(0o700);
    expect(host.channel()).toBe('chrome');
  });

  it('falls back to Edge, and reports when neither browser starts (never downloads one)', async () => {
    const launch = vi.fn((_d: string, o: { channel: string }) =>
      o.channel === 'chrome' ? Promise.reject(new Error('Chromium distribution not found')) : Promise.resolve(fakeContext()),
    );
    const host = createBrowserHost({ userData: dir, launch });
    await host.openPage('https://x').catch(() => undefined);
    expect(launch.mock.calls.map((c) => c[1].channel)).toEqual(['chrome', 'msedge']);
    expect(host.channel()).toBe('msedge');

    const none = createBrowserHost({ userData: dir, launch: () => Promise.reject(new Error('not found')) });
    await expect(none.openPage('https://x')).rejects.toBeInstanceOf(BrowserUnavailableError);
  });

  it('relaunches after the user closed the window', async () => {
    const contexts: ReturnType<typeof fakeContext>[] = [];
    const launch = vi.fn(() => {
      const c = fakeContext();
      contexts.push(c);
      return Promise.resolve(c);
    });
    const host = createBrowserHost({ userData: dir, launch });
    await host.openPage('https://x').catch(() => undefined);
    await host.openPage('https://x').catch(() => undefined);
    expect(launch).toHaveBeenCalledTimes(1);
    contexts[0]!.emitClose();
    expect(host.channel()).toBeNull();
    await host.openPage('https://x').catch(() => undefined);
    expect(launch).toHaveBeenCalledTimes(2);
  });
});

describe('isConfirmation', () => {
  const gh = ADAPTERS.greenhouse;
  const state = (o: Partial<{ formPresent: boolean; selectorPresent: boolean; text: string }>) => ({
    formPresent: false,
    selectorPresent: false,
    text: '',
    ...o,
  });
  it('the ATS confirmation path counts on its own', () => {
    expect(isConfirmation(gh, 'https://job-boards.greenhouse.io/acme/jobs/1/confirmation', null)).toBe(true);
    expect(isConfirmation(ADAPTERS.lever, 'https://jobs.lever.co/acme/ccdecc93-aef2-4b2b-a981-6843f3c16221/thanks', null)).toBe(true);
  });
  it('wording counts only once the form is gone, and only on the same ATS host', () => {
    const u = 'https://jobs.ashbyhq.com/acme/7133d205-5421-4336-a8e2-6037b5f55073/application';
    expect(isConfirmation(ADAPTERS.ashby, u, state({ formPresent: true, text: 'Thank you for applying' }))).toBe(false);
    expect(isConfirmation(ADAPTERS.ashby, u, state({ text: 'Thanks for applying!' }))).toBe(true);
    expect(isConfirmation(ADAPTERS.ashby, u, state({ selectorPresent: true }))).toBe(true);
    expect(isConfirmation(ADAPTERS.ashby, u, state({ text: 'Something went wrong' }))).toBe(false);
    expect(isConfirmation(gh, 'https://evil.example/acme/jobs/1/confirmation', null)).toBe(false);
    expect(isConfirmation(gh, 'https://jobs.lever.co/acme/ccdecc93-aef2-4b2b-a981-6843f3c16221/thanks', null)).toBe(false);
  });
});

describe('createApplyService (paths that never open the browser)', () => {
  const noBrowser: BrowserHost = {
    openPage: () => Promise.reject(new Error('browser must not be used')),
    close: () => Promise.resolve(),
    channel: () => null,
  };
  const deps = (ctx: FillContext | null, over: Partial<ApplyServiceDeps> = {}): ApplyServiceDeps => ({
    loadForFill: () => ctx,
    markFilled: () => {
      throw new Error('must not mark filled');
    },
    markApplied: vi.fn(),
    onUnconfirmed: vi.fn(),
    openExternal: vi.fn(() => Promise.resolve({ opened: true })),
    browser: noBrowser,
    artifactsDir: join(dir, 'artifacts'),
    ...over,
  });

  it('refuses unprepared and already-submitted applications', async () => {
    await expect(createApplyService(deps(null)).fill(1)).rejects.toThrow(/Prepare this application first/);
    const ctx = preparedContext(dir, 'https://jobs.lever.co/a/ccdecc93-aef2-4b2b-a981-6843f3c16221', { atsType: 'lever' });
    const applied = { ...ctx, application: { ...ctx.application, status: 'Applied' as const } };
    await expect(createApplyService(deps(applied)).fill(1)).rejects.toThrow(/already submitted/);
    const queued = { ...ctx, application: { ...ctx.application, status: 'queued' as const } };
    await expect(createApplyService(deps(queued)).fill(1)).rejects.toThrow(/Prepare/);
  });

  it('prepare-only: opens the link through openExternal, fills nothing', async () => {
    const ctx = preparedContext(dir, 'https://acme.wd3.myworkdayjobs.com/x', { atsType: 'workday' });
    const openExternal = vi.fn(() => Promise.resolve({ opened: true }));
    const r = await createApplyService(deps(ctx, { openExternal })).fill(ctx.application.jobId);
    expect(r.outcome).toBe('prepare_only');
    expect(openExternal).toHaveBeenCalledWith('https://acme.wd3.myworkdayjobs.com/x');
    // An ats_form channel on a non-allow-listed host is prepare-only too.
    const odd = preparedContext(dir, 'https://careers.example.com/jobs/1?gh_jid=1');
    expect((await createApplyService(deps(odd)).fill(odd.application.jobId)).outcome).toBe('prepare_only');
  });

  it('email channel → Gmail draft hook; refused when not wired', async () => {
    const ctx = preparedContext(dir, 'https://example.com/job');
    const email = { ...ctx, application: { ...ctx.application, channel: 'email' as const } };
    await expect(createApplyService(deps(email)).fill(1)).rejects.toThrow(/not available/);
    const createEmailDraft = vi.fn(() => Promise.resolve());
    const r = await createApplyService(deps(email, { createEmailDraft })).fill(1);
    expect(r.outcome).toBe('gmail_draft_created');
    expect(createEmailDraft).toHaveBeenCalledWith(email);
  });

  it('refuses to fill when the resume fails the upload gate (before any browser use)', async () => {
    const ctx = preparedContext(dir, 'https://jobs.lever.co/a/ccdecc93-aef2-4b2b-a981-6843f3c16221', { atsType: 'lever' });
    const bad = { ...ctx, artifacts: ctx.artifacts.map((a) => ({ ...a, sha256: 'b'.repeat(64) })) };
    await expect(createApplyService(deps(bad)).fill(1)).rejects.toBeInstanceOf(IpcHandlerError);
    const none = { ...ctx, artifacts: [] };
    await expect(createApplyService(deps(none)).fill(1)).rejects.toThrow(/No generated resume/);
  });

  it('a missing browser is a user-facing error', async () => {
    const ctx = preparedContext(dir, 'https://jobs.lever.co/a/ccdecc93-aef2-4b2b-a981-6843f3c16221', { atsType: 'lever' });
    const browser: BrowserHost = { ...noBrowser, openPage: () => Promise.reject(new BrowserUnavailableError('chrome: not found')) };
    await expect(createApplyService(deps(ctx, { browser })).fill(1)).rejects.toThrow(/Google Chrome or Microsoft Edge/);
  });

  it('B2-F09: the unreserved registerApplyHandlers is gone; only registerApplicationHandlers sets applications.fill', async () => {
    const mod: Record<string, unknown> = await import('../../../src/main/apply');
    expect(mod.registerApplyHandlers).toBeUndefined();
  });
});
