/**
 * M2-5 test setup: a real encrypted DB, a stored job, and fakes for tailoring / tracker / Gmail.
 * Synthetic data only.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AtsReport, GroundingIssue, Job, Settings, TailoredResume } from '../../../src/shared/contracts';
import { defaultSettings } from '../../../src/shared/contracts';
import { createApplicationRepo, createApplicationService, type ApplicationService, type ApplicationServiceDeps } from '../../../src/main/applications';
import { createFieldCipher } from '../../../src/main/db/field-crypto';
import type { CreatedDraft, DraftInput } from '../../../src/main/gmail';
import { createDiscoveryRepos, type DiscoveryRepos } from '../../../src/main/repos';
import type { PrepareResult, TailoringService } from '../../../src/main/tailoring';
import type { TrackerFailureReason, TrackerService } from '../../../src/main/tracker';
import { MINIMAL_PDF } from '../../helpers/apply-fixtures';
import { makeJob, openTestDb, type TestDb } from '../../helpers/discovery-db';

export const PASSED: AtsReport = { passed: true, pageCount: 1, checks: [{ name: 'single_page', passed: true, detail: 'ok' }] };

export function resumeFor(jobId: number): TailoredResume {
  return { jobId, sections: [{ section: 'experience', items: [{ itemId: 'exp-acme-2024', bullets: [{ text: 'Built a dashboard.', sourceItemId: 'exp-acme-2024.b1' }] }] }], skills: ['TypeScript'] };
}

export interface FakeTailoring extends Pick<TailoringService, 'prepare' | 'verify' | 'build'> {
  calls: number;
  /** Next prepare: fail with this error. */
  failNext: Error | null;
  /** Next builds: not passing ATS. */
  atsFails: boolean;
  /** Delay prepare until released. */
  gate: Promise<void> | null;
}

export function fakeTailoring(): FakeTailoring {
  const issue: GroundingIssue = { kind: 'unsupported_skill', sourceItemId: 'exp-acme-2024.b1', text: 'Used Kubernetes', detail: 'Kubernetes', resolution: 'reverted_to_original' };
  const t: FakeTailoring = {
    calls: 0,
    failNext: null,
    atsFails: false,
    gate: null,
    async prepare(job) {
      t.calls++;
      if (t.gate) await t.gate;
      if (t.failNext) {
        const e = t.failNext;
        t.failNext = null;
        throw e;
      }
      const resume = resumeFor(job.id);
      const report = t.atsFails ? { ...PASSED, passed: false } : PASSED;
      const result: PrepareResult = {
        match: null,
        missingSkills: ['Go'],
        resume,
        groundingIssues: [issue],
        build: { result: { ok: true, tex: '\\documentclass{article}', pdf: new Uint8Array(MINIMAL_PDF), report, warnings: [] }, selection: { sections: resume.sections, skills: resume.skills }, dropped: [] },
        coverLetter: { text: 'Dear Hiring Manager,\n\nI build dashboards.\n\nSincerely,\nJordan Testperson', issues: [], model: 'mock' },
        answers: { answers: [{ question: 'Are you legally entitled to work in Canada?', answer: 'Yes', origin: 'profile', needsReview: true, field: null }], issues: [] },
      };
      return result;
    },
    verify(resume) {
      return { resume, issues: [] };
    },
    build(resume) {
      return Promise.resolve({ result: { ok: true, tex: '\\documentclass{article}', pdf: new Uint8Array(MINIMAL_PDF), report: PASSED, warnings: [] }, selection: resume, dropped: [], resume });
    },
  };
  return t;
}

export interface FakeTracker extends Pick<TrackerService, 'appendApplied' | 'readStatuses'> {
  rows: Map<string, string>;
  failWith: TrackerFailureReason | null;
  appends: number;
}

export function fakeTracker(): FakeTracker {
  const t: FakeTracker = {
    rows: new Map(),
    failWith: null,
    appends: 0,
    appendApplied(row) {
      t.appends++;
      if (t.failWith) return Promise.resolve({ ok: false, reason: t.failWith, message: `tracker ${t.failWith}`, path: '/x/Tracker.xlsx' });
      const appended = !t.rows.has(row.rozgarId);
      if (appended) t.rows.set(row.rozgarId, 'Applied');
      return Promise.resolve({ ok: true, value: { appended, row: t.rows.size + 1, created: false }, path: '/x/Tracker.xlsx', warnings: [] });
    },
    readStatuses() {
      if (t.failWith) return Promise.resolve({ ok: false, reason: t.failWith, message: `tracker ${t.failWith}`, path: '/x/Tracker.xlsx' });
      return Promise.resolve({ ok: true, value: { statuses: new Map(t.rows) as never, issues: [], issueCount: 0, rowCount: t.rows.size }, path: '/x/Tracker.xlsx', warnings: [] });
    },
  };
  return t;
}

export interface Ctx {
  t: TestDb;
  repos: DiscoveryRepos;
  appRepo: ReturnType<typeof createApplicationRepo>;
  tailoring: FakeTailoring;
  tracker: FakeTracker;
  drafts: DraftInput[];
  unconfirmed: Array<[number, string]>;
  settings: Settings;
  clock: { now: Date };
  artifactsDir: string;
  service: ApplicationService;
  addJob(overrides?: Partial<Job>): number;
  cleanup(): void;
}

/**
 * The M2 suites predate the M3-0b approval gate: with `autoApprove` (default) the user approves every
 * prepared / saved draft right away, so those tests keep exercising what they were written for. Gate
 * tests pass `{ autoApprove: false }` and call `service.approve` themselves.
 */
export function withAutoApprove(service: ApplicationService): ApplicationService {
  const approve = <T extends { application: { id: number; revision: number } }>(p: T): T => {
    try {
      return { ...p, application: service.approve(p.application.id, p.application.revision) };
    } catch {
      return p;
    }
  };
  return {
    ...service,
    prepare: async (jobId) => approve(await service.prepare(jobId)),
    saveDraft: async (id, edits) => approve(await service.saveDraft(id, edits)),
  };
}

export async function setup(overrides: Partial<ApplicationServiceDeps> = {}, options: { autoApprove?: boolean } = {}): Promise<Ctx> {
  const t = await openTestDb('rozgar-m25-');
  const repos = createDiscoveryRepos(t.db.orm);
  const appRepo = createApplicationRepo(t.db.orm, testCipher());
  const tailoring = fakeTailoring();
  const tracker = fakeTracker();
  const drafts: DraftInput[] = [];
  const unconfirmed: Array<[number, string]> = [];
  const settings = defaultSettings();
  const clock = { now: new Date('2026-11-16T15:00:00Z') };
  const artifactsDir = join(t.db.sqlite.name, '..', '..', 'artifacts');
  mkdirSync(artifactsDir, { recursive: true });
  let seq = 0;
  const raw = createApplicationService({
    repo: appRepo,
    jobs: repos.jobs,
    tailoring,
    getProfile: () => ({ ...defaultProfileFor() }),
    tracker,
    settings: { get: () => settings },
    artifactsDir,
    gmail: {
      createDraft(input): Promise<CreatedDraft> {
        drafts.push(input);
        return Promise.resolve({ id: `d-${drafts.length}` } as unknown as CreatedDraft);
      },
    },
    notifyUnconfirmed: (id, reason) => unconfirmed.push([id, reason]),
    now: () => clock.now,
    ...overrides,
  });
  const service = options.autoApprove === false ? raw : withAutoApprove(raw);
  return {
    t,
    repos,
    appRepo,
    tailoring,
    tracker,
    drafts,
    unconfirmed,
    settings,
    clock,
    artifactsDir,
    service,
    addJob(o = {}) {
      seq++;
      const company = o.companyName ?? `Acme ${seq}`;
      const slug = (o.boardSlug ?? company.toLowerCase().replace(/[^a-z0-9]/g, '')) || `c${seq}`;
      const { id: companyId } = repos.companies.upsertBoard({ name: company, atsType: 'greenhouse', boardSlug: slug, discoveredVia: 'seed' });
      const job = makeJob({ externalId: `j${seq}-${randomBytes(3).toString('hex')}`, companyName: company, boardSlug: slug, ...o });
      const url = o.url ?? `https://boards.greenhouse.io/${slug}/jobs/${1000 + seq}`;
      const res = repos.jobs.upsertMany([{ job: { ...job, url, applyUrl: o.applyUrl === undefined ? url : o.applyUrl }, companyId }], clock.now.toISOString());
      return res.inserted[0]!.id;
    },
    cleanup: () => t.cleanup(),
  };
}

function defaultProfileFor() {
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

export const testCipher = () => createFieldCipher(randomBytes(32));
