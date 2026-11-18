/**
 * B4-01 (M4-4): `app.finishSetup` records `settings.onboarding.finishedAt` once, `settings.set` cannot
 * touch it, a wipe resets it, and the scheduler gate opens on it (with the pre-M4 proxy as fallback).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultSettings, SettingsPatchSchema } from '../../../src/shared/contracts/settings';
import { channels } from '../../../src/shared/contracts/ipc';
import { initDatabase, type RozgarDb } from '../../../src/main/db/client';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createAppPaths, preparePrivateDirs } from '../../../src/main/paths';
import { registerSettingsHandlers } from '../../../src/main/settings/handlers';
import { createSettingsStore, deleteStoredSettings, type SettingsStore } from '../../../src/main/settings/store';
import { registerSetupHandlers, setupFinishedGate } from '../../../src/main/scheduler';
import { MIGRATIONS_FOLDER, fakeKeyWrapper, tempDir } from '../../helpers/security-core';

let tmp: ReturnType<typeof tempDir>;
let db: RozgarDb;
let store: SettingsStore;
let router: ReturnType<typeof createIpcRouter>;
let clock: Date;
const event = {} as IpcSenderEvent;

beforeEach(async () => {
  clock = new Date('2026-11-17T09:00:00.000Z');
  tmp = tempDir('rozgar-b4-01-');
  const paths = createAppPaths(tmp.dir);
  preparePrivateDirs(paths);
  db = await initDatabase({ paths, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER });
  store = createSettingsStore(db.orm);
  const handlers: IpcHandlers = {};
  registerSettingsHandlers(handlers, {
    settings: store,
    secrets: { configured: () => ({ anthropic_api_key: false, adzuna_app_id: false, adzuna_app_key: false, jooble_api_key: false, github_token: false, gmail_client_id: false, gmail_client_secret: false }) },
  });
  registerSetupHandlers(handlers, { settings: store, now: () => clock });
  router = createIpcRouter({ handlers, isTrustedSender: () => true });
});
afterEach(() => {
  db.close();
  tmp.cleanup();
});

describe('B4-01: settings.onboarding.finishedAt', () => {
  it('defaults to null', () => {
    expect(defaultSettings().onboarding).toEqual({ finishedAt: null });
    expect(store.get().onboarding).toEqual({ finishedAt: null });
  });

  it('app.finishSetup records the first finish, persists it, and keeps it on later calls', async () => {
    expect(channels['app.finishSetup'].output.parse({ ok: true })).toEqual({ ok: true });
    expect(await router.dispatch('app.finishSetup', event, undefined)).toEqual({ ok: true, data: { ok: true } });
    expect(store.get().onboarding.finishedAt).toBe('2026-11-17T09:00:00.000Z');
    clock = new Date('2026-11-18T09:00:00.000Z');
    expect(await router.dispatch('app.finishSetup', event, undefined)).toEqual({ ok: true, data: { ok: true } });
    expect(createSettingsStore(db.orm).get().onboarding.finishedAt).toBe('2026-11-17T09:00:00.000Z');
  });

  it('takes no input', async () => {
    const r = await router.dispatch('app.finishSetup', event, { finishedAt: '2020-01-01T00:00:00.000Z' });
    expect(r.ok).toBe(false);
    expect(store.get().onboarding.finishedAt).toBeNull();
  });

  it('settings.set cannot set it (not in the patch schema)', async () => {
    expect(SettingsPatchSchema.safeParse({ onboarding: { finishedAt: '2026-11-17T09:00:00.000Z' } }).success).toBe(false);
    const r = await router.dispatch('settings.set', event, { onboarding: { finishedAt: '2026-11-17T09:00:00.000Z' } });
    expect(r.ok).toBe(false);
    expect(store.get().onboarding.finishedAt).toBeNull();
  });

  it('a later settings.set keeps it; deleting the stored settings (wipe) resets it', async () => {
    await router.dispatch('app.finishSetup', event, undefined);
    store.set({ latex: { compiler: 'pdflatex' } });
    expect(store.get().onboarding.finishedAt).toBe('2026-11-17T09:00:00.000Z');
    deleteStoredSettings(db.orm);
    expect(store.get().onboarding.finishedAt).toBeNull();
  });
});

describe('B4-01: the scheduler gate', () => {
  const gate = (o: { resume: boolean; finished: string | null; lastRun: string | null }) =>
    setupFinishedGate({
      settings: { get: () => ({ ...defaultSettings(), onboarding: { finishedAt: o.finished } }) },
      hasMasterResume: () => o.resume,
      lastDiscoveryStartedAt: () => o.lastRun,
    })();

  it('opens when the setup is finished, even without a first search (the B4-01 repro)', () => {
    expect(gate({ resume: true, finished: '2026-11-17T09:00:00.000Z', lastRun: null })).toBe(true);
  });
  it('stays closed before the setup is finished and before any search', () => {
    expect(gate({ resume: true, finished: null, lastRun: null })).toBe(false);
  });
  it('keeps the pre-M4 proxy: a first search counts as finished', () => {
    expect(gate({ resume: true, finished: null, lastRun: '2026-11-16T09:00:00.000Z' })).toBe(true);
  });
  it('never opens without a master resume (nothing to score against)', () => {
    expect(gate({ resume: false, finished: '2026-11-17T09:00:00.000Z', lastRun: '2026-11-16T09:00:00.000Z' })).toBe(false);
  });
});
