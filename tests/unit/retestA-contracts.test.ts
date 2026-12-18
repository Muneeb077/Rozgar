/**
 * M0 round-1 RETEST, tester A (functional + spec conformance).
 *
 * Plain `it` cases try to break each round-1 fix (B0-01, B0-02, B0-A01..A12, Note (A)) and must pass.
 * `it.fails` cases reproduce new bugs from docs/loop/M0/bugs-retestA.md (ids B0-RAxx); when a bug is
 * fixed, flip `it.fails` to `it`.
 */
import { describe, expect, it } from 'vitest';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import {
  ARTIFACT_KINDS,
  AiSettingsSchema,
  CompanyCandidateSchema,
  CompanySchema,
  HttpsUrlSchema,
  JobFilterSchema,
  JobRecordSchema,
  JobSchema,
  PreparedApplicationSchema,
  SettingsPatchSchema,
  channels,
  companyNameKey,
  isPublicHostname,
} from '../../src/shared/contracts';
import * as db from '../../src/main/db/schema';

const baseJob = {
  source: 'adzuna',
  externalId: '123',
  url: 'https://www.adzuna.ca/details/123',
  applyUrl: 'https://www.adzuna.ca/land/ad/123',
  atsType: 'other',
  companyName: 'Acme',
  boardSlug: null,
  title: 'Office Administrator',
  location: 'Toronto, ON',
  city: 'Toronto',
  province: 'ON',
  remote: 'onsite',
  level: 'junior',
  roleFamily: 'admin',
  lang: 'en',
  description: '',
  postedAt: null,
} as const;

const record = {
  ...baseJob,
  id: 1,
  companyId: 1,
  dedupeHash: 'h',
  reviewState: 'new',
  discoveredAt: '2026-11-10T14:00:00.000Z',
} as const;

// ---------------------------------------------------------------------------------------------
// Fix verification
// ---------------------------------------------------------------------------------------------

describe('retest B0-01 / B0-02: content pool channels, no renderer paths', () => {
  it('content.create cannot smuggle a non-manual source or id', () => {
    const create = channels['content.create'].input;
    for (const extra of [{ id: 'a' }, { source: { kind: 'manual', ref: 'user' } }, { sourceKind: 'tex' }]) {
      expect(create.safeParse({ section: 'skills', ...extra }).success).toBe(false);
    }
  });

  it('importTex / textFile / chooseTrackerFolder / data.export take no argument at all', () => {
    for (const ch of ['content.importTex', 'ingest.textFile', 'settings.chooseTrackerFolder', 'data.export'] as const) {
      expect(channels[ch].input.safeParse(undefined).success, ch).toBe(true);
      for (const bad of [{}, { path: '/etc/passwd' }, '/etc/passwd', null]) {
        expect(channels[ch].input.safeParse(bad).success, `${ch} ${JSON.stringify(bad)}`).toBe(false);
      }
    }
  });

  it('no channel input anywhere accepts a key named path/folder/file', () => {
    for (const [name, def] of Object.entries(channels)) {
      for (const key of ['path', 'folder', 'file', 'filePath']) {
        const r = def.input.safeParse({ [key]: '/tmp/x' });
        expect(r.success, `${name}.${key}`).toBe(false);
      }
    }
  });
});

describe('retest B0-A01: email-only jobs', () => {
  it('JobRecord keeps the apply-target refine', () => {
    const { applyUrl: _u, ...neither } = record;
    expect(JobRecordSchema.safeParse(neither).success).toBe(false);
    expect(JobRecordSchema.safeParse({ ...neither, applyEmail: 'jobs@acme.ca' }).success).toBe(true);
  });

  it('applyEmail rejects header-injection and display-name forms', () => {
    for (const e of ['a@b.ca\nBcc: x@y.ca', 'Jobs <jobs@acme.ca>', 'jobs@acme.ca,evil@x.ca', ' jobs@acme.ca']) {
      expect(JobSchema.safeParse({ ...baseJob, applyEmail: e }).success, e).toBe(false);
    }
  });

  it('DB has a CHECK that one apply target is set', () => {
    const cfg = getTableConfig(db.job);
    expect(cfg.checks.map((c) => c.name)).toContain('job_apply_target');
    expect(cfg.columns.find((c) => c.name === 'apply_url')?.notNull).toBe(false);
  });
});

describe('retest B0-A02 / A03 / A04 / A11 channels and types', () => {
  it('saveDraft rejects empty edits and unknown answer fields (origin cannot be forged)', () => {
    const input = channels['applications.saveDraft'].input;
    expect(input.safeParse({ applicationId: 1, edits: {} }).success).toBe(false);
    expect(
      input.safeParse({ applicationId: 1, edits: { answers: [{ id: 1, answer: 'x', origin: 'profile' }] } }).success,
    ).toBe(false);
    expect(input.safeParse({ applicationId: 1, edits: { coverLetter: '' } }).success).toBe(true);
  });

  it('discovery.history defaults the limit when called with no argument and caps it', () => {
    const input = channels['discovery.history'].input;
    expect(input.parse(undefined)).toEqual({ limit: 20 });
    expect(input.safeParse({ limit: 101 }).success).toBe(false);
    expect(input.safeParse({ limit: 0 }).success).toBe(false);
  });

  it('ai.usage range is ordered and bounded', () => {
    const input = channels['ai.usage'].input;
    expect(input.safeParse({ from: '2026-01-01', to: '2026-12-31' }).success).toBe(true);
    expect(input.safeParse({ from: '2026-12-31', to: '2026-01-01' }).success).toBe(false);
    expect(input.safeParse({ from: '2024-01-01', to: '2026-01-01' }).success).toBe(false);
  });

  it('discovery errors accept non-source components', () => {
    const status = channels['discovery.status'].output;
    const ok = status.safeParse({
      state: 'error',
      runId: 'r1',
      startedAt: null,
      finishedAt: null,
      progress: { sourcesDone: 0, sourcesTotal: 0, jobsFound: 0, jobsNew: 0 },
      errors: [{ component: 'tracker', message: 'Tracker.xlsx is locked' }],
      nextRunAt: null,
    });
    expect(ok.success).toBe(true);
  });

  it('llm_usage table mirrors LlmUsage incl. cache tokens and the model', () => {
    const cols = getTableConfig(db.llmUsage).columns.map((c) => c.name);
    expect(cols).toEqual(
      expect.arrayContaining(['model', 'cache_read_tokens', 'cache_write_tokens', 'estimated_cost_usd']),
    );
  });
});

describe('retest B0-A05 / A12: job vs company sources, language filter', () => {
  it('jobbank is not a job source or job filter, but is a company/discovery source', () => {
    expect(JobFilterSchema.safeParse({ sources: ['jobbank'] }).success).toBe(false);
    expect(JobSchema.safeParse({ ...baseJob, source: 'jobbank' }).success).toBe(false);
    expect(
      SettingsPatchSchema.parse({
        discovery: {
          sources: {
            greenhouse: { enabled: true },
            lever: { enabled: true },
            ashby: { enabled: true },
            adzuna: { enabled: true },
            jooble: { enabled: false },
            jobbank: { enabled: false },
            // M5-0 board sources.
            smartrecruiters: { enabled: true },
            workable: { enabled: true },
            recruitee: { enabled: true },
            workday: { enabled: true },
          },
        },
      }).discovery?.sources.jobbank,
    ).toEqual({ enabled: false });
    expect(CompanyCandidateSchema.parse({ name: 'Acme', atsType: 'greenhouse', boardSlug: 'ACME' }).boardSlug).toBe(
      'acme',
    );
  });

  it('languages defaults on jobs.list and in saved discovery filters, [] means any', () => {
    expect(channels['jobs.list'].input.parse({}).languages).toEqual(['en', 'unknown']);
    expect(channels['jobs.list'].input.parse({ languages: [] }).languages).toEqual([]);
    expect(SettingsPatchSchema.parse({ discovery: {} }).discovery?.filters.languages).toEqual(['en', 'unknown']);
    expect(JobFilterSchema.safeParse({ languages: ['de'] }).success).toBe(false);
  });
});

describe('retest B0-A06: company name key / slug normalization', () => {
  it('companyNameKey is idempotent for typical names and the schema accepts its output', () => {
    for (const n of ['Acme, Inc.', 'Société Générale', 'O’Reilly Media', '  ACME   inc ', 'Ⅻ Labs', '株式会社 東京']) {
      const k = companyNameKey(n);
      expect(companyNameKey(k)).toBe(k);
      expect(
        CompanySchema.safeParse({
          id: 1,
          name: n.trim(),
          nameKey: k,
          atsType: 'other',
          boardSlug: null,
          discoveredVia: 'seed',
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
        }).success,
        n,
      ).toBe(true);
    }
  });
});

describe('retest B0-A09: tracker folder is not renderer-settable', () => {
  it('settings.set rejects tracker in any shape', () => {
    for (const tracker of [{ folder: '/tmp' }, { folder: null }, {}]) {
      expect(channels['settings.set'].input.safeParse({ tracker }).success).toBe(false);
    }
  });
});

describe('retest B0-A10: HttpsUrlSchema host checks resist encoding tricks', () => {
  it.each([
    'https://017700000001/',
    'https://0x7f000001/',
    'https://127.0.0.1./',
    'https://%31%32%37.0.0.1/',
    'https://loc%61lhost/',
    'https://localhost%2e/',
    'https://ｌｏｃａｌｈｏｓｔ/',
    'https://①②⑦.0.0.1/',
    'https://[0:0:0:0:0:ffff:7f00:1]/',
    'https://[::127.0.0.1]/',
    'https://[64:ff9b::7f00:1]/',
    'https://[fec0::1]/',
    'https://foo.localhost./',
    'https://0/',
  ])('rejects %s', (url) => {
    expect(HttpsUrlSchema.safeParse(url).success).toBe(false);
  });
});

describe('retest Note (A): local-only AI settings', () => {
  const ollama = { score: 'ollama', tailor: 'ollama', cover_letter: 'ollama', answer: 'ollama' } as const;

  it('localOnly with any claude task is rejected; all-local is accepted', () => {
    expect(AiSettingsSchema.safeParse({ localOnly: true, providerByTask: ollama }).success).toBe(true);
    expect(
      AiSettingsSchema.safeParse({ localOnly: true, providerByTask: { ...ollama, answer: 'claude' } }).success,
    ).toBe(false);
    // Toggling local-only alone (providers fall back to claude defaults) must not silently pass.
    expect(SettingsPatchSchema.safeParse({ ai: { localOnly: true } }).success).toBe(false);
  });

  it('a partial providerByTask record cannot leave a task unchecked', () => {
    expect(AiSettingsSchema.safeParse({ localOnly: true, providerByTask: { score: 'ollama' } }).success).toBe(false);
  });

  it('Ollama URL rejects lookalikes', () => {
    for (const baseUrl of [
      'http://localhost:11434',
      'http://[::1]:11434',
      'http://127.0.0.1:0',
      'http://127.0.0.1:65536',
      'http://127.0.0.1:11434/api',
      'http://user@127.0.0.1:11434',
      'http://127.0.0.1:11434@evil.com',
      'http://127.0.0.1:11434?x',
      'http://0x7f000001:11434',
    ]) {
      expect(
        AiSettingsSchema.safeParse({ localOnly: false, ollama: { baseUrl, model: 'x' } }).success,
        baseUrl,
      ).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// New bugs (docs/loop/M0/bugs-retestA.md)
// ---------------------------------------------------------------------------------------------

describe('B0-RA01: a prepared/edited application cannot be re-opened', () => {
  it('B0-RA01: some channel other than prepare/saveDraft returns a PreparedApplication', () => {
    const getters = Object.entries(channels).filter(
      ([name, def]) =>
        def.output === PreparedApplicationSchema &&
        name !== 'applications.prepare' &&
        name !== 'applications.saveDraft',
    );
    expect(getters.length).toBeGreaterThan(0);
  });

  it('B0-RA01: the DB can store the tailored resume structure of an application', () => {
    const cols = [
      ...getTableConfig(db.application).columns.map((c) => c.name),
      ...getTableConfig(db.artifact).columns.map((c) => c.name),
    ];
    const kinds: readonly string[] = ARTIFACT_KINDS;
    expect(cols.some((c) => /resume|tailor/.test(c)) || kinds.some((k) => /json/.test(k))).toBe(true);
  });
});

describe('B0-RA02: JobRecord apply targets are optional, but the DB columns are nullable', () => {
  it('B0-RA02: a row with apply_url NULL maps to a valid JobRecord', () => {
    expect(JobRecordSchema.safeParse({ ...record, applyUrl: null, applyEmail: 'jobs@acme.ca' }).success).toBe(true);
    expect(JobRecordSchema.safeParse({ ...record, applyEmail: null }).success).toBe(true);
  });
});

describe('B0-RA03: HttpsUrlSchema accepts LAN-only host names', () => {
  it.each([
    'https://nas/',
    'https://intranet:8443/',
    'https://router.lan/',
    'https://localhost.localdomain/',
    'https://ip6-localhost/',
    'https://local/',
    'https://internal/',
    'https://home.arpa/',
  ])('B0-RA03: rejects %s', (url) => {
    expect(channels['ingest.portfolio'].input.safeParse({ url }).success).toBe(false);
  });
});

describe('B0-RA04: isPublicHostname fails open for unbracketed IP literals', () => {
  it.each(['::1', '::ffff:127.0.0.1', 'fe80::1', 'fd00::1', '2130706433', '127.1'])(
    'B0-RA04: isPublicHostname(%s) is false',
    (host) => {
      expect(isPublicHostname(host)).toBe(false);
    },
  );
});

describe('B0-RA05: company name key over-merges employers', () => {
  it('B0-RA05: names that differ only in combining marks get different keys', () => {
    // Devanagari vowel signs are \p{M}; they are turned into separators, so both become "ट ट".
    expect(companyNameKey('टाटा')).not.toBe(companyNameKey('टीटी'));
  });
});
