/**
 * M3-0b: `data.export` contents (zip of the user's data; never secrets, OAuth tokens or keys: the raw
 * archive is scanned for canary values) and app notices (DB store, pending file after a wipe,
 * tracker in a cloud folder / re-saved as Numbers). Real security core with a fake keychain.
 */
import { mkdirSync, readFileSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createNoticeService,
  createNoticeStore,
  gmailNotRevokedNotice,
  NOTICE_MESSAGES,
  PENDING_NOTICES_FILE,
  registerNoticeHandlers,
  writePendingNotices,
} from '../../../src/main/app-notices';
import { createApplicationRepo, writeRevision } from '../../../src/main/applications';
import { createContentRepo } from '../../../src/main/content';
import { initCore, type Core } from '../../../src/main/db/bootstrap';
import {
  buildExportEntries,
  buildExportZip,
  collectExportSources,
  EXPORT_JSON_NAME,
  EXPORT_README_NAME,
  EXPORT_SENSITIVE_ANSWERS_NAME,
  EXPORT_SENSITIVE_PROFILE_NAME,
} from '../../../src/main/db/export';
import { createGmailTokenStore, GMAIL_TOKEN_FILE } from '../../../src/main/gmail';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createProfileStore } from '../../../src/main/profile';
import { createDiscoveryRepos, createWatchlistRepos } from '../../../src/main/repos';
import { importTex } from '../../../src/main/resume';
import { SECRET_NAMES, type AppNotice } from '../../../src/shared/contracts';
import { fakeKeyWrapper, MIGRATIONS_FOLDER, tempDir, type FakeKeyWrapper } from '../../helpers/security-core';
import { readResumeFixture } from '../../helpers/resume';
import { makeJob } from '../../helpers/discovery-db';

const CANARY = (n: string) => `CANARY-${n}-7f3a9c1e5b`;
const GMAIL_CANARY = 'CANARY-gmail-refresh-1//0gQ9x';

let tmp: { dir: string; cleanup(): void };
let core: Core;
let wrapper: FakeKeyWrapper;

beforeEach(async () => {
  tmp = tempDir('rozgar-m3-export-');
  wrapper = fakeKeyWrapper();
  core = await initCore({ userData: join(tmp.dir, 'userData'), keyWrapper: wrapper, migrationsFolder: MIGRATIONS_FOLDER, version: '0.0.0-test' });
});
afterEach(() => {
  core.close();
  tmp.cleanup();
});

/** M5-0: the export's watchlist sources over the test core. */
function watchlistDeps() {
  const w = createWatchlistRepos(core.db.orm);
  return { companies: createDiscoveryRepos(core.db.orm).companies, alerts: w.alerts, imports: w.imports };
}

async function seedEverything() {
  const userData = core.paths.userData;
  // Every secret and the Gmail token hold canaries.
  for (const name of SECRET_NAMES) await core.secrets.set(name, CANARY(name));
  await createGmailTokenStore(join(userData, GMAIL_TOKEN_FILE), core.keyWrapper).save({
    refreshToken: GMAIL_CANARY,
    email: 'jordan.testperson@example.com',
    connectedAt: '2026-11-17T10:00:00.000Z',
    scopes: ['https://www.googleapis.com/auth/gmail.compose'],
    reconnectNeeded: false,
    unrevoked: ['CANARY-gmail-old-token'],
  });
  const profile = createProfileStore({ orm: core.db.orm, cipher: core.fieldCipher });
  profile.set({ contact: { firstName: 'Jordan', lastName: 'Testperson', email: 'jordan.testperson@example.com', phone: '416-555-0100', city: 'Toronto', province: 'ON' }, letterMotivation: 'I like building tools.' });
  const content = createContentRepo(core.db.orm);
  const tex = importTex(readResumeFixture('master.tex'));
  content.upsert(tex.items);
  content.setTemplate(tex.template, 'master.tex');
  const repos = createDiscoveryRepos(core.db.orm);
  const { id: companyId } = repos.companies.upsertBoard({ name: 'Acme', atsType: 'greenhouse', boardSlug: 'acme', discoveredVia: 'seed' });
  const job = makeJob({ externalId: 'x1', companyName: 'Acme', boardSlug: 'acme' });
  const jobId = repos.jobs.upsertMany([{ job: { ...job, url: 'https://boards.greenhouse.io/acme/jobs/1', applyUrl: 'https://boards.greenhouse.io/acme/jobs/1' }, companyId }], new Date().toISOString()).inserted[0]!.id;
  const appRepo = createApplicationRepo(core.db.orm, core.fieldCipher);
  const app = appRepo.ensureForJob(jobId, 'ats_form');
  const artifactsDir = join(userData, 'artifacts');
  const files = writeRevision(artifactsDir, app.id, [
    { kind: 'resume_pdf', name: 'Jordan Testperson Resume.pdf', data: '%PDF-1.4 resume', atsReport: { passed: true, pageCount: 1, checks: [] } },
    { kind: 'cover_letter_txt', name: 'Jordan Testperson Cover Letter.txt', data: 'Dear Acme Hiring Team,\n\nHello.' },
  ]);
  appRepo.writeDraft(app.id, {
    resume: { jobId, sections: [], skills: ['TypeScript'] },
    groundingIssues: [],
    missingSkills: ['Go'],
    coverLetter: 'Dear Acme Hiring Team,\n\nHello.',
    answers: [{ question: 'Why us?', answer: 'Because.', origin: 'user' }],
    artifacts: files,
    status: 'prepared',
    preparedAt: new Date().toISOString(),
  });
  // A file outside Rozgar's folder referenced by a (tampered) artifact row is never copied.
  const outside = join(tmp.dir, 'outside-secret.txt');
  writeFileSync(outside, 'OUTSIDE-FILE-CANARY');
  core.db.sqlite.prepare("INSERT INTO artifact (application_id, kind, path, sha256) VALUES (?, 'resume_tex', ?, ?)").run(app.id, outside, 'a'.repeat(64));
  const trackerDir = join(tmp.dir, 'tracker');
  mkdirSync(trackerDir);
  writeFileSync(join(trackerDir, 'Tracker.xlsx'), 'PK\u0003\u0004 fake workbook');
  core.settings.setTrackerFolder(trackerDir);
  return { profile, content, repos, appRepo, artifactsDir, appId: app.id };
}

describe('data.export', () => {
  it('contains the content pool, the decrypted Profile, applications, settings and the tracker; no secrets, tokens or keys', async () => {
    const s = await seedEverything();
    const zipBytes = buildExportZip(
      collectExportSources({ appVersion: '0.0.0-test', settings: core.settings, profile: s.profile, content: s.content, applications: s.appRepo, jobs: s.repos.jobs, artifactsDir: s.artifactsDir, watchlist: watchlistDeps() }),
    );
    const zip = await JSZip.loadAsync(zipBytes);
    const names = Object.keys(zip.files).sort();
    expect(names).toEqual(
      [
        EXPORT_JSON_NAME,
        EXPORT_README_NAME,
        EXPORT_SENSITIVE_PROFILE_NAME,
        EXPORT_SENSITIVE_ANSWERS_NAME,
        'Tracker.xlsx',
        `artifacts/${s.appId}/Jordan Testperson Cover Letter.txt`,
        `artifacts/${s.appId}/Jordan Testperson Resume.pdf`,
      ].sort(),
    );
    // The decrypted Profile is in the sensitive section (export v2, B4-03; v3 adds sensitive/answers.json, B4-X01).
    const json = JSON.parse(await zip.file(EXPORT_JSON_NAME)!.async('string')) as Record<string, unknown> & {
      contentPool: unknown[];
      applications: Array<{ application: { id: number; revision: number }; job: { companyName: string }; draft: { answers: unknown[] }; files: Array<{ kind: string; file: string | null }> }>;
      settings: { tracker: { folder: string } };
      masterResume: { sourceName: string } | null;
    };
    expect(json['format']).toBe('rozgar-export');
    const { profile } = JSON.parse(await zip.file(EXPORT_SENSITIVE_PROFILE_NAME)!.async('string')) as { profile: { contact: { firstName: string }; letterMotivation: string } };
    expect(profile.contact.firstName).toBe('Jordan');
    expect(profile.letterMotivation).toBe('I like building tools.');
    expect(json.contentPool.length).toBeGreaterThan(10);
    expect(json.masterResume?.sourceName).toBe('master.tex');
    expect(json.applications).toHaveLength(1);
    expect(json.applications[0]).toMatchObject({ application: { id: s.appId, revision: 1 }, job: { companyName: 'Acme' } });
    expect(json.applications[0]!.draft.answers).toHaveLength(1);
    // The tampered row's file is listed but not copied.
    expect(json.applications[0]!.files.find((f) => f.kind === 'resume_tex')).toMatchObject({ file: null });
    expect(await zip.file('Tracker.xlsx')!.async('string')).toContain('fake workbook');

    // Raw scan (the archive is uncompressed): no secret, token, key or outside file anywhere.
    const raw = Buffer.from(zipBytes).toString('latin1');
    const forbidden = [...SECRET_NAMES.map(CANARY), GMAIL_CANARY, 'CANARY-gmail-old-token', 'OUTSIDE-FILE-CANARY'];
    for (const keyFile of [core.paths.dbKeyFile, core.paths.fieldKeyFile]) {
      const blob = readFileSync(keyFile);
      const { value } = await wrapper.unwrap(blob);
      forbidden.push(value, Buffer.from(value, 'hex').toString('base64'), blob.toString('base64'));
    }
    forbidden.push(readFileSync(core.paths.secretsFile, 'utf8').slice(0, 200));
    for (const f of forbidden) expect(raw.includes(f), `export contains ${f.slice(0, 24)}…`).toBe(false);
    // The secrets file names never appear either (nothing reads them).
    expect(raw).not.toMatch(/secrets\.enc|db\.key|field\.key|gmail-token/);
  });

  it('JSON entry is first; the zip has valid CRCs and sizes (round-trips through JSZip with checks)', async () => {
    const s = await seedEverything();
    const src = collectExportSources({ appVersion: '1', settings: core.settings, profile: s.profile, content: s.content, applications: s.appRepo, jobs: s.repos.jobs, artifactsDir: s.artifactsDir, watchlist: watchlistDeps() });
    const entries = buildExportEntries(src);
    expect(entries[0]!.name).toBe(EXPORT_JSON_NAME);
    const zip = await JSZip.loadAsync(buildExportZip(src), { checkCRC32: true });
    for (const e of entries) expect(Buffer.from(await zip.file(e.name)!.async('uint8array')).equals(Buffer.from(e.data))).toBe(true);
  });

  it('works with nothing set up (no tracker folder, no applications, no master resume)', async () => {
    const profile = createProfileStore({ orm: core.db.orm, cipher: core.fieldCipher });
    const content = createContentRepo(core.db.orm);
    const repos = createDiscoveryRepos(core.db.orm);
    const src = collectExportSources({ appVersion: '1', settings: core.settings, profile, content, applications: createApplicationRepo(core.db.orm, core.fieldCipher), jobs: repos.jobs, artifactsDir: join(tmp.dir, 'missing'), watchlist: watchlistDeps() });
    const zip = await JSZip.loadAsync(buildExportZip(src));
    expect(Object.keys(zip.files)).toEqual([EXPORT_JSON_NAME, EXPORT_README_NAME, EXPORT_SENSITIVE_PROFILE_NAME, EXPORT_SENSITIVE_ANSWERS_NAME]);
    const json = JSON.parse(await zip.file(EXPORT_JSON_NAME)!.async('string')) as { applications: unknown[]; masterResume: unknown; files: { tracker: unknown } };
    expect(json).toMatchObject({ applications: [], masterResume: null, files: { tracker: null } });
  });
});

describe('app notices', () => {
  const trusted = { senderFrame: { url: 'app://rozgar/index.html' } } as unknown as IpcSenderEvent;

  function wire(env: Parameters<typeof createNoticeService>[0]['cloudEnv'] = { platform: 'darwin', home: '/Users/jordan' }) {
    const store = createNoticeStore({ orm: core.db.orm, userData: core.paths.userData });
    const notices = createNoticeService({ store, cloudEnv: env });
    const handlers: IpcHandlers = {};
    registerNoticeHandlers(handlers, { notices });
    const router = createIpcRouter({ isTrustedSender: () => true, handlers });
    const list = async () => {
      const r = await router.dispatch('app.notices', trusted, undefined);
      if (!r.ok) throw new Error(r.error.message);
      return r.data as AppNotice[];
    };
    const dismiss = (id: string) => router.dispatch('app.dismissNotice', trusted, { id });
    return { store, notices, list, dismiss };
  }

  it('wipe → pending file → shown on the next start (once), dismissable through IPC', async () => {
    const userData = core.paths.userData;
    expect(writePendingNotices(userData, [gmailNotRevokedNotice(new Date('2026-11-17T12:00:00Z'))])).toBe(true);
    expect(existsSync(join(userData, PENDING_NOTICES_FILE))).toBe(true);
    const w = wire();
    expect(w.store.importPending()).toBe(1);
    expect(existsSync(join(userData, PENDING_NOTICES_FILE))).toBe(false);
    const shown = await w.list();
    expect(shown).toEqual([{ id: 'gmail_not_revoked', kind: 'gmail_not_revoked', message: NOTICE_MESSAGES.gmailNotRevoked, at: '2026-11-17T12:00:00.000Z' }]);
    expect(shown[0]!.message).toContain('https://myaccount.google.com/connections');
    // A second start imports nothing.
    expect(w.store.importPending()).toBe(0);
    expect(await w.dismiss('gmail_not_revoked')).toEqual({ ok: true, data: { ok: true } });
    expect(await w.list()).toEqual([]);
    expect(await w.dismiss('unknown-id')).toEqual({ ok: true, data: { ok: true } });
    expect((await w.dismiss('')).ok).toBe(false);
  });

  it('a corrupt or oversized pending file is ignored and removed', () => {
    const file = join(core.paths.userData, PENDING_NOTICES_FILE);
    const w = wire();
    for (const body of ['{not json', JSON.stringify({ notices: [{ id: 'x', kind: 'evil', message: 'm', at: 'now' }] }), 'x'.repeat(70_000)]) {
      writeFileSync(file, body);
      expect(w.store.importPending()).toBe(0);
      expect(existsSync(file)).toBe(false);
    }
    expect(w.store.list()).toEqual([]);
  });

  it('tracker in a cloud folder: raised once, dismiss sticks while the condition lasts, resolved when moved', async () => {
    const w = wire();
    const icloud = '/Users/jordan/Library/Mobile Documents/com~apple~CloudDocs/Jobs';
    w.notices.checkTracker(icloud);
    w.notices.checkTracker(icloud);
    let shown = await w.list();
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ kind: 'tracker_cloud_folder' });
    expect(shown[0]!.message).toContain('iCloud Drive');
    await w.dismiss(shown[0]!.id);
    w.notices.checkTracker(icloud);
    expect(await w.list()).toEqual([]);
    // Another cloud folder: a new notice.
    w.notices.checkTracker('/Users/jordan/Library/CloudStorage/OneDrive-Contoso/Tracker');
    shown = await w.list();
    expect(shown).toHaveLength(1);
    expect(shown[0]!.message).toContain('OneDrive');
    // A local folder resolves it.
    w.notices.checkTracker('/Users/jordan/Jobs');
    expect(await w.list()).toEqual([]);
    w.notices.checkTracker(null);
    expect(await w.list()).toEqual([]);
  });

  it('Tracker.numbers newer than Tracker.xlsx (or no .xlsx) raises tracker_numbers; exporting back to .xlsx resolves it', async () => {
    const w = wire();
    const dir = join(tmp.dir, 'local-tracker');
    mkdirSync(dir);
    writeFileSync(join(dir, 'Tracker.numbers'), 'numbers');
    w.notices.checkTracker(dir);
    expect((await w.list()).map((n) => n.kind)).toEqual(['tracker_numbers']);
    const xlsx = join(dir, 'Tracker.xlsx');
    writeFileSync(xlsx, 'PK');
    const later = new Date(Date.now() + 60_000);
    utimesSync(xlsx, later, later);
    w.notices.checkTracker(dir);
    expect(await w.list()).toEqual([]);
    const evenLater = new Date(Date.now() + 120_000);
    utimesSync(join(dir, 'Tracker.numbers'), evenLater, evenLater);
    w.notices.checkTracker(dir);
    expect((await w.list()).map((n) => n.kind)).toEqual(['tracker_numbers']);
  });

  it('notices persist across a restart (DB) and stay capped', () => {
    const w = wire();
    for (let i = 0; i < 250; i++) w.store.raise(`info:${i}`, 'info', `note ${i}`);
    expect(w.store.list()).toHaveLength(200);
    const again = createNoticeStore({ orm: core.db.orm, userData: core.paths.userData });
    expect(again.list()).toHaveLength(200);
    again.resolve('info:*');
    expect(again.list()).toEqual([]);
  });
});
