// @vitest-environment jsdom
/**
 * M3-5 first-run setup through the real shell with a fake bridge: progress model and storage,
 * resume import, profile basics (validation, the patch sent), AI choice with the Ollama status,
 * cloud AI behind the terms dialog, tracker folder, Adzuna / Gmail, first discovery run, finish.
 * Plus the Ollama status line in Settings, AI.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../../src/renderer/src/App';
import {
  advance,
  aiReady,
  complete,
  FRESH,
  loadProgress,
  openSteps,
  parseProgress,
  saveProgress,
  setupPending,
  stepState,
  STEPS,
  STORAGE_KEY,
  type SetupFacts,
} from '../../../src/renderer/src/screens/onboarding/model';
import { defaultSettings, SECRET_NAMES, type ContentItem, type DiscoveryRunSummary, type Profile, type SecretName, type Settings, type SettingsView } from '../../../src/shared/contracts';
import { ProfileSchema } from '../../../src/shared/contracts/application';
import { baseHandlers, expectNoAxeViolations, installBridge, IDLE_STATUS, type Handlers } from './helpers';

const FACTS: SetupFacts = { resumeItems: 0, profileBasics: false, aiReady: false, trackerFolder: null, adzunaReady: false, gmailConnected: false, discoveryRuns: 0 };

class MemStore {
  map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
}

describe('onboarding model', () => {
  it('parses stored progress defensively and keeps only known step ids', () => {
    expect(parseProgress(null)).toEqual(FRESH);
    expect(parseProgress('{not json')).toEqual(FRESH);
    expect(parseProgress('"x"')).toEqual(FRESH);
    expect(parseProgress(JSON.stringify({ current: 'ai', skipped: ['resume', 'nope', 'resume'], completed: [1], finished: 'yes' }))).toEqual({
      current: 'ai',
      skipped: ['resume'],
      completed: [],
      finished: false,
    });
    expect(parseProgress(JSON.stringify({ current: 'evil', finished: true })).current).toBe('resume');
  });

  it('is pending until finished; save/load round-trips; a throwing storage never breaks the app', () => {
    const store = new MemStore();
    expect(setupPending(store)).toBe(true);
    saveProgress({ ...FRESH, current: 'tracker', skipped: ['ai'] }, store);
    expect(loadProgress(store)).toMatchObject({ current: 'tracker', skipped: ['ai'] });
    expect(setupPending(store)).toBe(true);
    saveProgress({ ...FRESH, finished: true }, store);
    expect(setupPending(store)).toBe(false);
    const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); } };
    expect(loadProgress(broken)).toEqual(FRESH);
    expect(() => saveProgress(FRESH, broken)).not.toThrow();
    // Nothing personal is stored: only step ids and a flag.
    expect(Object.keys(JSON.parse(store.getItem(STORAGE_KEY)!) as object).sort()).toEqual(['completed', 'current', 'finished', 'skipped']);
  });

  it('derives step states from app data, the skip list and steps finished here', () => {
    const p = { ...FRESH };
    expect(STEPS.map((s) => stepState(s.id, FACTS, p))).toEqual(['todo', 'todo', 'todo', 'todo', 'todo', 'todo']);
    const facts = { ...FACTS, resumeItems: 12, profileBasics: true, trackerFolder: '/t', gmailConnected: true, discoveryRuns: 1 };
    expect(STEPS.map((s) => stepState(s.id, facts, p))).toEqual(['done', 'done', 'todo', 'done', 'done', 'done']);
    const skipped = advance(p, 'ai', 'todo');
    expect(skipped).toMatchObject({ current: 'tracker', skipped: ['ai'] });
    expect(stepState('ai', facts, skipped)).toBe('skipped');
    expect(stepState('ai', facts, complete(skipped, 'ai'))).toBe('done');
    expect(advance(skipped, 'ai', 'done').skipped).toEqual([]);
    expect(advance({ ...p, current: 'discovery' }, 'discovery', 'todo').current).toBe('discovery');
    expect(openSteps(facts, p).map((s) => s.id)).toEqual(['ai']);
  });

  it('AI is ready only when every task has a configured provider', () => {
    const ai = defaultSettings().ai;
    expect(aiReady(ai, false)).toBe(false);
    expect(aiReady(ai, true)).toBe(true);
    const local = { ...ai, localOnly: true, providerByTask: { score: 'ollama', tailor: 'ollama', cover_letter: 'ollama', answer: 'ollama' } };
    expect(aiReady(local, false)).toBe(false);
    expect(aiReady({ ...local, ollama: { ...ai.ollama, model: 'llama3.1:8b' } }, false)).toBe(true);
    expect(aiReady({ ...ai, providerByTask: { ...ai.providerByTask, score: 'mock' } }, true)).toBe(false);
  });
});

// -------------------------------------------------------------------------------------------------

function view(settings: Settings, secrets: Partial<Record<SecretName, boolean>> = {}, gmail = false): SettingsView {
  const configured = Object.fromEntries(SECRET_NAMES.map((n) => [n, secrets[n] ?? false])) as Record<SecretName, boolean>;
  return { settings, status: { secretsConfigured: configured, gmail: { connected: gmail, email: gmail ? 'me@example.com' : null }, secretsLastUsed: Object.fromEntries(SECRET_NAMES.map((n) => [n, null])) as Record<SecretName, string | null>, tracker: { lastSyncedAt: null } } };
}

const texItem = (id: number): ContentItem =>
  ({ id, section: 'experience', parentId: null, text: `Role ${id}`, fields: {}, locked: false, source: { kind: 'tex', ref: `master.tex:${id}` }, position: id }) as unknown as ContentItem;

function setup(over: Handlers = {}, init: (s: Settings) => Settings = (s) => s) {
  let settings = init(defaultSettings());
  let profile: Profile = ProfileSchema.parse({});
  let items: ContentItem[] = [];
  let history: DiscoveryRunSummary[] = [];
  const secrets: Partial<Record<SecretName, boolean>> = {};
  let gmail = false;
  let status = IDLE_STATUS;
  const bridge = installBridge({
    ...baseHandlers(),
    'settings.get': () => view(settings, secrets, gmail),
    'settings.set': (patch) => {
      settings = { ...settings, ...patch } as Settings;
      return settings;
    },
    'profile.get': () => profile,
    'profile.set': (patch) => {
      profile = { ...profile, ...patch } as Profile;
      return profile;
    },
    'content.list': () => items,
    'content.importTex': () => {
      items = [texItem(1), texItem(2), texItem(3)];
      return { added: 3, updated: 0, skipped: 0, warnings: [] };
    },
    'settings.chooseTrackerFolder': () => {
      settings = { ...settings, tracker: { ...settings.tracker, folder: '/Users/me/Rozgar' } };
      return { folder: '/Users/me/Rozgar' };
    },
    'secrets.set': ({ name }) => {
      secrets[name] = true;
      return { name, configured: true };
    },
    'gmail.connect': () => {
      gmail = true;
      return { connected: true, email: 'me@example.com' };
    },
    'ai.ollamaStatus': () => ({ reachable: true, models: ['llama3.1:8b', 'qwen2.5:14b'] }),
    'discovery.history': () => history,
    'discovery.status': () => status,
    'discovery.runNow': () => {
      status = { ...IDLE_STATUS, state: 'idle', runId: 'r1', startedAt: '2026-11-17T10:00:00.000Z', finishedAt: '2026-11-17T10:01:00.000Z' };
      history = [
        { runId: 'r1', trigger: 'manual', state: 'succeeded', startedAt: '2026-11-17T10:00:00.000Z', finishedAt: '2026-11-17T10:01:00.000Z', jobsFound: 40, jobsNew: 9, perSource: [], errors: [] },
      ];
      return { started: true, runId: 'r1' };
    },
    ...over,
  });
  render(<App initial={{ id: 'onboarding' }} />);
  return { bridge, get settings() { return settings; }, get profile() { return profile; } };
}

const pane = () => screen.getByTestId('setup-pane');
const stepEl = (id: string) => screen.getByTestId(`setup-step-${id}`);

describe('first-run setup screen', () => {
  beforeEach(() => localStorage.clear());

  it('walks every step, saves progress as it goes and finishes on the review queue', async () => {
    const env = setup();
    expect(await screen.findByRole('heading', { level: 2, name: 'Set up Rozgar' })).toBeTruthy();
    await screen.findByTestId('step-resume');
    await expectNoAxeViolations();
    expect(within(screen.getByRole('navigation', { name: 'Setup steps' })).getAllByRole('listitem')).toHaveLength(6);
    expect((screen.getByRole('button', { name: /Import your master resume/ })).getAttribute('aria-current')).toBe('step');

    // 1. Resume (the dialog is main's).
    fireEvent.click(within(pane()).getByRole('button', { name: 'Import master resume…' }));
    expect((await screen.findByTestId('setup-import-result')).textContent).toContain('Master resume: 3 added');
    await waitFor(() => expect((stepEl('resume')).getAttribute('data-state')).toBe('done'));
    expect((screen.getByTestId('resume-done')).textContent).toContain('3 entries');
    fireEvent.click(screen.getByTestId('setup-next'));

    // 2. Profile: required fields first.
    await screen.findByTestId('step-profile');
    await expectNoAxeViolations();
    fireEvent.click(within(pane()).getByRole('button', { name: 'Save details' }));
    expect(await screen.findByText('Enter your first name.')).toBeTruthy();
    expect(env.bridge.callsOf('profile.set')).toEqual([]);
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Jordan' } });
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Testperson' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'jordan@example.com' } });
    fireEvent.change(screen.getByLabelText('Province or territory'), { target: { value: 'ON' } });
    fireEvent.change(screen.getByLabelText('Do you need visa sponsorship?'), { target: { value: 'no' } });
    fireEvent.click(within(pane()).getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect((stepEl('profile')).getAttribute('data-state')).toBe('done'));
    expect(env.bridge.callsOf('profile.set')).toHaveLength(1);
    expect(env.bridge.callsOf('profile.set')[0]).toMatchObject({ contact: { firstName: 'Jordan', province: 'ON' }, requiresSponsorship: false });
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({ current: 'profile', finished: false });
    fireEvent.click(screen.getByTestId('setup-next'));

    // 3. AI: local with the first installed model.
    await screen.findByTestId('step-ai');
    await waitFor(() => expect(screen.getByTestId('ollama-status').textContent).toContain('Ollama is running'));
    expect((screen.getByTestId('ollama-status')).textContent).toContain('2 models installed: llama3.1:8b, qwen2.5:14b');
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>('Model').value).toBe('llama3.1:8b'));
    await expectNoAxeViolations();
    fireEvent.click(screen.getByRole('button', { name: 'Use Ollama' }));
    await waitFor(() => expect((stepEl('ai')).getAttribute('data-state')).toBe('done'));
    expect(env.settings.ai).toMatchObject({ localOnly: true, providerByTask: { score: 'ollama', tailor: 'ollama', cover_letter: 'ollama', answer: 'ollama' }, ollama: { model: 'llama3.1:8b' } });
    fireEvent.click(screen.getByTestId('setup-next'));

    // 4. Tracker (main's folder dialog).
    await screen.findByTestId('step-tracker');
    fireEvent.click(within(pane()).getByRole('button', { name: 'Choose folder…' }));
    expect((await screen.findByTestId('tracker-done')).textContent).toContain('/Users/me/Rozgar');
    fireEvent.click(screen.getByTestId('setup-next'));

    // 5. Extras: skipped.
    await screen.findByTestId('step-extras');
    fireEvent.click(screen.getByTestId('setup-next'));
    expect((stepEl('extras')).getAttribute('data-state')).toBe('skipped');

    // 6. Discovery.
    await screen.findByTestId('step-discovery');
    fireEvent.click(within(pane()).getByRole('button', { name: 'Find jobs now' }));
    expect((await screen.findByTestId('discovery-done')).textContent).toContain('40 postings, 9 new ones');
    await waitFor(() => expect((stepEl('discovery')).getAttribute('data-state')).toBe('done'));
    expect(screen.queryByTestId('setup-open-steps')).toBeNull();
    fireEvent.click(screen.getByTestId('setup-finish'));
    expect(await screen.findByRole('heading', { level: 2, name: 'Review queue' })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({ finished: true });
  });

  it('resumes at the stored step; "Leave setup for now" keeps it pending', async () => {
    saveProgress({ ...FRESH, current: 'tracker', skipped: ['resume', 'profile', 'ai'] });
    setup();
    await screen.findByTestId('step-tracker');
    expect((stepEl('resume')).getAttribute('data-state')).toBe('skipped');
    fireEvent.click(screen.getByRole('button', { name: 'Leave setup for now' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Review queue' })).toBeTruthy();
    expect(setupPending()).toBe(true);
  });

  it('cloud AI: needs the key, then the terms dialog; a cancelled OS prompt changes nothing', async () => {
    saveProgress({ ...FRESH, current: 'ai' });
    let refuse = true;
    const env = setup({
      'settings.set': () => {
        if (refuse) throw new Error('RozgarIpcError:FAILED:Rozgar could not confirm it is you. Nothing was changed.');
        return defaultSettings();
      },
    });
    await screen.findByTestId('step-ai');
    fireEvent.click(screen.getByRole('radio', { name: /Claude \(cloud\)/ }));
    const use = screen.getByRole('button', { name: 'Use Claude' });
    expect((use as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Add Anthropic API key' }));
    const input = screen.getByLabelText<HTMLInputElement>('Anthropic API key');
    input.value = 'sk-ant-test-0000';
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Use Claude' }).disabled).toBe(false));
    expect(document.body.innerHTML).not.toContain('sk-ant-test-0000');
    fireEvent.click(screen.getByRole('button', { name: 'Use Claude' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Turn on cloud AI?', hidden: true });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on cloud AI', hidden: true }));
    expect(await screen.findByText(/could not confirm it is you/)).toBeTruthy();
    expect((stepEl('ai')).getAttribute('data-state')).toBe('todo');
    refuse = false;
    fireEvent.click(screen.getByRole('button', { name: 'Use Claude' }));
    fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Turn on cloud AI?', hidden: true })).getByRole('button', { name: 'Turn on cloud AI', hidden: true }));
    await waitFor(() => expect((stepEl('ai')).getAttribute('data-state')).toBe('done'));
    expect(env.bridge.callsOf('settings.set').at(-1)).toMatchObject({ ai: { localOnly: false, providerByTask: { score: 'claude', answer: 'claude' } } });
  });

  it('Ollama not running: says so and lets the user type a model; extras turn on Adzuna and connect Gmail', async () => {
    saveProgress({ ...FRESH, current: 'ai' });
    const env = setup({ 'ai.ollamaStatus': () => ({ reachable: false, models: [] }) }, (st) => ({
      ...st,
      discovery: { ...st.discovery, sources: { ...st.discovery.sources, adzuna: { ...st.discovery.sources.adzuna, enabled: false } } },
    }));
    await waitFor(() => expect(screen.getByTestId('ollama-status').textContent).toContain('Ollama is not running'));
    expect((screen.getByTestId('ollama-status')).textContent).toContain('http://127.0.0.1:11434');
    fireEvent.click(screen.getByRole('button', { name: 'Use Ollama' }));
    expect(await screen.findByText(/Enter the name of an installed Ollama model/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Adzuna and Gmail/ }));
    await screen.findByTestId('step-extras');
    for (const name of ['Adzuna App ID', 'Adzuna App key', 'Google OAuth client ID', 'Google OAuth client secret']) {
      fireEvent.click(screen.getByRole('button', { name: `Add ${name}` }));
      const input = screen.getByLabelText<HTMLInputElement>(name);
      input.value = 'value-123';
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => expect(screen.getByRole('button', { name: `Replace ${name}` })).toBeTruthy());
    }
    fireEvent.click(screen.getByRole('button', { name: 'Turn on Adzuna' }));
    expect((await screen.findByTestId('adzuna-on')).textContent).toContain('Adzuna is on.');
    expect(env.settings.discovery.sources.adzuna.enabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Connect Gmail' }));
    expect((await screen.findByTestId('gmail-connected')).textContent).toContain('me@example.com');
    await waitFor(() => expect((stepEl('extras')).getAttribute('data-state')).toBe('done'));
    await expectNoAxeViolations();
  });

  it('Settings, AI shows the Ollama status and checks again on request', async () => {
    let n = 0;
    installBridge({
      ...baseHandlers(),
      'settings.get': () => view(defaultSettings()),
      'ai.usage': () => ({ rows: [], from: '2026-11-01', to: '2026-11-17' }) as never,
      'ai.ollamaStatus': () => (++n === 1 ? { reachable: false, models: [] } : { reachable: true, models: [] }),
    });
    render(<App initial={{ id: 'settings' }} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'AI' }));
    await waitFor(() => expect(screen.getByTestId('ollama-status').textContent).toContain('Ollama is not running'));
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    });
    expect(await screen.findByText(/No models installed yet/)).toBeTruthy();
  });
});
