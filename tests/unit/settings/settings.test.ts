import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultSettings } from '../../../src/shared/contracts/settings';
import { initDatabase, type RozgarDb } from '../../../src/main/db/client';
import { appSetting } from '../../../src/main/db/schema';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createAppPaths, preparePrivateDirs } from '../../../src/main/paths';
import { registerSettingsHandlers } from '../../../src/main/settings/handlers';
import { createSettingsStore, type SettingsStore } from '../../../src/main/settings/store';
import { MIGRATIONS_FOLDER, fakeKeyWrapper, tempDir } from '../../helpers/security-core';

let tmp: ReturnType<typeof tempDir>;
let db: RozgarDb;
let store: SettingsStore;
let router: ReturnType<typeof createIpcRouter>;
const event = {} as IpcSenderEvent;

beforeEach(async () => {
  tmp = tempDir('rozgar-settings-');
  const paths = createAppPaths(tmp.dir);
  preparePrivateDirs(paths);
  db = await initDatabase({ paths, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER });
  store = createSettingsStore(db.orm);
  const handlers: IpcHandlers = {};
  registerSettingsHandlers(handlers, {
    settings: store,
    secrets: { configured: () => ({ anthropic_api_key: true, adzuna_app_id: false, adzuna_app_key: false, jooble_api_key: false, github_token: false, gmail_client_id: false, gmail_client_secret: false }) },
  });
  router = createIpcRouter({ handlers, isTrustedSender: () => true });
});
afterEach(() => {
  db.close();
  tmp.cleanup();
});

describe('settings store', () => {
  it('returns defaults when nothing is stored', () => {
    expect(store.get()).toEqual(defaultSettings());
  });

  it('a patch replaces only the given sections, whole', () => {
    const d = defaultSettings();
    store.set({ latex: { compiler: 'pdflatex' } });
    store.set({ discovery: { ...d.discovery, dailySoftCap: 15, scheduleTimes: ['08:30'] } });
    const s = store.get();
    expect(s.latex.compiler).toBe('pdflatex');
    expect(s.discovery.dailySoftCap).toBe(15);
    expect(s.discovery.scheduleTimes).toEqual(['08:30']);
    expect(s.ai).toEqual(d.ai);
    expect(s.apply).toEqual(d.apply);
  });

  it('persists across reopen', () => {
    store.set({ apply: { browser: 'msedge' } });
    expect(createSettingsStore(db.orm).get().apply.browser).toBe('msedge');
  });

  it('setTrackerFolder is the only way to change tracker.folder', () => {
    expect(store.setTrackerFolder('/Users/x/Documents').tracker.folder).toBe('/Users/x/Documents');
    store.set({ latex: { compiler: 'tectonic' } });
    expect(store.get().tracker.folder).toBe('/Users/x/Documents');
  });

  it('an invalid stored section falls back to its defaults only', () => {
    store.set({ latex: { compiler: 'pdflatex' } });
    db.orm.insert(appSetting).values({ key: 'settings.apply', value: { browser: 'netscape' } }).run();
    const s = store.get();
    expect(s.apply).toEqual(defaultSettings().apply);
    expect(s.latex.compiler).toBe('pdflatex');
  });

  it('notifies listeners', () => {
    const seen: string[] = [];
    const off = store.onChange((s) => seen.push(s.latex.compiler));
    store.set({ latex: { compiler: 'pdflatex' } });
    off();
    store.set({ latex: { compiler: 'tectonic' } });
    expect(seen).toEqual(['pdflatex']);
  });
});

describe('settings IPC handlers', () => {
  it('settings.get returns settings plus presence-only status', async () => {
    const r = await router.dispatch('settings.get', event, undefined);
    expect(r).toEqual({
      ok: true,
      data: {
        settings: defaultSettings(),
        status: {
          secretsConfigured: expect.objectContaining({ anthropic_api_key: true, github_token: false }) as unknown,
          gmail: { connected: false, email: null },
          secretsLastUsed: expect.objectContaining({ anthropic_api_key: null, github_token: null }) as unknown,
          tracker: { lastSyncedAt: null },
        },
      },
    });
  });

  it('settings.set applies patch semantics and returns the full settings', async () => {
    const r = await router.dispatch('settings.set', event, { latex: { compiler: 'pdflatex' } });
    expect(r.ok).toBe(true);
    expect((r as { data: { latex: unknown; apply: unknown } }).data).toMatchObject({
      latex: { compiler: 'pdflatex' },
      apply: { browser: 'chrome' },
    });
    expect(store.get().latex.compiler).toBe('pdflatex');
  });

  it('settings.set fills section defaults from the schema', async () => {
    await router.dispatch('settings.set', event, { ai: { localOnly: true, providerByTask: { score: 'ollama', tailor: 'ollama', cover_letter: 'ollama', answer: 'ollama' } } });
    const s = store.get();
    expect(s.ai.ollama.baseUrl).toBe('http://127.0.0.1:11434');
  });

  it.each([
    [{ tracker: { folder: '/etc' } }],
    [{ latex: { compiler: 'xelatex' } }],
    [{ ai: { localOnly: true } }], // remote provider defaults conflict with local-only
    [{ unknown: 1 }],
  ])('settings.set rejects %j and stores nothing', async (patch) => {
    const r = await router.dispatch('settings.set', event, patch);
    expect(r.ok).toBe(false);
    expect(store.get()).toEqual(defaultSettings());
  });
});
