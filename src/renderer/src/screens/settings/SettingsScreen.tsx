/**
 * Settings (M3-4): sources & filters, watchlist (M5-4), AI, keys & connections, tracker, AI usage,
 * your data.
 *
 * - One `settings.get` feeds every section. Sources, watchlist and AI are edited as drafts held here, so
 *   switching sections keeps unsaved edits; leaving the screen with a draft asks first.
 * - Secrets are write-only: the screen only ever sees "saved / not set" (`status.secretsConfigured`).
 * - Sensitive changes (replace / remove a key, Gmail connect / disconnect, cloud AI on, wipe) are
 *   re-authenticated by main with the OS prompt; the screen says so before the call and shows main's
 *   refusal when the prompt is cancelled.
 */
import { useCallback, useState } from 'react';
import type { SecretName, Settings, SettingsView } from '../../../../shared/contracts';
import { call, ErrorState, Screen, Spinner, Tabs, useIpc, useNavigationGuard, type TabDef } from '../../ui';
import { AiPanel } from './AiPanel';
import { DataPanel } from './DataPanel';
import { KeysPanel } from './KeysPanel';
import { sameValue, SECTION_LABELS, type AiSettings, type DiscoverySettings, type SectionKey, type WatchlistSettings } from './model';
import { SourcesPanel } from './SourcesPanel';
import { TrackerPanel } from './TrackerPanel';
import { UsagePanel } from './UsagePanel';
import { WatchlistPanel } from './WatchlistPanel';
import './settings.css';

const SECTIONS = Object.keys(SECTION_LABELS) as SectionKey[];

export function SettingsScreen({ section: initialSection = 'sources' }: { section?: SectionKey | undefined } = {}) {
  const view = useIpc(() => call('settings.get'), []);
  const [section, setSection] = useState<SectionKey>(initialSection);
  const [discovery, setDiscovery] = useState<DiscoverySettings | null>(null);
  const [ai, setAi] = useState<AiSettings | null>(null);
  const [watchlist, setWatchlist] = useState<WatchlistSettings | null>(null);
  const saved = view.data?.settings;
  const discoveryDirty = discovery !== null && saved !== undefined && !sameValue(discovery, saved.discovery);
  const aiDirty = ai !== null && saved !== undefined && !sameValue(ai, saved.ai);
  const watchlistDirty = watchlist !== null && saved !== undefined && !sameValue(watchlist, saved.watchlist);
  useNavigationGuard(discoveryDirty || aiDirty || watchlistDirty, 'Your settings changes are not saved yet.');

  const { setData } = view;
  const applySettings = useCallback(
    (settings: Settings) => setData((prev) => (prev ? { ...prev, settings } : prev)),
    [setData],
  );
  const applyStatus = useCallback(
    (update: (status: SettingsView['status']) => SettingsView['status']) => setData((prev) => (prev ? { ...prev, status: update(prev.status) } : prev)),
    [setData],
  );
  const onSecret = useCallback(
    (name: SecretName, configured: boolean) => applyStatus((s) => ({ ...s, secretsConfigured: { ...s.secretsConfigured, [name]: configured } })),
    [applyStatus],
  );

  if (view.status === 'loading' || (!view.data && view.status !== 'error')) {
    return (
      <Screen title="Settings">
        <div className="loading-block">
          <Spinner label="Loading settings" />
        </div>
      </Screen>
    );
  }
  if (!view.data) {
    return (
      <Screen title="Settings">
        <ErrorState error={view.error!} onRetry={view.reload} title="Settings did not load" />
      </Screen>
    );
  }
  const data = view.data;
  const settings = data.settings;

  const tabs: TabDef<SectionKey>[] = SECTIONS.map((key) => {
    const dirty = (key === 'sources' && discoveryDirty) || (key === 'ai' && aiDirty) || (key === 'watchlist' && watchlistDirty);
    return {
      key,
      label: (
        <>
          {SECTION_LABELS[key]}
          {dirty ? <span className="tab-unsaved"> (not saved)</span> : null}
        </>
      ),
    };
  });

  return (
    <Screen
      title="Settings"
      description="Where Rozgar looks for jobs, which AI it uses, your keys and connections, and your data. Keys are kept in your system keychain and are never shown again."
      testId="settings-screen"
    >
      <Tabs label="Settings sections" tabs={tabs} active={section} onChange={setSection}>
        <div className="settings-panel" data-testid={`settings-${section}`}>
          {section === 'sources' ? (
            <SourcesPanel
              saved={settings.discovery}
              draft={discovery ?? settings.discovery}
              dirty={discoveryDirty}
              secretsConfigured={data.status.secretsConfigured}
              onChange={setDiscovery}
              onDiscard={() => setDiscovery(null)}
              onSaved={(s) => {
                applySettings(s);
                setDiscovery(null);
              }}
              onGoToKeys={() => setSection('keys')}
            />
          ) : null}
          {section === 'watchlist' ? (
            <WatchlistPanel
              draft={watchlist ?? settings.watchlist}
              dirty={watchlistDirty}
              onChange={setWatchlist}
              onDiscard={() => setWatchlist(null)}
              onSaved={(s) => {
                applySettings(s);
                setWatchlist(null);
              }}
            />
          ) : null}
          {section === 'ai' ? (
            <AiPanel
              saved={settings.ai}
              draft={ai ?? settings.ai}
              dirty={aiDirty}
              anthropicConfigured={data.status.secretsConfigured.anthropic_api_key === true}
              onChange={setAi}
              onDiscard={() => setAi(null)}
              onSaved={(s) => {
                applySettings(s);
                setAi(null);
              }}
              onGoToKeys={() => setSection('keys')}
            />
          ) : null}
          {section === 'keys' ? (
            <KeysPanel
              configured={data.status.secretsConfigured}
              lastUsed={data.status.secretsLastUsed}
              onSecret={onSecret}
              onGmail={(gmail) => applyStatus((s) => ({ ...s, gmail }))}
            />
          ) : null}
          {section === 'tracker' ? (
            <TrackerPanel folder={settings.tracker.folder} lastSyncedAt={data.status.tracker?.lastSyncedAt ?? null} onFolder={(folder) => applySettings({ ...settings, tracker: { folder } })} />
          ) : null}
          {section === 'usage' ? <UsagePanel /> : null}
          {section === 'data' ? (
            <DataPanel gmailConnected={data.status.gmail.connected} retentionDays={settings.data.artifactRetentionDays} onSettings={applySettings} />
          ) : null}
        </div>
      </Tabs>
    </Screen>
  );
}
