/**
 * M4-3, SECURITY §4.12 on a real temp profile after a full mocked flow (seed.ts):
 *
 * Export: exactly the documented contents (export.ts header), the user's data decrypted for the user
 * but no API key, token or key material; written owner-only (0600) to the chosen path only, the way
 * the `data.export` handler writes it (`writeExportFile`), leaving the chosen folder's mode alone
 * (B4-02); re-auth required (REAUTH_ACTIONS). The Profile (every field encrypted at rest) sits in the
 * separate `sensitive/` section, listed in the JSON, with a README.txt saying the zip is unencrypted
 * (B4-03).
 *
 * Wipe: DB, wrapped keys, secrets, logs, artifacts, the Rozgar browser profile, Chromium storage and
 * unfinished writes all removed — nothing of Rozgar left under userData except Chromium's
 * single-instance lock files — the keychain item destroyed through the injected key wrapper, and the
 * Gmail token revoked at (fake) Google first, with the result reported either way.
 */
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect, it } from 'vitest';
import { WIPE_DESCRIPTION, wipeLocalData } from '../../../src/main/db/bootstrap';
import {
  buildExportEntries,
  buildExportZip,
  collectExportSources,
  EXPORT_JSON_NAME,
  EXPORT_README_NAME,
  EXPORT_SENSITIVE_ANSWERS_NAME,
  EXPORT_SENSITIVE_PROFILE_NAME,
  writeExportFile,
} from '../../../src/main/db/export';
import { wipeGmail } from '../../../src/main/db/wipe';
import { createGmailTokenStore, GMAIL_TOKEN_FILE } from '../../../src/main/gmail';
import { createGmailService } from '../../../src/main/gmail/service';
import { REAUTH_ACTIONS, REAUTH_REASONS } from '../../../src/main/reauth/gate';
import { createCompanyRepo, createWatchlistRepos } from '../../../src/main/repos';
import { TRACKER_FILE_NAME } from '../../../src/main/tracker';
import { SECRET_NAMES } from '../../../src/shared/contracts';
import { FAKE_CLIENT } from '../../helpers/fake-google';
import { FIXTURE, findNeedles, seedProfile, type SeededProfile } from './seed';

const root = join(import.meta.dirname, '..', '..', '..');
const seeded: SeededProfile[] = [];
afterEach(() => {
  while (seeded.length) seeded.pop()!.cleanup();
});
async function seed(): Promise<SeededProfile> {
  const s = await seedProfile();
  seeded.push(s);
  return s;
}

const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
/** Every saved secret (canaries) and every OAuth refresh token the fake Google issued. */
const secretNeedles = (s: SeededProfile): string[] => [...SECRET_NAMES.map((n) => FIXTURE.secret(n)), ...s.tokens()];

function sources(s: SeededProfile) {
  return collectExportSources({
    appVersion: '0.0.0-m4-3',
    settings: s.core.settings,
    profile: s.profile,
    content: s.content,
    applications: s.appRepo,
    jobs: s.jobs,
    artifactsDir: s.artifactsDir,
    // M5-0: the company watchlist.
    watchlist: { companies: createCompanyRepo(s.core.db.orm), ...createWatchlistRepos(s.core.db.orm) },
    now: () => new Date('2026-11-17T16:00:00Z'),
  });
}

describe('export (SECURITY §4.12)', () => {
  it('holds exactly the documented contents: the JSON, Tracker.xlsx and every generated document', async () => {
    const s = await seed();
    const entries = buildExportEntries(sources(s));
    const names = entries.map((e) => e.name);
    expect(names[0]).toBe(EXPORT_JSON_NAME);
    expect(names).toContain('Tracker.xlsx');
    const docs = walk(s.artifactsDir);
    expect(names.filter((n) => n.startsWith('artifacts/')).length).toBe(docs.length);
    expect(names.slice(0, 4)).toEqual([EXPORT_JSON_NAME, EXPORT_README_NAME, EXPORT_SENSITIVE_PROFILE_NAME, EXPORT_SENSITIVE_ANSWERS_NAME]);
    const known = new Set([EXPORT_JSON_NAME, EXPORT_README_NAME, EXPORT_SENSITIVE_PROFILE_NAME, EXPORT_SENSITIVE_ANSWERS_NAME, 'Tracker.xlsx']);
    expect(names.every((n) => known.has(n) || /^artifacts\/\d+\/[^/]+$/.test(n)), names.join(', ')).toBe(true);

    const json = JSON.parse(new TextDecoder().decode(entries[0]!.data)) as Record<string, unknown>;
    expect(Object.keys(json)).toEqual(['format', 'version', 'exportedAt', 'appVersion', 'note', 'settings', 'sensitive', 'contentPool', 'masterResume', 'applications', 'watchlist', 'files']);
    // v4 (M5-0): the company watchlist.
    expect(json).toMatchObject({ format: 'rozgar-export', version: 4, watchlist: { companies: [], alerts: [], imports: [] } });
    // The user's own data, decrypted for them (that is the point of an export), in the sensitive section.
    const sensitive = JSON.parse(new TextDecoder().decode(entries[2]!.data)) as { sensitive: boolean; profile: { contact: { email: string }; salary: { min: number } } };
    expect(sensitive.sensitive).toBe(true);
    const profile = sensitive.profile;
    expect(profile.contact.email).toBe(FIXTURE.email);
    expect(profile.salary.min).toBe(FIXTURE.salaryMin);
    expect((json['applications'] as unknown[]).length).toBe(2);
  });

  it('never contains an API key, the Gmail token, wrapped keys, the database or the logs', async () => {
    const s = await seed();
    const zip = Buffer.from(buildExportZip(sources(s)));
    expect(findNeedles(zip, secretNeedles(s))).toEqual([]);
    for (const f of [s.core.paths.dbKeyFile, s.core.paths.fieldKeyFile, s.core.paths.secretsFile, join(s.userData, GMAIL_TOKEN_FILE)]) {
      expect(zip.includes(readFileSync(f).subarray(0, 48)), f).toBe(false);
    }
    const names = Object.keys((await JSZip.loadAsync(zip)).files);
    expect(names.filter((n) => /rozgar\.db|\.key\.enc|secrets|gmail|logs\/|\.log$/i.test(n))).toEqual([]);
  });

  it('is written owner-only (0600) to the chosen path and nowhere else, the way data.export writes it', async () => {
    const s = await seed();
    const chosen = join(s.dir, 'Downloads');
    mkdirSync(chosen);
    writeFileSync(join(chosen, 'other.txt'), 'unrelated');
    const target = join(chosen, 'Rozgar export 2026-11-17.zip');
    writeExportFile(target, buildExportZip(sources(s)));
    expect(readdirSync(chosen).sort()).toEqual(['Rozgar export 2026-11-17.zip', 'other.txt']);
    if (process.platform !== 'win32') expect((statSync(target).mode & 0o777).toString(8)).toBe('600');
    expect(readFileSync(join(chosen, 'other.txt'), 'utf8')).toBe('unrelated');
    // Overwriting an earlier export (the dialog confirmed it) keeps 0600 and leaves no temp file.
    writeFileSync(target, 'older export');
    if (process.platform !== 'win32') chmodSync(target, 0o644);
    writeExportFile(target, buildExportZip(sources(s)));
    expect(readdirSync(chosen).sort()).toEqual(['Rozgar export 2026-11-17.zip', 'other.txt']);
    if (process.platform !== 'win32') expect((statSync(target).mode & 0o777).toString(8)).toBe('600');
    expect(readFileSync(target).subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  });

  it('the data.export handler asks for the path (save dialog), adds .zip, writes only there with writeExportFile', () => {
    const index = readFileSync(join(root, 'src', 'main', 'index.ts'), 'utf8');
    const handler = index.slice(index.indexOf("handlers['data.export']"), index.indexOf("log.info('data exported'"));
    expect(handler).toMatch(/dialog\.showSaveDialog\(win,/);
    expect(handler).toMatch(/if \(r\.canceled \|\| !r\.filePath\) return null;/);
    expect(handler).toMatch(/const target = r\.filePath\.toLowerCase\(\)\.endsWith\('\.zip'\) \? r\.filePath : `\$\{r\.filePath\}\.zip`;/);
    expect(handler.match(/write\w*\(/g)).toEqual(['writeExportFile(']);
    expect(handler).toMatch(/writeExportFile\(target, zip\)/);
  });

  it('requires OS re-auth (Touch ID / password), like wipe', () => {
    expect(REAUTH_ACTIONS).toContain('data.export');
    expect(REAUTH_ACTIONS).toContain('data.wipe');
    expect(REAUTH_REASONS['data.export']).toMatch(/export/);
  });

  // B4-02 (fixed): writePrivateFileAtomic made the *parent* directory private (0700). For the export
  // the parent is the user's own chosen folder (by default ~/Downloads), whose permissions Rozgar
  // must not change; writeExportFile only makes the file 0600.
  it.skipIf(process.platform === 'win32')('B4-02: leaves the permissions of the chosen folder unchanged', async () => {
    const s = await seed();
    for (const mode of [0o755, 0o775, 0o700]) {
      const chosen = join(s.dir, `Shared-${mode.toString(8)}`);
      mkdirSync(chosen);
      chmodSync(chosen, mode);
      writeExportFile(join(chosen, 'Rozgar export.zip'), buildExportZip(sources(s)));
      expect((statSync(chosen).mode & 0o777).toString(8)).toBe(mode.toString(8));
      expect((statSync(join(chosen, 'Rozgar export.zip')).mode & 0o777).toString(8)).toBe('600');
      expect(readdirSync(chosen)).toEqual(['Rozgar export.zip']);
    }
  });

  it.skipIf(process.platform === 'win32')('B4-02: a missing folder is created without chmod; a failed write leaves nothing behind', async () => {
    const s = await seed();
    const target = join(s.dir, 'new', 'nested', 'Rozgar export.zip');
    writeExportFile(target, buildExportZip(sources(s)));
    expect((statSync(target).mode & 0o777).toString(8)).toBe('600');
    // A read-only folder: the write throws (the handler turns it into a message) and leaves no temp file.
    const ro = join(s.dir, 'ReadOnly');
    mkdirSync(ro);
    chmodSync(ro, 0o555);
    try {
      expect(() => writeExportFile(join(ro, 'Rozgar export.zip'), buildExportZip(sources(s)))).toThrow();
      expect(readdirSync(ro)).toEqual([]);
      expect((statSync(ro).mode & 0o777).toString(8)).toBe('555');
    } finally {
      chmodSync(ro, 0o755);
    }
  });

  // B4-03 (fixed): sensitive fields go in a separate `sensitive/` section, named in the JSON, and the
  // zip carries a README.txt saying what is in it and that it is not encrypted.
  it('B4-03: marks the sensitive profile fields in the export', async () => {
    const s = await seed();
    const json = JSON.parse(new TextDecoder().decode(buildExportEntries(sources(s))[0]!.data)) as Record<string, unknown>;
    const marker = Object.entries(json).find(([k]) => /sensitive/i.test(k))?.[1] ?? (json['profile'] as Record<string, unknown>)['sensitiveFields'];
    expect(JSON.stringify(marker)).toMatch(/salary/);
    expect(JSON.stringify(marker)).toMatch(/selfId/);
    expect(JSON.stringify(marker)).toMatch(/workAuthorization/);
  });

  it('B4-03: the profile is only in sensitive/, the JSON points to it, and README.txt says the zip is unencrypted', async () => {
    const s = await seed();
    const zip = await JSZip.loadAsync(buildExportZip(sources(s)));
    const main = await zip.file(EXPORT_JSON_NAME)!.async('string');
    const json = JSON.parse(main) as { profile?: unknown; sensitive: { files: string[]; fields: string[] } };
    expect(json.profile).toBeUndefined();
    expect(json.sensitive.files).toEqual([EXPORT_SENSITIVE_PROFILE_NAME, EXPORT_SENSITIVE_ANSWERS_NAME]);
    for (const f of ['profile.contact', 'profile.workAuthorization', 'profile.requiresSponsorship', 'profile.salary', 'profile.selfId']) expect(json.sensitive.fields).toContain(f);
    // The main JSON does not repeat the Profile's contact details or salary.
    expect(main).not.toContain(FIXTURE.email);
    expect(main).not.toContain(String(FIXTURE.salaryMin));
    expect(Object.keys(zip.files).filter((n) => n.startsWith('sensitive/'))).toEqual([EXPORT_SENSITIVE_PROFILE_NAME, EXPORT_SENSITIVE_ANSWERS_NAME]);
    const sens = JSON.parse(await zip.file(EXPORT_SENSITIVE_PROFILE_NAME)!.async('string')) as { sensitive: boolean; fields: string[]; profile: { contact: { email: string } } };
    expect(sens.sensitive).toBe(true);
    expect(sens.fields).toEqual(json.sensitive.fields);
    expect(sens.profile.contact.email).toBe(FIXTURE.email);
    const readme = await zip.file(EXPORT_README_NAME)!.async('string');
    expect(readme).toMatch(/NOT encrypted/);
    expect(readme).toContain(EXPORT_SENSITIVE_PROFILE_NAME);
    expect(readme).toContain(EXPORT_SENSITIVE_ANSWERS_NAME);
    expect(readme).toMatch(/Never in it: API keys, passwords, the Gmail connection/);
  });
});

describe('wipe (SECURITY §4.12)', () => {
  /** Everything a real profile accumulates besides what the core writes. */
  function addAppWindowAndBrowserData(userData: string): void {
    mkdirSync(join(userData, 'apply-browser', 'Default'), { recursive: true });
    writeFileSync(join(userData, 'apply-browser', 'Default', 'Cookies'), `cookie for ${FIXTURE.email}`);
    writeFileSync(join(userData, 'apply-browser', 'Local State'), '{}');
    mkdirSync(join(userData, 'Local Storage', 'leveldb'), { recursive: true });
    writeFileSync(join(userData, 'Local Storage', 'leveldb', '000003.log'), FIXTURE.fullName);
    writeFileSync(join(userData, 'Preferences'), '{}');
    writeFileSync(join(userData, `secrets.enc.json.${process.pid}.1.tmp`), 'half-written');
    writeFileSync(join(userData, 'SingletonLock'), 'host-123');
  }

  it('removes everything of Rozgar under userData, destroys the keychain item, revokes Gmail first', async () => {
    const s = await seed();
    addAppWindowAndBrowserData(s.userData);
    const refresh = s.tokens();
    expect(refresh.length).toBeGreaterThan(0);
    let destroyed = 0;
    const keyWrapper = {
      destroy: () => {
        destroyed++;
        return Promise.resolve(true);
      },
    };
    const before = readdirSync(s.userData).sort();
    for (const n of ['data', 'logs', 'artifacts', 'apply-browser', 'db.key.enc', 'field.key.enc', 'secrets.enc.json', GMAIL_TOKEN_FILE]) expect(before).toContain(n);

    // Order of src/main/index.ts: close the core, revoke Gmail, then delete.
    s.core.close();
    const gmailRevoked = await wipeGmail(s.gmail, join(s.userData, GMAIL_TOKEN_FILE));
    const removed = await wipeLocalData(s.core.paths, s.core.secrets, { keyWrapper });

    expect(gmailRevoked).toBe(true);
    expect(s.google.revoked).toEqual(expect.arrayContaining(refresh));
    expect(destroyed).toBe(1);
    expect(removed).toEqual(expect.arrayContaining(['secrets', 'database', 'database key', 'field key', 'logs', 'app window data', 'unfinished writes', 'keychain item']));
    expect(removed.filter((r) => r.includes('not removed'))).toEqual([]);
    // Only Chromium's single-instance lock (no user data) is left.
    expect(readdirSync(s.userData)).toEqual(['SingletonLock']);
    // The user's own tracker folder is theirs: not part of the wipe (WIPE_DESCRIPTION does not list it).
    expect(existsSync(join(s.trackerDir, TRACKER_FILE_NAME))).toBe(true);
  });

  it('reports a Gmail revoke Google did not confirm, and still deletes the token', async () => {
    const s = await seed();
    const tokenFile = join(s.userData, GMAIL_TOKEN_FILE);
    // Google unreachable (every request fails like a DNS error): the revoke cannot be confirmed.
    const down = new Proxy(s.google.http, {
      get: (t, p, r) => {
        const v = Reflect.get(t, p, r) as unknown;
        return typeof v === 'function' ? () => Promise.reject(Object.assign(new Error('getaddrinfo ENOTFOUND oauth2.googleapis.com'), { code: 'ENOTFOUND' })) : v;
      },
    });
    const offline = createGmailService({
      http: down,
      store: createGmailTokenStore(tokenFile, s.wrapper),
      clientCredentials: () => Promise.resolve(FAKE_CLIENT),
      openExternal: () => Promise.resolve(),
    });
    await offline.init();
    expect(offline.status().connected).toBe(true);
    s.core.close();
    const gmailRevoked = await wipeGmail(offline, tokenFile);
    await wipeLocalData(s.core.paths, s.core.secrets, {});
    expect(gmailRevoked).toBe(false);
    expect(existsSync(tokenFile)).toBe(false);
    expect(readdirSync(s.userData)).toEqual([]);
  });

  it('without a running Gmail service, a token file left on disk is reported as not revoked', async () => {
    const s = await seed();
    s.core.close();
    expect(await wipeGmail(null, join(s.userData, GMAIL_TOKEN_FILE))).toBe(false);
    expect(await wipeGmail(null, join(s.dir, 'never-connected', GMAIL_TOKEN_FILE))).toBe(true);
  });

  it('the confirmation lists every kind of data the wipe deletes', () => {
    const text = WIPE_DESCRIPTION.join('\n');
    for (const re of [/database/i, /encryption keys/i, /API keys and tokens/i, /log files/i, /Browser storage/i, /keychain/i]) expect(text).toMatch(re);
  });
});
