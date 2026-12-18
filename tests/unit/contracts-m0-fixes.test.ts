/**
 * Regression tests for the M0 round-1 contract fixes (docs/loop/M0/BUGS.md, "Round 1 triage").
 * Bug ids refer to BUGS.md / bugs-testerA.md.
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  BoardSlugSchema,
  COMPANY_SOURCE_IDS,
  CompanyCandidateSchema,
  CompanySchema,
  HttpsUrlSchema,
  JobFilterSchema,
  SOURCE_IDS,
  SettingsSchema,
  SourceIdSchema,
  channels,
  companyNameKey,
  defaultSettings,
  isPublicHostname,
  type CompanySource,
  type HttpResponse,
  type LlmResponse,
  type LlmUsage,
} from '../../src/shared/contracts';
import * as db from '../../src/main/db/schema';
import { getTableConfig } from 'drizzle-orm/sqlite-core';

describe('B0-01: content pool create/remove', () => {
  const create = channels['content.create'].input;

  it('content.create takes an item without id/source and fills defaults', () => {
    expect(create.parse({ section: 'skills', text: 'TypeScript' })).toEqual({
      parentId: null,
      section: 'skills',
      text: 'TypeScript',
      fields: {},
      locked: false,
      pinned: false,
    });
  });

  it('content.create rejects id, source and unknown keys', () => {
    expect(create.safeParse({ section: 'skills', id: 'x' }).success).toBe(false);
    expect(create.safeParse({ section: 'skills', source: { kind: 'tex', ref: 'r.tex:1' } }).success).toBe(false);
    expect(create.safeParse({ text: 'no section' }).success).toBe(false);
    expect(create.safeParse({ section: 'skills', parentId: '../x' }).success).toBe(false);
  });

  it('content.remove takes a valid content item id only', () => {
    const remove = channels['content.remove'].input;
    expect(remove.safeParse({ id: 'exp-acme-2024.b3' }).success).toBe(true);
    expect(remove.safeParse({ id: '' }).success).toBe(false);
    expect(remove.safeParse({ id: 'x', cascade: false }).success).toBe(false);
  });
});

describe('B0-A02: applications.saveDraft', () => {
  const input = channels['applications.saveDraft'].input;
  const resume = { jobId: 1, sections: [], skills: ['TypeScript'] };

  it('accepts resume, cover letter and answer edits', () => {
    expect(
      input.safeParse({
        applicationId: 7,
        edits: { resume, coverLetter: 'Dear team', answers: [{ id: 3, answer: 'Yes' }] },
      }).success,
    ).toBe(true);
    expect(input.safeParse({ applicationId: 7, edits: { coverLetter: '' } }).success).toBe(true);
  });

  it('rejects empty edits, answer origin overrides and unknown keys', () => {
    expect(input.safeParse({ applicationId: 7, edits: {} }).success).toBe(false);
    expect(
      input.safeParse({ applicationId: 7, edits: { answers: [{ id: 3, answer: 'x', origin: 'profile' }] } }).success,
    ).toBe(false);
    expect(input.safeParse({ applicationId: 7, edits: { coverLetter: 'x' }, submit: true }).success).toBe(false);
    expect(input.safeParse({ applicationId: 0, edits: { coverLetter: 'x' } }).success).toBe(false);
  });
});

describe('B0-A03: observability channels', () => {
  it('discovery.history defaults its limit and caps it', () => {
    const input = channels['discovery.history'].input;
    expect(input.parse(undefined)).toEqual({ limit: 20 });
    expect(input.parse({ limit: 5 })).toEqual({ limit: 5 });
    expect(input.safeParse({ limit: 1000 }).success).toBe(false);
    expect(input.safeParse({ limit: 0 }).success).toBe(false);
  });

  it('a run summary carries per-source counts and quota', () => {
    const out = channels['discovery.history'].output;
    const run = {
      runId: 'r1',
      trigger: 'schedule',
      state: 'succeeded',
      startedAt: '2026-11-10T09:00:00.000Z',
      finishedAt: '2026-11-10T09:02:00.000Z',
      jobsFound: 40,
      jobsNew: 12,
      perSource: [
        { source: 'adzuna', fetched: 30, new: 10, errors: 0, quotaRemaining: 220 },
        { source: 'jobbank', fetched: 15, new: 2, errors: 1, quotaRemaining: null },
      ],
      errors: [{ component: 'tracker', message: 'Tracker.xlsx is locked' }],
    };
    expect(out.safeParse([run]).success).toBe(true);
  });

  it('discovery errors name any component, not only a source', () => {
    const status = channels['discovery.status'].output;
    const base = {
      state: 'error',
      runId: 'r1',
      startedAt: null,
      finishedAt: null,
      progress: { sourcesDone: 0, sourcesTotal: 0, jobsFound: 0, jobsNew: 0 },
      nextRunAt: null,
    };
    for (const component of ['greenhouse', 'tracker', 'scoring', 'llm']) {
      expect(status.safeParse({ ...base, errors: [{ component, message: 'x' }] }).success, component).toBe(true);
    }
    expect(status.safeParse({ ...base, errors: [{ source: 'greenhouse', message: 'x' }] }).success).toBe(false);
  });

  it('ai.usage takes an ordered, bounded day range', () => {
    const input = channels['ai.usage'].input;
    expect(input.safeParse({ from: '2026-11-01', to: '2026-11-10' }).success).toBe(true);
    expect(input.safeParse({ from: '2026-11-10', to: '2026-11-01' }).success).toBe(false);
    expect(input.safeParse({ from: '2020-01-01', to: '2026-11-10' }).success).toBe(false);
    expect(input.safeParse({ from: '2026-11-01T00:00:00Z', to: '2026-11-10' }).success).toBe(false);
    expect(
      channels['ai.usage'].output.safeParse({
        rows: [
          {
            day: '2026-11-10',
            provider: 'claude',
            model: 'claude-haiku',
            task: 'score',
            requests: 3,
            inputTokens: 1000,
            outputTokens: 200,
            cacheReadTokens: 800,
            cacheWriteTokens: 0,
            estimatedCostUsd: 0.01,
          },
        ],
        totalEstimatedCostUsd: 0.01,
      }).success,
    ).toBe(true);
  });

  it('ai.previewRequest takes an application id and a task', () => {
    const input = channels['ai.previewRequest'].input;
    expect(input.safeParse({ applicationId: 1, task: 'cover_letter' }).success).toBe(true);
    expect(input.safeParse({ applicationId: 1, task: 'chat' }).success).toBe(false);
    expect(input.safeParse({ applicationId: 1, task: 'tailor', system: 'override' }).success).toBe(false);
  });
});

describe('B0-A04: LlmResponse reports the model and cache usage', () => {
  it('has model and optional cache token counts', () => {
    expectTypeOf<LlmResponse<unknown>>().toHaveProperty('model').toEqualTypeOf<string>();
    expectTypeOf<LlmUsage>().toHaveProperty('cacheReadTokens').toEqualTypeOf<number | undefined>();
    expectTypeOf<LlmUsage>().toHaveProperty('cacheWriteTokens').toEqualTypeOf<number | undefined>();
    const r: LlmResponse<{ ok: true }> = {
      data: { ok: true },
      model: 'claude-sonnet',
      usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 8 },
    };
    expect(r.model).toBe('claude-sonnet');
  });
});

describe('B0-A05: Job Bank is a company source, not a job source', () => {
  it('jobbank is not a job SourceId or job filter option', () => {
    expect(SOURCE_IDS).not.toContain('jobbank');
    expect(SourceIdSchema.safeParse('jobbank').success).toBe(false);
    expect(JobFilterSchema.safeParse({ sources: ['jobbank'] }).success).toBe(false);
    expect(COMPANY_SOURCE_IDS).toContain('jobbank');
  });

  it('jobbank keeps its settings toggle', () => {
    expect(defaultSettings().discovery.sources.jobbank).toEqual({ enabled: true });
  });

  it('a CompanySource is implementable and yields validated candidates', async () => {
    const source: CompanySource = {
      id: 'jobbank',
      fetchCompanies: () =>
        Promise.resolve([CompanyCandidateSchema.parse({ name: 'Acme', atsType: 'greenhouse', boardSlug: 'Acme' })]),
    };
    const out = await source.fetchCompanies({
      http: {
        getJson: () => Promise.reject(new Error('unused')),
        postJson: () => Promise.reject(new Error('unused')),
        postForm: () => Promise.reject(new Error('unused')),
        getText: () => Promise.reject(new Error('unused')),
      },
      signal: new AbortController().signal,
      now: () => new Date(),
    });
    expect(out).toEqual([{ name: 'Acme', atsType: 'greenhouse', boardSlug: 'acme' }]);
  });
});

describe('B0-A06: company dedupe keys', () => {
  it('board slugs are normalized to lower case', () => {
    expect(BoardSlugSchema.parse('Stripe')).toBe('stripe');
    expect(BoardSlugSchema.safeParse('../x').success).toBe(false);
  });

  it('companyNameKey normalizes case, punctuation and whitespace', () => {
    expect(companyNameKey('Acme, Inc.')).toBe('acme inc');
    expect(companyNameKey('  ACME   inc ')).toBe('acme inc');
    expect(companyNameKey('Société Générale')).toBe('société générale');
  });

  it('Company carries nameKey; non-normalized keys are rejected', () => {
    const company = {
      id: 1,
      name: 'Acme, Inc.',
      nameKey: 'acme inc',
      atsType: 'workday',
      boardSlug: null,
      discoveredVia: 'adzuna',
      lastPolledAt: null,
      archivedAt: null,
      // M5-0 watch fields (the 0010 column defaults).
      boardRef: null,
      careersUrl: null,
      website: null,
      province: null,
      city: null,
      linkTypeHint: null,
      watchMode: 'board',
      enabled: true,
      watchStatus: 'ok',
      watchStatusReason: null,
      importBatchId: null,
    };
    expect(CompanySchema.safeParse(company).success).toBe(true);
    expect(CompanySchema.safeParse({ ...company, nameKey: 'Acme, Inc.' }).success).toBe(false);
  });
});

describe('B0-A07: soft-deleted companies', () => {
  it('Company has archivedAt and the job FK restricts', () => {
    expect(CompanySchema.shape.archivedAt.safeParse('2026-11-10T00:00:00.000Z').success).toBe(true);
    const fk = getTableConfig(db.job).foreignKeys.find(
      (f) => getTableConfig(f.reference().foreignTable).name === 'company',
    );
    expect(fk?.onDelete).toBe('restrict');
  });
});

describe('B0-A09: tracker folder is chosen by main', () => {
  it('settings.set has no tracker section; settings.chooseTrackerFolder takes no input', () => {
    expect(channels['settings.set'].input.safeParse({ tracker: { folder: null } }).success).toBe(false);
    expect(channels['settings.chooseTrackerFolder'].input.safeParse(undefined).success).toBe(true);
    expect(channels['settings.chooseTrackerFolder'].input.safeParse({ folder: '/tmp' }).success).toBe(false);
    expect(channels['settings.chooseTrackerFolder'].output.safeParse(null).success).toBe(true);
    // The full settings (main-side) still carry the folder.
    expect(SettingsSchema.parse({ tracker: { folder: '/Users/a/Documents' } }).tracker.folder).toBe(
      '/Users/a/Documents',
    );
  });
});

describe('B0-A10: HttpsUrlSchema accepts only public hosts', () => {
  it.each([
    'https://127.0.0.1/',
    'https://127.1.2.3/',
    'https://2130706433/',
    'https://0x7f.1/',
    'https://0.0.0.0/',
    'https://localhost/',
    'https://LOCALHOST./',
    'https://app.localhost/',
    'https://printer.local/',
    'https://svc.internal/',
    'https://nas.home.arpa/',
    'https://10.0.0.5/',
    'https://172.16.0.1/',
    'https://172.31.255.255/',
    'https://192.168.0.1/',
    'https://169.254.169.254/latest/meta-data',
    'https://100.64.0.1/',
    'https://224.0.0.1/',
    'https://[::1]/',
    'https://[::]/',
    'https://[::ffff:127.0.0.1]/',
    'https://[::ffff:10.0.0.1]/',
    'https://[fe80::1]/',
    'https://[fd00::1]/',
    'https://[ff02::1]/',
    'https://user:pass@example.com/',
    'https://user@example.com/',
    'https://:pass@example.com/',
  ])('rejects %s', (url) => {
    expect(HttpsUrlSchema.safeParse(url).success).toBe(false);
  });

  it.each([
    'https://me.dev',
    'https://boards.greenhouse.io/x/jobs/1',
    'https://8.8.8.8/',
    'https://172.32.0.1/',
    'https://[2606:4700::1111]/',
    'https://local.example.com/',
  ])('accepts %s', (url) => {
    expect(HttpsUrlSchema.safeParse(url).success).toBe(true);
  });

  it('isPublicHostname handles trailing dots and case', () => {
    expect(isPublicHostname('Example.COM.')).toBe(true);
    expect(isPublicHostname('')).toBe(false);
  });
});

describe('B0-A11: HttpClient exposes response metadata', () => {
  it('HttpResponse has status, headers and body', () => {
    expectTypeOf<HttpResponse<string>>().toEqualTypeOf<{
      status: number;
      headers: Readonly<Record<string, string>>;
      body: string;
    }>();
  });
});
