/**
 * Synthetic applicant data for the apply orchestrator tests (no real personal data) and a harness
 * that builds the real `createApplyService` + `createBrowserHost` against the local mock ATS server.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import {
  ProfileSchema,
  type Application,
  type Artifact,
  type Profile,
  type ScreeningAnswer,
} from '../../src/shared/contracts';
import { createBrowserHost, type ApplyLaunchOptions, type BrowserHost } from '../../src/main/apply/browser';
import { createApplyService, type ApplyService, type FillContext } from '../../src/main/apply/service';
import type { UnconfirmedReason } from '../../src/main/apply/confirmation';
import { startAtsMockServer, type AtsMockServer, type MockPages } from './ats-mock-server';

export function syntheticProfile(overrides: Partial<Profile> = {}): Profile {
  return ProfileSchema.parse({
    contact: {
      firstName: 'Jordan',
      lastName: 'Testperson',
      email: 'jordan.testperson@example.com',
      phone: '+1 416 555 0100',
      city: 'Toronto',
      province: 'ON',
    },
    workAuthorization: 'citizen',
    requiresSponsorship: false,
    salary: { min: 80000, max: 95000, currency: 'CAD', period: 'year' },
    noticePeriod: '2 weeks',
    links: {
      linkedin: 'https://www.linkedin.com/in/jordan-testperson-example',
      github: 'https://github.com/jordan-testperson-example',
      portfolio: 'https://example.com/jordan',
    },
    savedAnswers: [{ question: 'How did you hear about this job?', answer: 'Company careers page' }],
    ...overrides,
  });
}

export const MINIMAL_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
  'latin1',
);

export interface Harness {
  dir: string;
  server: AtsMockServer;
  host: BrowserHost;
  service: ApplyService;
  pages: Page[];
  contexts: BrowserContext[];
  applied: number[];
  unconfirmed: { id: number; reason: UnconfirmedReason }[];
  opened: string[];
  launches: ApplyLaunchOptions[];
  setContext(ctx: FillContext): void;
  context(): FillContext;
  lastPage(): Page;
  dispose(): Promise<void>;
}

export interface HarnessOptions {
  pages?: MockPages;
  /** Keep the production `headless: false` (a real window opens). */
  headed?: boolean;
  /** Extra Chrome switches, e.g. the e2e net guard's `guardedBrowserArgs()` (B2-R13). */
  browserArgs?: readonly string[];
}

let nextId = 1;

/** A prepared application for `url`, with a real resume PDF in the harness' artifacts dir. */
export function preparedContext(
  dir: string,
  url: string,
  opts: { answers?: { question: string; answer: string }[]; coverLetter?: string | null; atsType?: FillContext['job']['atsType']; profile?: Profile } = {},
): FillContext {
  const id = nextId++;
  const application: Application = {
    id,
    jobId: id,
    channel: opts.atsType === 'workday' || opts.atsType === 'other' ? 'prepare_only' : 'ats_form',
    status: 'prepared',
    preparedAt: new Date().toISOString(),
    appliedAt: null,
    trackerRowId: null,
    revision: 1,
    approvedRevision: 1,
  };
  const artifactsDir = join(dir, 'artifacts');
  mkdirSync(artifactsDir, { recursive: true });
  const pdf = join(artifactsDir, `resume-${id}.pdf`);
  writeFileSync(pdf, MINIMAL_PDF);
  const artifact: Artifact = {
    id,
    applicationId: id,
    kind: 'resume_pdf',
    path: pdf,
    sha256: createHash('sha256').update(MINIMAL_PDF).digest('hex'),
    atsReport: { passed: true, pageCount: 1, checks: [] },
  };
  const answers: ScreeningAnswer[] = (opts.answers ?? []).map((a, i) => ({
    id: i + 1,
    applicationId: id,
    question: a.question,
    answer: a.answer,
    origin: 'ai_draft',
  }));
  return {
    application,
    job: { url, applyUrl: url, applyEmail: null, atsType: opts.atsType ?? 'greenhouse', companyName: 'Example Co', title: 'Developer' },
    profile: opts.profile ?? syntheticProfile(),
    answers,
    artifacts: [artifact],
    coverLetter: opts.coverLetter === undefined ? 'Dear hiring team, I would like to apply. (synthetic test letter)' : opts.coverLetter,
  };
}

export async function createHarness(opts: HarnessOptions = {}): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'rozgar-apply-e2e-'));
  const server = await startAtsMockServer(opts.pages);
  const pages: Page[] = [];
  const contexts: BrowserContext[] = [];
  const applied: number[] = [];
  const unconfirmed: { id: number; reason: UnconfirmedReason }[] = [];
  const opened: string[] = [];
  const launches: ApplyLaunchOptions[] = [];
  let current: FillContext | null = null;

  const real = createBrowserHost({
    userData: join(dir, 'userData'),
    launch: async (profileDir, options) => {
      launches.push(options);
      const ctx = await chromium.launchPersistentContext(profileDir, {
        ...options,
        headless: !opts.headed && !process.env['ROZGAR_E2E_HEADED'],
        // Belt and braces: even a request that escaped the route could not resolve a host. The
        // e2e net guard's switches (proxy + resolver rules) come last and win.
        args: [...(options.args ?? []), '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', ...(opts.browserArgs ?? [])],
      });
      await server.installRoutes(ctx);
      contexts.push(ctx);
      return ctx;
    },
  });
  const host: BrowserHost = {
    ...real,
    async openPage(url) {
      const p = await real.openPage(url);
      pages.push(p);
      return p;
    },
  };
  const service = createApplyService({
    loadForFill: (jobId) => (current && current.application.jobId === jobId ? current : null),
    markFilled: (id) => {
      if (!current || current.application.id !== id) throw new Error('unknown application');
      current = { ...current, application: { ...current.application, status: 'filled' } };
      return current.application;
    },
    markApplied: (id) => {
      applied.push(id);
    },
    onUnconfirmed: (id, reason) => unconfirmed.push({ id, reason }),
    openExternal: (url) => {
      opened.push(url);
      return Promise.resolve({ opened: true });
    },
    browser: host,
    artifactsDir: join(dir, 'artifacts'),
    timings: { optionsTimeoutMs: 2_000 },
    confirmation: { pollMs: 200 },
  });
  return {
    dir,
    server,
    host,
    service,
    pages,
    contexts,
    applied,
    unconfirmed,
    opened,
    launches,
    setContext: (ctx) => {
      current = ctx;
    },
    context: () => {
      if (!current) throw new Error('no context');
      return current;
    },
    lastPage: () => {
      const p = pages.at(-1);
      if (!p) throw new Error('no page opened');
      return p;
    },
    async dispose() {
      await service.dispose();
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
