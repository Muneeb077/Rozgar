/**
 * Watchlist (M5-4 §5): the careers-page checks of the company watchlist. The switch, the interval and
 * the extra tech keywords are edited as a draft and saved with `settings.set` ({ watchlist });
 * "Check now" asks main for a check of every due page (`watchlist.checkNow`).
 */
import { useState, type FormEvent } from 'react';
import type { Settings } from '../../../../shared/contracts';
import { Button, call, Checkbox, Icon, Select, TextInput, useAction, useToast } from '../../ui';
import { MAX_WATCH_EXTRA_KEYWORDS, type WatchlistSettings } from './model';
import { Group, SaveBar } from './parts';
import '../watchlist/watchlist.css';

export interface WatchlistPanelProps {
  draft: WatchlistSettings;
  dirty: boolean;
  onChange: (next: WatchlistSettings) => void;
  onDiscard: () => void;
  onSaved: (settings: Settings) => void;
}

/** The interval choices (hours). A saved value outside them is shown as its own option. */
export const INTERVAL_CHOICES: readonly { hours: number; label: string }[] = [
  { hours: 12, label: 'Every 12 hours' },
  { hours: 24, label: 'Daily' },
  { hours: 48, label: 'Every 2 days' },
  { hours: 168, label: 'Weekly' },
];

/** Why a new keyword cannot be added, or null. Mirrors the contract: 2–40 characters, at most 50. */
export function keywordError(raw: string, current: readonly string[]): string | null {
  const v = raw.trim();
  if (v.length < 2) return 'Use at least 2 characters.';
  if (v.length > 40) return 'Use at most 40 characters.';
  if (current.some((k) => k.toLowerCase() === v.toLowerCase())) return 'That keyword is already in the list.';
  if (current.length >= MAX_WATCH_EXTRA_KEYWORDS) return `You can add at most ${MAX_WATCH_EXTRA_KEYWORDS} keywords.`;
  return null;
}

export function WatchlistPanel({ draft, dirty, onChange, onDiscard, onSaved }: WatchlistPanelProps) {
  const toast = useToast();
  const [word, setWord] = useState('');
  const [wordError, setWordError] = useState<string | null>(null);
  const set = (patch: Partial<WatchlistSettings>) => onChange({ ...draft, ...patch });

  const save = useAction(async () => {
    const settings = await call('settings.set', { watchlist: draft });
    onSaved(settings);
    toast({ tone: 'success', message: 'Watchlist settings saved.' });
  });
  const check = useAction(
    async () => {
      const { started } = await call('watchlist.checkNow', {});
      toast(started ? 'Rozgar is checking the careers pages now. New alerts show on the Watchlist.' : 'A check is already running.');
    },
    { onError: (e) => toast({ tone: 'error', message: `The check did not start. ${e.message}` }) },
  );

  const intervalOptions = INTERVAL_CHOICES.some((c) => c.hours === draft.pageCheckIntervalHours)
    ? INTERVAL_CHOICES
    : [...INTERVAL_CHOICES, { hours: draft.pageCheckIntervalHours, label: `Every ${draft.pageCheckIntervalHours} hours` }].sort((a, b) => a.hours - b.hours);

  const addWord = (e: FormEvent) => {
    e.preventDefault();
    const err = keywordError(word, draft.extraKeywords);
    setWordError(err);
    if (err) return;
    set({ extraKeywords: [...draft.extraKeywords, word.trim()] });
    setWord('');
  };

  return (
    <div className="settings-stack">
      <Group
        title="Careers page checks"
        description="Rozgar fetches the careers pages on your watchlist and tells you when they mention new tech roles. Job boards are read with the other sources."
        testId="watchlist-checks"
        actions={
          <Button size="sm" icon="refresh" onClick={() => void check.run()} busy={check.pending} disabled={!draft.pageChecksEnabled} data-testid="watchlist-check-now">
            Check now
          </Button>
        }
      >
        <div className="settings-grid">
          <Checkbox
            className="settings-grid-wide"
            label="Check careers pages"
            hint="Off: Rozgar still reads job boards but no longer fetches careers pages."
            checked={draft.pageChecksEnabled}
            onChange={(pageChecksEnabled) => set({ pageChecksEnabled })}
          />
          <Select
            label="How often"
            value={String(draft.pageCheckIntervalHours)}
            options={intervalOptions.map((c) => ({ value: String(c.hours), label: c.label }))}
            onChange={(v) => set({ pageCheckIntervalHours: Number(v) })}
            disabled={!draft.pageChecksEnabled}
          />
        </div>
      </Group>

      <Group
        title="Extra tech keywords"
        description={`Rozgar already knows common tech job titles. Add words it should also look for, such as a framework or a team name. ${draft.extraKeywords.length} of ${MAX_WATCH_EXTRA_KEYWORDS} used.`}
        testId="watchlist-keywords"
      >
        <form className="wl-chips-input" onSubmit={addWord} noValidate>
          <TextInput
            label="New keyword"
            value={word}
            maxLength={40}
            placeholder="e.g. Kotlin"
            onChange={(e) => {
              setWord(e.target.value);
              setWordError(null);
            }}
            error={wordError ?? undefined}
          />
          <Button type="submit" size="sm" disabled={draft.extraKeywords.length >= MAX_WATCH_EXTRA_KEYWORDS}>
            Add
          </Button>
        </form>
        {draft.extraKeywords.length > 0 ? (
          <ul className="chips" aria-label="Extra keywords">
            {draft.extraKeywords.map((k) => (
              <li key={k} className="chip">
                {k}
                <button
                  type="button"
                  className="wl-chip-remove"
                  aria-label={`Remove keyword ${k}`}
                  onClick={() => set({ extraKeywords: draft.extraKeywords.filter((x) => x !== k) })}
                >
                  <Icon name="x" size={12} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="settings-muted">No extra keywords.</p>
        )}
      </Group>

      <SaveBar
        dirty={dirty}
        busy={save.pending}
        error={save.error}
        onSave={() => void save.run()}
        onDiscard={() => {
          save.reset();
          setWord('');
          setWordError(null);
          onDiscard();
        }}
      />
    </div>
  );
}
