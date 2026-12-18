// @vitest-environment jsdom
/**
 * M3-4 Settings screen through the real shell with a fake bridge: sources draft + save + guard,
 * write-only keys (value never in the DOM, input cleared), re-auth refusal, test connection, Gmail
 * connect / disconnect incl. the "Google didn't confirm" result (B3-01), cloud-AI terms dialog,
 * tracker folder, AI usage, export and wipe. Plus the label records against the contract values.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../../../src/renderer/src/App';
import {
  CLAUDE_MODEL_LABELS,
  DEFAULT_MODEL_BY_TASK,
  DISCOVERY_SOURCES,
  enablesCloudAi,
  groupUsage,
  MAX_SEARCHES,
  parseList,
  REAUTH_DENIED,
  reauthHint,
  REMOTE_PROVIDERS,
  SECRET_LABELS,
  totalUsage,
  usageRange,
  withLocalOnly,
} from '../../../src/renderer/src/screens/settings/model';
import { searchSummary } from '../../../src/renderer/src/screens/settings/SourcesPanel';
import {
  CLAUDE_MODEL_IDS,
  defaultSettings,
  DISCOVERY_SOURCE_IDS,
  MAX_SAVED_SEARCHES,
  REMOTE_LLM_PROVIDER_IDS,
  SECRET_NAMES,
  type AiUsageRow,
  type SecretName,
  type Settings,
  type SettingsView,
} from '../../../src/shared/contracts';
import { DEFAULT_CLAUDE_MODEL_BY_TASK } from '../../../src/main/llm/pricing';
import { REAUTH_DENIED_MESSAGE } from '../../../src/main/reauth/gate';
import { patchEnablesCloudAi } from '../../../src/main/settings/sensitive';
import { baseHandlers, expectNoAxeViolations, installBridge, ipcError, type Handlers } from './helpers';

const CANARY = 'sk-ant-CANARY-0123456789abcdef';

function view(over: { settings?: Settings; secrets?: Partial<Record<SecretName, boolean>> } = {}): SettingsView {
  const configured = Object.fromEntries(SECRET_NAMES.map((n) => [n, over.secrets?.[n] ?? false])) as Record<SecretName, boolean>;
  return { settings: over.settings ?? defaultSettings(), status: { secretsConfigured: configured, gmail: { connected: false, email: null }, secretsLastUsed: Object.fromEntries(SECRET_NAMES.map((n) => [n, null])) as Record<SecretName, string | null>, tracker: { lastSyncedAt: null } } };
}

function renderSettings(handlers: Handlers, v: SettingsView = view()) {
  let current = v;
  const bridge = installBridge({
    ...baseHandlers(),
    'settings.get': () => current,
    'settings.set': (patch) => {
      const settings = { ...current.settings, ...patch } as Settings;
      current = { ...current, settings };
      return settings;
    },
    'gmail.status': () => ({ connected: false, scopes: [], reconnectNeeded: false }),
    ...handlers,
  });
  render(<App initial={{ id: 'settings' }} />);
  return bridge;
}

async function openSection(name: string) {
  await screen.findByRole('tablist', { name: 'Settings sections' });
  fireEvent.click(screen.getByRole('tab', { name: new RegExp(`^${name}(\\s*\\(not saved\\))?$`) }));
}

/** The secret must not be anywhere in the DOM: markup, attributes, or input values. */
function expectNoCanary() {
  expect(document.documentElement.outerHTML).not.toContain('CANARY');
  for (const el of document.querySelectorAll('input, textarea')) expect((el as HTMLInputElement).value).not.toContain('CANARY');
}

describe('settings model', () => {
  it('label records and constants match the contract and main', () => {
    expect(Object.keys(DISCOVERY_SOURCES)).toEqual([...DISCOVERY_SOURCE_IDS]);
    expect(Object.keys(SECRET_LABELS).sort()).toEqual([...SECRET_NAMES].sort());
    expect(Object.keys(CLAUDE_MODEL_LABELS)).toEqual([...CLAUDE_MODEL_IDS]);
    expect(DEFAULT_MODEL_BY_TASK).toEqual(DEFAULT_CLAUDE_MODEL_BY_TASK);
    expect(MAX_SEARCHES).toBe(MAX_SAVED_SEARCHES);
    expect([...REMOTE_PROVIDERS]).toEqual([...REMOTE_LLM_PROVIDER_IDS]);
    expect(REAUTH_DENIED).toBe(REAUTH_DENIED_MESSAGE);
  });

  it('enablesCloudAi mirrors main for every provider/local-only combination', () => {
    const base = defaultSettings().ai;
    const local = withLocalOnly(base, true);
    const cases = [
      [base, base],
      [local, base],
      [base, local],
      [local, { ...local, localOnly: false }],
      [{ ...base, providerByTask: { ...base.providerByTask, tailor: 'ollama' as const } }, base],
      [base, { ...base, providerByTask: { ...base.providerByTask, tailor: 'mock' as const } }],
    ];
    for (const [cur, next] of cases) expect(enablesCloudAi(cur!, next!)).toBe(patchEnablesCloudAi(cur!, { ai: next! }));
    expect(Object.values(local.providerByTask)).toEqual(['ollama', 'ollama', 'ollama', 'ollama']);
  });

  it('parseList, usage grouping, ranges, re-auth wording', () => {
    expect(parseList(' a, b ,, A, c ')).toEqual(['a', 'b', 'c']);
    const row = (day: string, provider: AiUsageRow['provider'], task: AiUsageRow['task'], cost: number): AiUsageRow => ({
      day, provider, model: 'm', task, requests: 2, inputTokens: 100, outputTokens: 10, cacheReadTokens: 5, cacheWriteTokens: 1, estimatedCostUsd: cost,
    });
    const rows = [row('2026-11-16', 'claude', 'score', 0.5), row('2026-11-17', 'claude', 'tailor', 1), row('2026-11-17', 'ollama', 'tailor', 0)];
    expect(groupUsage(rows, (r) => r.provider).map((g) => [g.key, g.totals.requests, g.totals.cost])).toEqual([['claude', 4, 1.5], ['ollama', 2, 0]]);
    expect(totalUsage(rows)).toEqual({ requests: 6, inputTokens: 300, outputTokens: 30, cacheTokens: 18, cost: 1.5 });
    expect(usageRange(7, new Date(2026, 10, 17, 9))).toEqual({ from: '2026-11-11', to: '2026-11-17' });
    expect(reauthHint('Macintosh')).toMatch(/Touch ID or your password/);
    expect(searchSummary({ label: 'Dev', keywords: ['junior', 'developer'], roleFamily: 'tech', provinces: [], remoteCanadaOk: true })).toBe('Keywords: junior developer. Tech jobs anywhere in Canada.');
  });
});

describe('settings screen', () => {
  it('shows seven sections as tabs (M5-4 adds Watchlist); each passes axe', async () => {
    renderSettings({
      'ai.usage': () => ({ rows: [], totalEstimatedCostUsd: 0 }),
    });
    const tabs = within(await screen.findByRole('tablist', { name: 'Settings sections' })).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Sources & filters', 'Watchlist', 'AI', 'Keys & connections', 'Tracker', 'AI usage', 'Your data']);
    for (const t of tabs) {
      fireEvent.click(t);
      await screen.findByTestId(/^settings-(sources|watchlist|ai|keys|tracker|usage|data)$/);
      await waitFor(() => expect(screen.queryByRole('status', { name: /Loading/ })).toBeNull());
      await expectNoAxeViolations();
    }
  });

  it('sources: edits are a draft; saving sends the discovery section; leaving with a draft asks', async () => {
    const b = renderSettings({});
    await screen.findByText('Job sources');
    fireEvent.click(screen.getByLabelText('Jooble'));
    expect(screen.getByText('You have changes that are not saved.')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /^Sources & filters\s*\(not saved\)$/ })).toBeTruthy();
    // Jooble is enabled without its key: the screen says so.
    expect(screen.getByText(/Jooble is skipped until its key is saved/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Daily limit'), { target: { value: '500' } });
    expect(screen.getByText('Enter a whole number from 1 to 100.')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save changes' }).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Daily limit'), { target: { value: '15' } });
    // Add a saved search.
    fireEvent.click(screen.getByRole('button', { name: 'Add a search' }));
    const editor = screen.getByTestId('search-editor');
    fireEvent.click(within(editor).getByRole('button', { name: 'Add search' }));
    expect(within(editor).getByText('Give the search a name.')).toBeTruthy();
    fireEvent.change(within(editor).getByLabelText('Name'), { target: { value: 'Junior dev' } });
    fireEvent.change(within(editor).getByLabelText(/^Keywords/), { target: { value: 'junior, developer' } });
    fireEvent.click(within(editor).getByLabelText('Ontario'));
    fireEvent.click(within(editor).getByRole('button', { name: 'Add search' }));
    expect(screen.getByText('Junior dev')).toBeTruthy();

    // Navigating away with a draft asks first.
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: 'Review' }));
    expect(await screen.findByText('Your settings changes are not saved yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stay on this screen', hidden: true }));

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(b.callsOf('settings.set')).toHaveLength(1));
    const patch = b.callsOf('settings.set')[0] as { discovery: Settings['discovery'] };
    expect(Object.keys(patch)).toEqual(['discovery']);
    expect(patch.discovery.sources.jooble).toEqual({ enabled: true });
    expect(patch.discovery.dailySoftCap).toBe(15);
    expect(patch.discovery.searches).toEqual([{ label: 'Junior dev', keywords: ['junior', 'developer'], roleFamily: 'tech', provinces: ['ON'], remoteCanadaOk: true }]);
    expect(await screen.findByText('All changes are saved.')).toBeTruthy();
  });

  it('keys: a saved value never reaches the DOM; the input is emptied; Replace explains re-auth', async () => {
    let configured = false;
    const b = renderSettings({
      'secrets.set': ({ name }) => {
        configured = true;
        return { name, configured };
      },
    });
    await openSection('Keys & connections');
    const card = await screen.findByTestId('key-card-anthropic');
    fireEvent.click(within(card).getByRole('button', { name: 'Add Anthropic API key' }));
    const input = within(card).getByLabelText<HTMLInputElement>('Anthropic API key');
    expect(input.type).toBe('password');
    expect(document.activeElement).toBe(input);
    input.value = CANARY;
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(b.callsOf('secrets.set')).toEqual([{ name: 'anthropic_api_key', value: CANARY }]));
    expect(await within(card).findByText('Saved')).toBeTruthy();
    expectNoCanary();
    expect(document.activeElement?.textContent).toBe('Replace');
    fireEvent.click(within(card).getByRole('button', { name: 'Replace Anthropic API key' }));
    expect(within(card).getByText(/Replaces the saved key\. macOS will ask for Touch ID or your password\.|Replaces the saved key\./)).toBeTruthy();
    expect(within(card).getByLabelText<HTMLInputElement>('New Anthropic API key').value).toBe('');
  });

  it('keys: a cancelled OS prompt shows main\'s refusal and clears the typed key', async () => {
    renderSettings(
      { 'secrets.set': () => Promise.reject(ipcError('FAILED', REAUTH_DENIED_MESSAGE)) },
      view({ secrets: { jooble_api_key: true } }),
    );
    await openSection('Keys & connections');
    const card = await screen.findByTestId('key-card-jooble');
    fireEvent.click(within(card).getByRole('button', { name: 'Replace Jooble API key' }));
    const input = within(card).getByLabelText<HTMLInputElement>('New Jooble API key');
    input.value = CANARY;
    fireEvent.click(within(card).getByRole('button', { name: 'Replace key' }));
    expect(await within(card).findByText(REAUTH_DENIED_MESSAGE)).toBeTruthy();
    expect(input.value).toBe('');
    expectNoCanary();
  });

  it('keys: remove asks first; test connection shows the result', async () => {
    const b = renderSettings(
      {
        'secrets.clear': ({ name }) => ({ name, configured: false }),
        'secrets.test': () => ({ ok: true, message: 'Connected to Adzuna. The key works.', checkedAt: '2026-11-17T10:00:00.000Z' }),
      },
      view({ secrets: { adzuna_app_id: true, adzuna_app_key: true } }),
    );
    await openSection('Keys & connections');
    const card = await screen.findByTestId('key-card-adzuna');
    fireEvent.click(within(card).getByRole('button', { name: 'Test connection' }));
    expect(await within(card).findByText(/Connected to Adzuna\. The key works\./)).toBeTruthy();
    expect(b.callsOf('secrets.test')).toEqual([{ name: 'adzuna_app_id' }]);
    fireEvent.click(within(card).getByRole('button', { name: 'Remove Adzuna App key' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove key', hidden: true }));
    await waitFor(() => expect(b.callsOf('secrets.clear')).toEqual([{ name: 'adzuna_app_key' }]));
    await waitFor(() => expect(within(card).getByRole<HTMLButtonElement>('button', { name: 'Test connection' }).disabled).toBe(true));
  });

  it('gmail: connect, then a disconnect Google did not confirm shows the warning and the account link (B3-01)', async () => {
    let connected = false;
    const b = renderSettings(
      {
        'gmail.status': () => (connected ? { connected: true, email: 'jordan@example.com', connectedAt: '2026-11-17T10:00:00.000Z', scopes: [], reconnectNeeded: false } : { connected: false, scopes: [], reconnectNeeded: false }),
        'gmail.connect': () => {
          connected = true;
          return { connected: true, email: 'jordan@example.com' };
        },
        'gmail.disconnect': () => {
          connected = false;
          return { connected: false, revoked: false };
        },
        'app.openExternal': () => ({ opened: true }),
      },
      view({ secrets: { gmail_client_id: true, gmail_client_secret: true } }),
    );
    await openSection('Keys & connections');
    const card = await screen.findByTestId('gmail-card');
    fireEvent.click(await within(card).findByRole('button', { name: 'Connect Gmail' }));
    expect(await within(card).findByText(/jordan@example\.com/)).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Disconnect Gmail' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect', hidden: true }));
    const warn = await screen.findByTestId('gmail-not-revoked');
    expect(warn.textContent).toMatch(/Google didn't confirm revoking Rozgar's access/);
    fireEvent.click(within(warn).getByRole('button', { name: 'Open Google account access' }));
    await waitFor(() => expect(b.callsOf('app.openExternal')).toEqual([{ url: 'https://myaccount.google.com/connections' }]));
    expect(await within(card).findByRole('button', { name: 'Connect Gmail' })).toBeTruthy();
  });

  it('gmail: reconnect needed is shown with Connect again', async () => {
    renderSettings(
      { 'gmail.status': () => ({ connected: true, email: 'jordan@example.com', scopes: [], reconnectNeeded: true }) },
      view({ secrets: { gmail_client_id: true, gmail_client_secret: true } }),
    );
    await openSection('Keys & connections');
    expect(await screen.findByText('Needs reconnecting')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Connect again' })).toBeTruthy();
  });

  it('AI: turning cloud AI on shows the data terms first; cancel sends nothing; confirm saves', async () => {
    const local = { ...defaultSettings(), ai: withLocalOnly(defaultSettings().ai, true) };
    const b = renderSettings({}, view({ settings: local }));
    await openSection('AI');
    expect(await screen.findByText('Nothing leaves this computer')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Local only: keep everything on this computer'));
    fireEvent.change(screen.getByLabelText('Provider for resume tailoring'), { target: { value: 'claude' } });
    expect(screen.getByText('Some tasks use cloud AI')).toBeTruthy();
    expect(screen.getByLabelText('Claude model for resume tailoring')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Turn on cloud AI?', hidden: true });
    expect(within(dialog).getByText(/not used to train its models/)).toBeTruthy();
    expect(within(dialog).getByText(/If you cancel, nothing changes/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel', hidden: true }));
    expect(b.callsOf('settings.set')).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on cloud AI', hidden: true }));
    await waitFor(() => expect(b.callsOf('settings.set')).toHaveLength(1));
    expect((b.callsOf('settings.set')[0] as { ai: Settings['ai'] }).ai).toMatchObject({ localOnly: false, providerByTask: { tailor: 'claude', score: 'ollama' } });
  });

  it('AI: a refused re-auth keeps the draft and shows the reason', async () => {
    const local = { ...defaultSettings(), ai: withLocalOnly(defaultSettings().ai, true) };
    renderSettings({ 'settings.set': () => Promise.reject(ipcError('FAILED', REAUTH_DENIED_MESSAGE)) }, view({ settings: local }));
    await openSection('AI');
    fireEvent.click(await screen.findByLabelText('Local only: keep everything on this computer'));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on cloud AI', hidden: true }));
    expect(await screen.findByText(REAUTH_DENIED_MESSAGE)).toBeTruthy();
    expect(screen.getByText('You have changes that are not saved.')).toBeTruthy();
  });

  it('tracker: choose folder goes through main; tracker notices are listed', async () => {
    const b = renderSettings({
      'settings.chooseTrackerFolder': () => ({ folder: '/Users/j/Tracker' }),
      'app.notices': () => [{ id: 't1', kind: 'tracker_cloud_folder', message: 'The tracker folder is in iCloud Drive.', at: '2026-11-17T10:00:00.000Z' }],
    });
    await openSection('Tracker');
    expect(await screen.findByText('Not chosen yet')).toBeTruthy();
    expect(within(await screen.findByTestId('tracker-notices')).getByText('The tracker folder is in iCloud Drive.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder…' }));
    expect((await screen.findByTestId('tracker-folder')).textContent).toBe('/Users/j/Tracker');
    expect(b.callsOf('settings.chooseTrackerFolder')).toEqual([undefined]);
  });

  it('AI usage: totals and splits for the chosen period', async () => {
    const b = renderSettings({
      'ai.usage': () => ({
        rows: [
          { day: '2026-11-17', provider: 'claude', model: 'claude-sonnet-5-5', task: 'tailor', requests: 3, inputTokens: 12000, outputTokens: 2000, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCostUsd: 0.07 },
          { day: '2026-11-16', provider: 'ollama', model: 'llama', task: 'score', requests: 9, inputTokens: 9000, outputTokens: 900, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCostUsd: 0 },
        ],
        totalEstimatedCostUsd: 0.07,
      }),
    });
    await openSection('AI usage');
    expect((await screen.findByTestId('usage-cost')).textContent).toBe('$0.07');
    expect(within(screen.getByTestId('usage-provider')).getByText('Stayed on this computer')).toBeTruthy();
    expect(within(screen.getByTestId('usage-task')).getByText('Resume tailoring')).toBeTruthy();
    expect(within(screen.getByTestId('usage-day')).getAllByRole('row')).toHaveLength(3);
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: '7' } });
    await waitFor(() => expect(b.callsOf('ai.usage')).toHaveLength(2));
    const last = b.callsOf('ai.usage').at(-1) as { from: string; to: string };
    expect((Date.parse(last.to) - Date.parse(last.from)) / 86_400_000).toBe(6);
  });

  it('data: export shows the path; wipe needs WIPE and shows the Gmail result', async () => {
    const b = renderSettings({
      'data.export': () => ({ path: '/Users/j/Downloads/Rozgar export.zip' }),
      'data.wipe': () => ({ ok: true, gmailRevoked: false }),
    });
    await openSection('Your data');
    fireEvent.click(await screen.findByRole('button', { name: 'Export…' }));
    expect((await screen.findByTestId('export-path')).textContent).toMatch(/Rozgar export\.zip/);
    const wipeBtn = screen.getByRole<HTMLButtonElement>('button', { name: 'Delete everything…' });
    expect(wipeBtn.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Type WIPE to confirm'), { target: { value: 'wipe' } });
    expect(wipeBtn.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Type WIPE to confirm'), { target: { value: 'WIPE' } });
    expect(wipeBtn.disabled).toBe(false);
    act(() => {
      fireEvent.click(wipeBtn);
    });
    expect(b.callsOf('data.wipe')).toEqual([{ confirm: 'WIPE' }]);
    expect((await screen.findByTestId('wipe-gmail-not-revoked')).textContent).toMatch(/Google didn't confirm/);
    await expectNoAxeViolations();
  });

  it('data: a cancelled wipe says nothing was deleted', async () => {
    renderSettings({ 'data.wipe': () => Promise.reject(ipcError('FAILED', 'Wipe cancelled. Nothing was deleted.')) });
    await openSection('Your data');
    fireEvent.change(await screen.findByLabelText('Type WIPE to confirm'), { target: { value: 'WIPE' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete everything…' }));
    expect(await screen.findByText('Nothing was deleted')).toBeTruthy();
  });
});
