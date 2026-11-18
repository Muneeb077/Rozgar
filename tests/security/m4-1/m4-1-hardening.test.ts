/**
 * M4-1 security tests: B3-09 (a resume PDF that failed the ATS check opens for viewing with the same
 * file checks, is never uploaded), retention's "removed after N days" message, B3-05 last-used
 * times (nothing about a value, removed on wipe), and the Rozgar browser's real-time Safe Browsing
 * lookups (the `www.gstatic.com` request) staying off. Synthetic data only.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerApplicationHandlers } from '../../../src/main/applications';
import { revisionWrittenAt } from '../../../src/main/applications/open-artifact';
import { resolveUploadArtifact, UploadRefusedError } from '../../../src/main/apply/artifacts';
import { applyLaunchOptions, ROZGAR_BROWSER_BACKGROUND_HOSTS, ROZGAR_DISABLED_FEATURES } from '../../../src/main/apply/browser';
import { artifact } from '../../../src/main/db/schema';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createSecretsStore, SECRETS_LAST_USED_FILE, type SecretsStore } from '../../../src/main/secrets/store';
import { registerSettingsHandlers } from '../../../src/main/settings/handlers';
import { SECRET_NAMES, type SettingsView } from '../../../src/shared/contracts/settings';
import { setup, type Ctx } from '../../integration/m2/helpers';
import { fakeKeyWrapper, tempDir } from '../../helpers/security-core';

const trusted = { senderFrame: { url: 'app://rozgar/index.html' } } as unknown as IpcSenderEvent;

describe('B3-09: a resume PDF that failed the ATS check', () => {
  let c: Ctx;
  let opened: string[];
  beforeEach(async () => {
    opened = [];
    c = await setup({ openPath: (p) => (opened.push(p), Promise.resolve('')) });
    c.tailoring.atsFails = true;
  });
  afterEach(() => c.cleanup());

  const open = (applicationId: number) => {
    const handlers: IpcHandlers = {};
    registerApplicationHandlers(handlers, { applications: c.service, apply: { fill: () => Promise.reject(new Error('unused')) } });
    return createIpcRouter({ isTrustedSender: () => true, handlers }).dispatch('applications.openArtifact', trusted, { applicationId, kind: 'resume_pdf' });
  };
  const resumeRow = (id: number) => c.t.db.orm.select().from(artifact).where(eq(artifact.applicationId, id)).all().find((a) => a.kind === 'resume_pdf')!;

  it('is stored marked as failed, opens for viewing, and the upload gate still refuses it', async () => {
    const p = await c.service.prepare(c.addJob());
    const row = resumeRow(p.application.id);
    expect(row.atsReport?.passed).toBe(false);
    expect(await open(p.application.id)).toEqual({ ok: true, data: { ok: true } });
    expect(opened).toHaveLength(1);
    expect(() => resolveUploadArtifact(p.artifacts, p.application.id, 'resume_pdf', c.artifactsDir)).toThrow(UploadRefusedError);
    // The stored report is unchanged by opening it.
    expect(resumeRow(p.application.id).atsReport?.passed).toBe(false);
  });

  it('a changed failed PDF is not opened either (same sha256 check)', async () => {
    const p = await c.service.prepare(c.addJob());
    writeFileSync(resumeRow(p.application.id).path, '%PDF-1.7 tampered');
    expect(await open(p.application.id)).toMatchObject({ ok: false });
    expect(opened).toEqual([]);
  });

  it('a file removed by retention says so, with the configured number of days', async () => {
    c.tailoring.atsFails = false;
    c.settings.data.artifactRetentionDays = 30;
    const p = await c.service.prepare(c.addJob());
    const row = resumeRow(p.application.id);
    const oldRev = `r${(Date.now() - 40 * 86_400_000).toString(36)}0123abcd`;
    const gone = join(dirname(dirname(row.path)), oldRev, 'Resume.pdf');
    c.t.db.orm.update(artifact).set({ path: gone }).where(eq(artifact.id, row.id)).run();
    const r = await open(p.application.id);
    expect(r).toMatchObject({ ok: false });
    expect((r as { error: { message: string } }).error.message).toMatch(/removed after 30 days/);
    expect(opened).toEqual([]);
    expect(revisionWrittenAt(gone)).not.toBeNull();
    expect(revisionWrittenAt('/x/not-a-revision/Resume.pdf')).toBeNull();
  });
});

describe('B3-05: last-used times of keys', () => {
  let dir: ReturnType<typeof tempDir>;
  let store: SecretsStore;
  let now: Date;
  const VALUE = 'sk-ant-CANARY-m4-1-0123456789abcdef';
  beforeEach(() => {
    dir = tempDir('rozgar-m4-1-secrets-');
    now = new Date('2026-11-17T12:00:00.000Z');
    store = createSecretsStore({ file: join(dir.dir, 'secrets.enc.json'), keyWrapper: fakeKeyWrapper(), now: () => now });
  });
  afterEach(() => dir.cleanup());
  const usedFile = () => join(dir.dir, SECRETS_LAST_USED_FILE);

  it('null until used; a request use is recorded; a test decrypt without marking is not', async () => {
    await store.set('anthropic_api_key', VALUE);
    expect(store.lastUsed().anthropic_api_key).toBeNull();
    await store.getForUse('anthropic_api_key', { markUsed: false });
    expect(store.lastUsed().anthropic_api_key).toBeNull();
    await store.getForUse('anthropic_api_key');
    expect(store.lastUsed().anthropic_api_key).toBe('2026-11-17T12:00:00.000Z');
    now = new Date('2026-11-17T13:00:00.000Z');
    store.markUsed('anthropic_api_key');
    expect(store.lastUsed().anthropic_api_key).toBe('2026-11-17T13:00:00.000Z');
  });

  it('the file holds only timestamps, nothing about a value (no value, prefix, length or hash)', async () => {
    await store.set('anthropic_api_key', VALUE);
    await store.getForUse('anthropic_api_key');
    const text = readFileSync(usedFile(), 'utf8');
    expect(text).not.toContain(VALUE);
    expect(text).not.toContain('sk-ant');
    expect(text).not.toContain(String(VALUE.length));
    expect(JSON.parse(text)).toEqual({ version: 1, lastUsed: { anthropic_api_key: '2026-11-17T12:00:00.000Z' } });
    if (process.platform !== 'win32') expect((await import('node:fs')).statSync(usedFile()).mode & 0o777).toBe(0o600);
  });

  it('replacing or clearing a key forgets its last use; a key that is not stored is never marked', async () => {
    await store.set('github_token', 'ghp_synthetic_token_value');
    await store.getForUse('github_token');
    await store.set('github_token', 'ghp_synthetic_token_value_2');
    expect(store.lastUsed().github_token).toBeNull();
    await store.getForUse('github_token');
    await store.clear('github_token');
    expect(store.lastUsed().github_token).toBeNull();
    store.markUsed('jooble_api_key');
    expect(store.lastUsed().jooble_api_key).toBeNull();
  });

  it('wipe (clearAll) removes the file and nothing recreates it', async () => {
    await store.set('anthropic_api_key', VALUE);
    await store.getForUse('anthropic_api_key');
    expect(existsSync(usedFile())).toBe(true);
    await store.clearAll();
    expect(existsSync(usedFile())).toBe(false);
    store.markUsed('anthropic_api_key');
    expect(existsSync(usedFile())).toBe(false);
  });

  it('settings.get reports the times and the tracker status, never a value', async () => {
    await store.set('anthropic_api_key', VALUE);
    await store.getForUse('anthropic_api_key');
    const handlers: IpcHandlers = {};
    registerSettingsHandlers(handlers, {
      settings: { get: () => ({}) as never, set: () => ({}) as never, setTrackerFolder: () => ({}) as never, onChange: () => () => undefined },
      secrets: store,
      secretsLastUsed: () => store.lastUsed(),
      trackerStatus: () => ({ lastSyncedAt: '2026-11-17T11:00:00.000Z' }),
    });
    const view = (await handlers['settings.get']!(undefined, { event: trusted })) as SettingsView;
    expect(view.status.secretsLastUsed.anthropic_api_key).toBe('2026-11-17T12:00:00.000Z');
    expect(Object.keys(view.status.secretsLastUsed).sort()).toEqual([...SECRET_NAMES].sort());
    expect(view.status.tracker).toEqual({ lastSyncedAt: '2026-11-17T11:00:00.000Z' });
    expect(JSON.stringify(view)).not.toContain(VALUE);
  });
});

describe('Rozgar browser: no www.gstatic.com (Safe Browsing real-time lookups off)', () => {
  it('the launch switches turn the lookups off, keep the component updater, and the remaining hosts are documented', () => {
    expect(ROZGAR_DISABLED_FEATURES).toContain('SafeBrowsingHashPrefixRealTimeLookups');
    const o = applyLaunchOptions('chrome');
    const features = o.args.filter((a) => a.startsWith('--disable-features='));
    expect(features).toHaveLength(1);
    expect(features[0]!.split('=')[1]!.split(',')).toContain('SafeBrowsingHashPrefixRealTimeLookups');
    expect(o.ignoreDefaultArgs).toContain('--disable-component-update');
    expect([...ROZGAR_BROWSER_BACKGROUND_HOSTS].sort()).toEqual(['clients1.google.com', 'update.googleapis.com']);
    expect(ROZGAR_BROWSER_BACKGROUND_HOSTS.some((h) => h.includes('gstatic'))).toBe(false);
  });
});
