import { describe, expect, it } from 'vitest';
import {
  IPC_CHANNEL_NAMES,
  JobFilterSchema,
  JobSchema,
  ProfilePatchSchema,
  SettingsPatchSchema,
  SettingsSchema,
  channels,
  defaultProfile,
  defaultSettings,
  type HttpClient,
  type JobSource,
  type LlmProvider,
} from '../../src/shared/contracts';
import { z } from 'zod';

/** SYSTEM_DESIGN §5.1, transcribed, plus the channels approved in M0 triage (B0-01, B0-A02/A03/A09, B0-RA01). */
const SPEC_CHANNELS = [
  'content.create',
  'content.remove',
  'applications.saveDraft',
  'applications.get',
  'discovery.history',
  'ai.usage',
  'ai.previewRequest',
  // M3-5 (approved): local Ollama status.
  'ai.ollamaStatus',
  'settings.chooseTrackerFolder',
  'jobs.list',
  'jobs.skip',
  'jobs.remove',
  'jobs.removeSkipped',
  'discovery.runNow',
  'discovery.status',
  'applications.prepare',
  'applications.fill',
  'applications.markApplied',
  'applications.list',
  // M2 round 2 (B2-07, approved): "Did you submit?" polling + dismissal.
  'applications.pendingConfirmations',
  'applications.dismissConfirmation',
  // M3-0c: prepare progress + cancel (approved).
  'applications.prepareStatus',
  'applications.cancelPrepare',
  // M3 round 2 (B3-A07, approved): open the generated resume / letter PDF.
  'applications.openArtifact',
  // Delete an unsubmitted (prepared/filled/queued) application.
  'applications.delete',
  // M3 pre-approved (M3-0b): approval gate, app notices.
  'applications.approve',
  'app.notices',
  'app.dismissNotice',
  // M4 pre-approved (M4-4, B4-01): the first-run setup's "Finish setup".
  'app.finishSetup',
  'content.list',
  'content.update',
  'content.importTex',
  'ingest.github',
  'ingest.portfolio',
  'ingest.textFile',
  'profile.get',
  'profile.set',
  'settings.get',
  'settings.set',
  'secrets.set',
  'secrets.clear',
  // M2 pre-approved (M2-4): connection test.
  'secrets.test',
  'gmail.connect',
  'gmail.disconnect',
  'gmail.status',
  // M5-0 (M5 card, company watchlist): one dot per name (`import.pick` -> `importPick`, ...).
  'watchlist.importPick',
  'watchlist.importCommit',
  'watchlist.list',
  'watchlist.update',
  'watchlist.acceptSuggestion',
  'watchlist.remove',
  'watchlist.alertsList',
  'watchlist.alertsDismiss',
  'watchlist.checkNow',
  'watchlist.openPage',
  'watchlist.summary',
  'data.export',
  'data.wipe',
];

describe('IPC channel map', () => {
  it('contains every channel from SYSTEM_DESIGN §5.1 + approved additions + app.ping, and nothing else', () => {
    expect(Object.keys(channels).sort()).toEqual([...SPEC_CHANNELS, 'app.ping', 'app.openExternal'].sort());
    expect([...IPC_CHANNEL_NAMES].sort()).toEqual(Object.keys(channels).sort());
  });

  it('gives every channel an input and an output zod schema', () => {
    for (const [name, def] of Object.entries(channels)) {
      expect(def.input, name).toBeInstanceOf(z.ZodType);
      expect(def.output, name).toBeInstanceOf(z.ZodType);
    }
  });

  it('exposes secrets as write-only: only set, clear and test (no value comes back)', () => {
    const secretChannels = Object.keys(channels).filter((n) => n.startsWith('secrets.'));
    expect(secretChannels.sort()).toEqual(['secrets.clear', 'secrets.set', 'secrets.test']);
    expect(Object.keys(channels['secrets.test'].output.shape).sort()).toEqual(['checkedAt', 'message', 'ok']);
  });

  it('never returns a secret value from secrets.* outputs', () => {
    const out = channels['secrets.set'].output.parse({ name: 'anthropic_api_key', configured: true });
    expect(Object.keys(out).sort()).toEqual(['configured', 'name']);
    expect(() =>
      channels['secrets.set'].output.parse({ name: 'anthropic_api_key', configured: true, value: 'x' }),
    ).not.toThrow(); // zod strips unknown keys...
    expect(
      channels['secrets.set'].output.parse({
        name: 'anthropic_api_key',
        configured: true,
        value: 'sk-123',
      }),
    ).not.toHaveProperty('value'); // ...so a buggy handler cannot leak a value.
  });

  it('requires an explicit confirmation for data.wipe', () => {
    expect(channels['data.wipe'].input.safeParse(undefined).success).toBe(false);
    expect(channels['data.wipe'].input.safeParse({ confirm: 'yes' }).success).toBe(false);
    expect(channels['data.wipe'].input.safeParse({ confirm: 'WIPE' }).success).toBe(true);
  });

  it('only accepts https portfolio URLs and valid GitHub usernames', () => {
    const portfolio = channels['ingest.portfolio'].input;
    expect(portfolio.safeParse({ url: 'https://me.dev' }).success).toBe(true);
    expect(portfolio.safeParse({ url: 'http://me.dev' }).success).toBe(false);
    expect(portfolio.safeParse({ url: 'file:///etc/passwd' }).success).toBe(false);
    const gh = channels['ingest.github'].input;
    expect(gh.safeParse({ user: 'octo-cat' }).success).toBe(true);
    expect(gh.safeParse({ user: '../repos' }).success).toBe(false);
  });

  it('B0-02: local file imports take no renderer-supplied path (main opens a native dialog)', () => {
    for (const name of ['content.importTex', 'ingest.textFile'] as const) {
      const input = channels[name].input;
      expect(input.safeParse(undefined).success, name).toBe(true);
      expect(input.safeParse({}).success, name).toBe(false);
      expect(input.safeParse({ path: '/Users/a/resume.tex' }).success, name).toBe(false);
      // Cancelling the dialog resolves to null.
      expect(channels[name].output.safeParse(null).success, name).toBe(true);
    }
  });
});

describe('contract defaults', () => {
  it('defaults every self-ID field to prefer_not', () => {
    const p = defaultProfile();
    expect(p.selfId).toEqual({
      gender: 'prefer_not',
      genderSelfDescribe: null,
      indigenous: 'prefer_not',
      visibleMinority: 'prefer_not',
      disability: 'prefer_not',
      veteran: 'prefer_not',
    });
    expect(p.requiresSponsorship).toBeNull();
  });

  it('keeps omitted fields omitted in profile and settings patches', () => {
    expect(ProfilePatchSchema.parse({})).toEqual({});
    expect(ProfilePatchSchema.parse({ noticePeriod: '2 weeks' })).toEqual({ noticePeriod: '2 weeks' });
    expect(SettingsPatchSchema.parse({})).toEqual({});
  });

  it('produces complete default settings with Ollama bound to localhost', () => {
    const s = defaultSettings();
    expect(s.discovery.scheduleTimes).toHaveLength(2);
    expect(Object.keys(s.discovery.sources).sort()).toEqual(
      // M5-0: SmartRecruiters, Workable, Recruitee and Workday boards.
      ['adzuna', 'ashby', 'greenhouse', 'jobbank', 'jooble', 'lever', 'smartrecruiters', 'workable', 'recruitee', 'workday'].sort(),
    );
    expect(s.ai.ollama.baseUrl).toBe('http://127.0.0.1:11434');
    expect(
      SettingsSchema.safeParse({ ai: { ollama: { baseUrl: 'http://evil.example:11434' } } }).success,
    ).toBe(false);
  });

  it('rejects unknown filter keys', () => {
    expect(JobFilterSchema.safeParse({ levels: ['junior'] }).success).toBe(true);
    expect(JobFilterSchema.safeParse({ sql: '1=1' }).success).toBe(false);
  });
});

describe('adapter interfaces are implementable with fakes', () => {
  it('JobSource + HttpClient', async () => {
    const http: HttpClient = {
      getJson: () =>
        Promise.resolve({ status: 200, headers: { etag: '"v1"' }, body: { jobs: [{ id: 1, title: 'Developer' }] } }),
      postJson: () => Promise.resolve({ status: 200, headers: {}, body: {} }),
      postForm: () => Promise.resolve({ status: 200, headers: {}, body: {} }),
      getText: () => Promise.resolve({ status: 200, headers: {}, body: '' }),
    };
    const source: JobSource = {
      id: 'greenhouse',
      async fetchJobs(ctx) {
        const res = await ctx.http.getJson('https://boards-api.greenhouse.io/v1/boards/x/jobs');
        expect(res.status).toBe(200);
        expect(res.headers['etag']).toBe('"v1"');
        const body = res.body as { jobs: { id: number; title: string }[] };
        return body.jobs.map((j) => ({
          source: 'greenhouse' as const,
          externalId: String(j.id),
          boardSlug: 'x',
          fetchedAt: ctx.now().toISOString(),
          payload: j,
        }));
      },
      normalize(raw) {
        const p = raw.payload as { title: string };
        return JobSchema.parse({
          source: raw.source,
          externalId: raw.externalId,
          url: 'https://boards.greenhouse.io/x/jobs/1',
          applyUrl: 'https://boards.greenhouse.io/x/jobs/1',
          atsType: 'greenhouse',
          companyName: 'X',
          boardSlug: raw.boardSlug,
          title: p.title,
          location: 'Toronto, ON',
          city: 'Toronto',
          province: 'ON',
          remote: 'onsite',
          level: 'junior',
          roleFamily: 'tech',
          lang: 'en',
          description: '',
          postedAt: null,
        });
      },
    };
    const raws = await source.fetchJobs({
      http,
      signal: new AbortController().signal,
      now: () => new Date('2026-11-10T00:00:00Z'),
    });
    expect(raws).toHaveLength(1);
    expect(source.normalize(raws[0]!)?.title).toBe('Developer');
  });

  it('LlmProvider validates with the request schema', async () => {
    const mock: LlmProvider = {
      id: 'mock',
      complete(req) {
        return Promise.resolve({
          data: req.schema.parse({ score: 80 }),
          model: 'mock-1',
          usage: { inputTokens: 1, outputTokens: 1 },
        });
      },
    };
    const res = await mock.complete({
      task: 'score',
      system: 's',
      untrusted: ['job text'],
      trusted: 'pool',
      schema: z.object({ score: z.number() }),
      maxTokens: 100,
    });
    expect(res.data.score).toBe(80);
  });
});
