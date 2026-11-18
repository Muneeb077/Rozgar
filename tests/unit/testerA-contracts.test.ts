/**
 * M0 tester A: spec-conformance and edge-case tests for the frozen contracts.
 * `it.fails` cases document open bugs from docs/loop/M0/bugs-testerA.md; when a bug is fixed the
 * test starts passing, vitest reports it as a failure, and the fixer flips it to `it`.
 */
import { describe, expect, it } from 'vitest';
import {
  APPLICATION_STATUSES,
  ContentItemSchema,
  HttpsUrlSchema,
  IsoDateTimeSchema,
  JobFilterSchema,
  JobSchema,
  OllamaBaseUrlSchema,
  ProfilePatchSchema,
  ProfileSchema,
  SettingsPatchSchema,
  SettingsSchema,
  TRACKER_STATUSES,
  TailoredResumeSchema,
  channels,
  defaultSettings,
} from '../../src/shared/contracts';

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
  description: 'Send your resume to jobs@acme.ca',
  postedAt: '2026-11-10T14:00:00Z',
} as const;

describe('Job contract vs upcoming sources', () => {
  it('accepts a typical aggregator job', () => {
    expect(JobSchema.safeParse(baseJob).success).toBe(true);
  });

  it('accepts source timestamps with offsets and long fractions (Greenhouse, Ashby)', () => {
    expect(IsoDateTimeSchema.safeParse('2026-01-14T10:55:28-05:00').success).toBe(true);
    expect(IsoDateTimeSchema.safeParse('2026-11-10T14:00:00.0000000Z').success).toBe(true);
  });

  it('rejects whitespace-only titles and company names', () => {
    expect(JobSchema.safeParse({ ...baseJob, title: '   ' }).success).toBe(false);
    expect(JobSchema.safeParse({ ...baseJob, companyName: '\n' }).success).toBe(false);
  });

  // B0-A01: email-application jobs (SYSTEM_DESIGN §3.3) have nowhere to carry the recipient address.
  // Decision: `applyEmail` carries it; `applyUrl` stays https-only (so no `mailto:`) but is optional.
  it('B0-A01: a job whose application channel is email can carry its recipient address', () => {
    const { applyUrl: _omit, ...emailOnly } = baseJob;
    const parsed = JobSchema.parse({ ...emailOnly, applyEmail: 'jobs@acme.ca' });
    expect(parsed.applyEmail).toBe('jobs@acme.ca');
    expect(parsed.applyUrl).toBeUndefined();
    expect(JobSchema.safeParse({ ...baseJob, applyUrl: 'mailto:jobs@acme.ca' }).success).toBe(false);
  });

  it('B0-A01: a parsed Job keeps an applyEmail field', () => {
    const parsed = JobSchema.parse({ ...baseJob, applyEmail: 'jobs@acme.ca' });
    expect(parsed).toHaveProperty('applyEmail', 'jobs@acme.ca');
  });

  it('B0-A01: a job needs at least one of applyUrl / applyEmail, and the email must be valid', () => {
    const { applyUrl: _omit, ...neither } = baseJob;
    expect(JobSchema.safeParse(neither).success).toBe(false);
    expect(JobSchema.safeParse({ ...baseJob, applyEmail: 'not-an-email' }).success).toBe(false);
  });
});

describe('URL schemas', () => {
  it('HttpsUrlSchema rejects non-https schemes', () => {
    for (const u of ['http://a.ca', 'file:///etc/passwd', 'javascript:alert(1)', 'mailto:a@b.ca', 'data:,x']) {
      expect(HttpsUrlSchema.safeParse(u).success, u).toBe(false);
    }
  });

  // B0-A10: userinfo and loopback/private hosts pass the shared https schema used for
  // `ingest.portfolio` (renderer-supplied) and Profile links.
  it('B0-A10: HttpsUrlSchema rejects embedded credentials', () => {
    expect(HttpsUrlSchema.safeParse('https://user:pass@example.com').success).toBe(false);
  });

  it('B0-A10: ingest.portfolio rejects loopback / private-network hosts', () => {
    const input = channels['ingest.portfolio'].input;
    for (const url of ['https://127.0.0.1:8443/', 'https://localhost/', 'https://192.168.0.1/', 'https://10.0.0.5/']) {
      expect(input.safeParse({ url }).success, url).toBe(false);
    }
  });

  it('Ollama base URL is local-only', () => {
    expect(OllamaBaseUrlSchema.safeParse('http://127.0.0.1:11434').success).toBe(true);
    expect(OllamaBaseUrlSchema.safeParse('http://127.0.0.1.nip.io:11434').success).toBe(false);
    expect(OllamaBaseUrlSchema.safeParse('http://10.0.0.2:11434').success).toBe(false);
    expect(OllamaBaseUrlSchema.safeParse('https://127.0.0.1:11434').success).toBe(false);
  });

  it('Note (A): Ollama base URL is exactly http://127.0.0.1:<port>', () => {
    for (const u of ['http://127.0.0.1:11434', 'http://127.0.0.1:11434/', 'http://127.0.0.1:1']) {
      expect(OllamaBaseUrlSchema.safeParse(u).success, u).toBe(true);
    }
    for (const u of [
      'http://localhost:11434',
      'http://[::1]:11434',
      'http://127.0.0.1',
      'http://127.0.0.1:0',
      'http://127.0.0.1:70000',
      'http://127.0.0.1:11434/api',
      'http://user@127.0.0.1:11434',
      'http://127.0.0.1:11434?x=1',
    ]) {
      expect(OllamaBaseUrlSchema.safeParse(u).success, u).toBe(false);
    }
  });
});

describe('Settings contract', () => {
  it('settings.set replaces a whole section: a partial ai patch resets the other ai fields', () => {
    // Documented "replace top-level sections" semantics; asserted so a change is noticed.
    const patch = SettingsPatchSchema.parse({ ai: { ollama: { model: 'llama3' } } });
    expect(patch.ai?.providerByTask).toEqual(defaultSettings().ai.providerByTask);
    expect(patch.ai?.localOnly).toBe(false);
    // Note (A): turning local-only on without switching providers away from Claude is rejected.
    expect(SettingsPatchSchema.safeParse({ ai: { localOnly: true } }).success).toBe(false);
  });

  it('providerByTask and sources must list every key', () => {
    expect(SettingsPatchSchema.safeParse({ ai: { providerByTask: { score: 'ollama' } } }).success).toBe(false);
    expect(
      SettingsPatchSchema.safeParse({ discovery: { sources: { adzuna: { enabled: false } } } }).success,
    ).toBe(false);
  });

  // B0-A09: the renderer chooses where main writes Tracker.xlsx (same class as B0-02).
  it('B0-A09: settings.set does not accept a renderer-supplied tracker folder path', () => {
    const r = channels['settings.set'].input.safeParse({ tracker: { folder: '../../../Library/LaunchAgents' } });
    expect(r.success).toBe(false);
  });

  it('rejects schedule times outside HH:MM', () => {
    for (const t of ['24:00', '9:00', '09:60', '09:00:00', '']) {
      expect(SettingsSchema.safeParse({ discovery: { scheduleTimes: [t] } }).success, t).toBe(false);
    }
  });
});

describe('Profile contract', () => {
  it('profile.set replaces a whole top-level object: a contact patch blanks the other contact fields', () => {
    const patch = ProfilePatchSchema.parse({ contact: { email: 'a@b.co' } });
    expect(patch.contact).toEqual({
      firstName: '',
      lastName: '',
      email: 'a@b.co',
      phone: '',
      city: '',
      province: null,
    });
  });

  it('rejects an inverted salary range and non-CAD currency', () => {
    expect(
      ProfileSchema.safeParse({ salary: { min: 90_000, max: 60_000, currency: 'CAD', period: 'year' } }).success,
    ).toBe(false);
    expect(
      ProfileSchema.safeParse({ salary: { min: 1, max: 2, currency: 'USD', period: 'year' } }).success,
    ).toBe(false);
  });

  it('rejects unknown top-level profile keys', () => {
    expect(ProfilePatchSchema.safeParse({ ssn: '123' }).success).toBe(false);
  });
});

describe('Application / tracker statuses', () => {
  it('tracker statuses are exactly the capitalized application statuses', () => {
    expect([...TRACKER_STATUSES]).toEqual(APPLICATION_STATUSES.filter((s) => /^[A-Z]/.test(s)));
  });

  it('applications.list rejects unknown statuses', () => {
    expect(channels['applications.list'].input.safeParse({ statuses: ['applied'] }).success).toBe(false);
  });
});

describe('Content + tailoring contracts', () => {
  it('a content item must carry a source', () => {
    const item = {
      id: 'exp-acme-2024',
      parentId: null,
      section: 'experience',
      text: '',
      fields: { title: 'Developer', org: 'Acme' },
      locked: false,
      pinned: false,
      order: 0,
    };
    expect(ContentItemSchema.safeParse(item).success).toBe(false);
    expect(ContentItemSchema.safeParse({ ...item, source: { kind: 'tex', ref: 'resume.tex:12' } }).success).toBe(
      true,
    );
  });

  it('content.update cannot change source, section or parent', () => {
    const input = channels['content.update'].input;
    expect(input.safeParse({ id: 'x', source: { kind: 'manual', ref: 'user' } }).success).toBe(false);
    expect(input.safeParse({ id: 'x', section: 'award' }).success).toBe(false);
    expect(input.safeParse({ id: 'x', parentId: null }).success).toBe(false);
  });

  it('tailored bullets must reference a syntactically valid content item id', () => {
    const resume = (sourceItemId: string) => ({
      jobId: 1,
      sections: [{ section: 'experience', items: [{ itemId: 'exp-a', bullets: [{ text: 't', sourceItemId }] }] }],
      skills: [],
    });
    expect(TailoredResumeSchema.safeParse(resume('exp-a.b1')).success).toBe(true);
    expect(TailoredResumeSchema.safeParse(resume('')).success).toBe(false);
    expect(TailoredResumeSchema.safeParse(resume('../x')).success).toBe(false);
  });
});

describe('JobFilter', () => {
  // Decision: the key is `languages` (tester used `langs`); default ['en', 'unknown'].
  it('B0-A12: jobs.list / saved filters can include or exclude French postings (R7)', () => {
    expect(JobFilterSchema.parse({ languages: ['en', 'fr'] }).languages).toEqual(['en', 'fr']);
    expect(JobFilterSchema.parse({}).languages).toEqual(['en', 'unknown']);
    expect(defaultSettings().discovery.filters.languages).toEqual(['en', 'unknown']);
    expect(JobFilterSchema.safeParse({ languages: ['de'] }).success).toBe(false);
  });
});
