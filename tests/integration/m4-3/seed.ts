/**
 * M4-3: a real temp profile (encrypted DB, wrapped keys, secrets, Gmail token, logs, artifacts,
 * tracker) filled through the real services with a mocked flow: profile with every sensitive field,
 * master resume import, a job, prepare → approve → Gmail draft (fake Google) → fill → Applied →
 * Tracker.xlsx row. AI and LaTeX are faked (tests/integration/m2/helpers.ts); no network.
 *
 * The fixture person's values (FIXTURE) are what the at-rest scans look for.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createApplicationRepo, createApplicationService, type ApplicationService } from '../../../src/main/applications';
import { createContentRepo } from '../../../src/main/content';
import { initCore, type Core } from '../../../src/main/db/bootstrap';
import { createGmailService, type GmailService } from '../../../src/main/gmail/service';
import { createGmailTokenStore, GMAIL_TOKEN_FILE } from '../../../src/main/gmail';
import { createProfileStore, type ProfileStore } from '../../../src/main/profile';
import { createDiscoveryRepos } from '../../../src/main/repos';
import { importTex } from '../../../src/main/resume';
import { createTrackerService } from '../../../src/main/tracker';
import { SECRET_NAMES, type Settings } from '../../../src/shared/contracts';
import { makeJob } from '../../helpers/discovery-db';
import { createFakeGoogle, FAKE_CLIENT, type FakeGoogle } from '../../helpers/fake-google';
import { readResumeFixture } from '../../helpers/resume';
import { fakeKeyWrapper, MIGRATIONS_FOLDER, tempDir, type FakeKeyWrapper } from '../../helpers/security-core';
import { fakeTailoring } from '../m2/helpers';

/** The fixture person. Long, distinctive values so a raw-byte search cannot hit by chance. */
export const FIXTURE = {
  firstName: 'Jordan',
  lastName: 'Testperson',
  fullName: 'Jordan Testperson',
  email: 'jordan.testperson@example.com',
  phone: '+1 416 555 0137',
  phoneDigits: '4165550137',
  city: 'Mississauga',
  salaryMin: 98765,
  salaryMax: 123457,
  noticePeriod: 'NOTICE-four-weeks-7c1d',
  genderSelfDescribe: 'SELFID-describe-9b2e44',
  savedAnswer: 'SAVED-answer-about-me-5f0a71',
  motivation: 'MOTIVATION-paragraph-e3c9d2 I enjoy building careful tools.',
  linkedin: 'https://www.linkedin.com/in/jordan-testperson-m43',
  /** Every secret holds a canary; the Gmail refresh token is issued by the fake Google. */
  secret: (name: string) => `CANARY-${name}-a91f3e7b0c`,
} as const;

/** Strings that must never appear in plaintext at rest outside the allowed places. */
export function piiNeedles(extra: readonly string[] = []): string[] {
  return [
    FIXTURE.fullName,
    FIXTURE.lastName,
    FIXTURE.email,
    FIXTURE.phone,
    FIXTURE.phoneDigits,
    '416 555 0137',
    '416-555-0137',
    FIXTURE.city,
    String(FIXTURE.salaryMin),
    String(FIXTURE.salaryMax),
    FIXTURE.noticePeriod,
    FIXTURE.genderSelfDescribe,
    FIXTURE.savedAnswer,
    'MOTIVATION-paragraph-e3c9d2',
    'jordan-testperson-m43',
    ...SECRET_NAMES.map((n) => FIXTURE.secret(n)),
    ...extra,
  ];
}

/** Needles found in `bytes` (as UTF-8 and as UTF-16LE, both case-sensitive). */
export function findNeedles(bytes: Buffer, needles: readonly string[]): string[] {
  return needles.filter((n) => bytes.includes(Buffer.from(n, 'utf8')) || bytes.includes(Buffer.from(n, 'utf16le')));
}

export interface SeededProfile {
  dir: string;
  userData: string;
  trackerDir: string;
  core: Core;
  wrapper: FakeKeyWrapper;
  google: FakeGoogle;
  gmail: GmailService;
  profile: ProfileStore;
  content: ReturnType<typeof createContentRepo>;
  appRepo: ReturnType<typeof createApplicationRepo>;
  jobs: ReturnType<typeof createDiscoveryRepos>['jobs'];
  artifactsDir: string;
  service: ApplicationService;
  settings: Settings;
  applicationIds: number[];
  /** Refresh tokens the fake Google issued. */
  tokens(): string[];
  cleanup(): void;
}

export async function seedProfile(prefix = 'rozgar-m4-3-'): Promise<SeededProfile> {
  const tmp = tempDir(prefix);
  const userData = join(tmp.dir, 'userData');
  const trackerDir = join(tmp.dir, 'tracker');
  mkdirSync(trackerDir);
  const wrapper = fakeKeyWrapper();
  const core = await initCore({ userData, keyWrapper: wrapper, migrationsFolder: MIGRATIONS_FOLDER, version: '0.0.0-m4-3' });
  const log = core.log;

  for (const name of SECRET_NAMES) await core.secrets.set(name, FIXTURE.secret(name));

  const profile = createProfileStore({ orm: core.db.orm, cipher: core.fieldCipher, log: log.child('profile') });
  profile.set({
    contact: { firstName: FIXTURE.firstName, lastName: FIXTURE.lastName, email: FIXTURE.email, phone: FIXTURE.phone, city: FIXTURE.city, province: 'ON' },
    workAuthorization: 'permanent_resident',
    requiresSponsorship: false,
    salary: { min: FIXTURE.salaryMin, max: FIXTURE.salaryMax, currency: 'CAD', period: 'year' },
    noticePeriod: FIXTURE.noticePeriod,
    links: { linkedin: FIXTURE.linkedin, github: null, portfolio: null, other: [] },
    selfId: { gender: 'self_describe', genderSelfDescribe: FIXTURE.genderSelfDescribe, indigenous: 'no', visibleMinority: 'yes', disability: 'prefer_not', veteran: 'no' },
    savedAnswers: [{ question: 'Tell us about yourself', answer: FIXTURE.savedAnswer }],
    letterMotivation: FIXTURE.motivation,
  });

  const content = createContentRepo(core.db.orm);
  const tex = importTex(readResumeFixture('master.tex'));
  content.upsert(tex.items);
  content.setTemplate(tex.template, 'master.tex');

  // Gmail through the fake Google (loopback redirect only), real token store in userData.
  const google = createFakeGoogle({ email: FIXTURE.email });
  const gmail = createGmailService({
    http: google.http,
    store: createGmailTokenStore(join(userData, GMAIL_TOKEN_FILE), wrapper),
    clientCredentials: () => Promise.resolve(FAKE_CLIENT),
    openExternal: async (url) => {
      void google.browser(url).catch(() => undefined);
      return Promise.resolve();
    },
    log: log.child('gmail'),
  });
  await gmail.init();
  await gmail.connect();

  const settings: Settings = core.settings.setTrackerFolder(trackerDir);
  const tracker = createTrackerService({ getFolder: () => trackerDir, sleep: () => Promise.resolve(), retryDelaysMs: [0], log: log.child('tracker') });
  const repos = createDiscoveryRepos(core.db.orm);
  const appRepo = createApplicationRepo(core.db.orm, core.fieldCipher);
  const artifactsDir = join(userData, 'artifacts');
  const service = createApplicationService({
    repo: appRepo,
    jobs: repos.jobs,
    tailoring: fakeTailoring(),
    getProfile: () => profile.get(),
    tracker,
    settings: core.settings,
    artifactsDir,
    gmail,
    log: log.child('applications'),
    now: () => new Date('2026-11-17T15:00:00Z'),
  });

  // Two postings: an ATS form (fill → user submits → Applied) and an email one (Gmail draft).
  const { id: companyId } = repos.companies.upsertBoard({ name: 'Northwind', atsType: 'greenhouse', boardSlug: 'northwind', discoveredVia: 'seed' });
  const now = new Date('2026-11-17T14:00:00Z').toISOString();
  const ats = makeJob({ externalId: 'm43-ats', companyName: 'Northwind', boardSlug: 'northwind', title: 'Software Developer' });
  const mail = makeJob({ externalId: 'm43-mail', companyName: 'Northwind', boardSlug: 'northwind', title: 'Data Engineer' });
  const [atsId, mailId] = repos.jobs
    .upsertMany(
      [
        { job: { ...ats, url: 'https://boards.greenhouse.io/northwind/jobs/4301', applyUrl: 'https://boards.greenhouse.io/northwind/jobs/4301' }, companyId },
        { job: { ...mail, url: 'https://northwind.example.ca/careers/4302', applyUrl: null, applyEmail: 'hiring@northwind.example.ca' }, companyId },
      ],
      now,
    )
    .inserted.map((r) => r.id);

  const applicationIds: number[] = [];
  for (const jobId of [atsId!, mailId!]) {
    const p = await service.prepare(jobId);
    service.approve(p.application.id, p.application.revision);
    applicationIds.push(p.application.id);
  }
  // ATS: the orchestrator filled the form, the user submitted → Applied → tracker row.
  service.markFilled(applicationIds[0]!);
  await service.markApplied(applicationIds[0]!);
  // Email: Gmail draft created (never sent), user confirms → Applied.
  const ctx = await service.loadForFill(mailId!);
  if (!ctx) throw new Error('seed: no fill context for the email posting');
  await service.createEmailDraft(ctx);
  if (google.drafts.length !== 1) throw new Error('seed: the Gmail draft was not created');
  await service.markApplied(applicationIds[1]!);

  // Errors and events that carry personal data on their way to the log (the redactor must mask them).
  log.warn('fixture: provider error', { error: new Error(`request for ${FIXTURE.email} / ${FIXTURE.phone} failed`), url: `https://api.example.com/x?key=${FIXTURE.secret('anthropic_api_key')}` });
  log.info('fixture: contact', { email: FIXTURE.email, phone: FIXTURE.phone, token: FIXTURE.secret('adzuna_app_key') });

  return {
    dir: tmp.dir,
    userData,
    trackerDir,
    core,
    wrapper,
    google,
    gmail,
    profile,
    content,
    appRepo,
    jobs: repos.jobs,
    artifactsDir,
    service,
    settings,
    applicationIds,
    tokens: () => [...google.refreshTokens.keys()],
    cleanup: () => {
      try {
        core.close();
      } catch {
        // closed already
      }
      tmp.cleanup();
    },
  };
}
