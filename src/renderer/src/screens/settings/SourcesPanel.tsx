/**
 * Sources & filters: per-source switches, run times, daily limits, level / city filters and the
 * saved searches (≤ 20) Adzuna and Jooble run. Edited as a draft; "Save changes" sends the whole
 * `discovery` section with `settings.set`.
 */
import { useState } from 'react';
import type { DiscoverySourceId, Level, Province, RoleFamily, SavedSearch, SecretName, Settings } from '../../../../shared/contracts';
import {
  Badge,
  Button,
  call,
  Checkbox,
  EmptyState,
  Field,
  keysOf,
  LEVEL_LABELS,
  plural,
  PROVINCE_LABELS,
  ROLE_FAMILY_LABELS,
  Select,
  TextInput,
  useAction,
  useToast,
} from '../../ui';
import { DISCOVERY_SOURCES, MAX_SEARCHES, parseList, type DiscoverySettings } from './model';
import { Group, NumberField, SaveBar } from './parts';

export interface SourcesPanelProps {
  saved: DiscoverySettings;
  draft: DiscoverySettings;
  dirty: boolean;
  secretsConfigured: Partial<Record<SecretName, boolean>>;
  onChange: (next: DiscoverySettings) => void;
  onDiscard: () => void;
  onSaved: (settings: Settings) => void;
  onGoToKeys: () => void;
}

const SOURCE_IDS = Object.keys(DISCOVERY_SOURCES) as DiscoverySourceId[];
const LEVELS = keysOf(LEVEL_LABELS);
const PROVINCES = keysOf(PROVINCE_LABELS);
const ROLE_OPTIONS = keysOf(ROLE_FAMILY_LABELS).map((value) => ({ value, label: ROLE_FAMILY_LABELS[value] }));

export function SourcesPanel({ saved, draft, dirty, secretsConfigured, onChange, onDiscard, onSaved, onGoToKeys }: SourcesPanelProps) {
  const toast = useToast();
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const anyInvalid = Object.values(invalid).some(Boolean);
  const validity = (key: string) => (ok: boolean) => setInvalid((v) => ({ ...v, [key]: !ok }));
  const set = (patch: Partial<DiscoverySettings>) => onChange({ ...draft, ...patch });

  const save = useAction(async () => {
    const settings = await call('settings.set', { discovery: draft });
    onSaved(settings);
    toast({ tone: 'success', message: 'Sources and filters saved.' });
  });

  const times = [draft.scheduleTimes[0] ?? '', draft.scheduleTimes[1] ?? ''];
  const setTime = (i: 0 | 1, value: string) => {
    const next = [...times];
    next[i] = value;
    set({ scheduleTimes: [...new Set(next.filter((t) => /^\d\d:\d\d$/.test(t)))] });
  };

  const levels = draft.filters.levels ?? [];
  const toggleLevel = (l: Level, on: boolean) => {
    const next = on ? [...levels, l] : levels.filter((x) => x !== l);
    const filters = { ...draft.filters };
    if (next.length > 0) filters.levels = LEVELS.filter((x) => next.includes(x));
    else delete filters.levels;
    set({ filters });
  };

  const [citiesText, setCitiesText] = useState((draft.filters.cities ?? []).join(', '));
  const applyCities = (text: string) => {
    setCitiesText(text);
    const cities = parseList(text);
    const filters = { ...draft.filters };
    if (cities.length > 0) filters.cities = cities;
    else delete filters.cities;
    set({ filters });
  };

  const searches = draft.searches;
  const putSearch = (s: SavedSearch) => {
    const next = editing === 'new' || editing === null ? [...searches, s] : searches.map((x, i) => (i === editing ? s : x));
    set({ searches: next });
    setEditing(null);
  };

  return (
    <div className="settings-stack">
      <Group title="Job sources" description="Where Rozgar looks when it searches. Turn off any you do not want.">
        <ul className="settings-sources">
          {SOURCE_IDS.map((id) => {
            const def = DISCOVERY_SOURCES[id];
            const missing = (def.needs ?? []).filter((n) => !secretsConfigured[n]);
            const enabled = draft.sources[id]?.enabled ?? false;
            return (
              <li key={id}>
                <Checkbox
                  label={def.label}
                  hint={def.hint}
                  checked={enabled}
                  onChange={(on) => set({ sources: { ...draft.sources, [id]: { enabled: on } } })}
                />
                {enabled && missing.length > 0 ? (
                  <p className="settings-inline-warn">
                    <Badge tone="progress" icon="alert">
                      Needs a key
                    </Badge>{' '}
                    {def.label} is skipped until its key is saved.{' '}
                    <button type="button" className="link-btn" onClick={onGoToKeys}>
                      Add it in Keys &amp; connections
                    </button>
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      </Group>

      <Group title="Schedule and limits" description="Rozgar searches in the background at these times while it is open.">
        <div className="settings-grid">
          <TimeField label="First search" value={times[0] ?? ''} onChange={(v) => setTime(0, v)} />
          <TimeField label="Second search" value={times[1] ?? ''} onChange={(v) => setTime(1, v)} />
          <Checkbox
            className="settings-grid-wide"
            label="Open Rozgar when I log in"
            hint="So the scheduled searches run without you starting it."
            checked={draft.runAtLogin}
            onChange={(runAtLogin) => set({ runAtLogin })}
          />
          <NumberField label="Daily limit" unit="jobs a day" hint="A soft cap on new jobs in your review queue each day." value={draft.dailySoftCap} min={1} max={100} onChange={(dailySoftCap) => set({ dailySoftCap })} onValidity={validity('cap')} />
          <NumberField label="Minimum match" unit="out of 100" hint="Jobs that score lower stay out of the queue." value={draft.minMatchScore} min={0} max={100} onChange={(minMatchScore) => set({ minMatchScore })} onValidity={validity('min')} />
          <NumberField label="Company cooldown" unit="days" hint="After you apply somewhere, skip that company for this long." value={draft.companyCooldownDays} min={0} max={365} onChange={(companyCooldownDays) => set({ companyCooldownDays })} onValidity={validity('cooldown')} />
        </div>
      </Group>

      <Group title="Filters" description="Only jobs that match go into your review queue. Leave a filter empty to allow everything.">
        <fieldset className="settings-fieldset">
          <legend className="field-label">Levels</legend>
          <div className="settings-checks">
            {LEVELS.map((l) => (
              <Checkbox key={l} label={LEVEL_LABELS[l]} checked={levels.includes(l)} onChange={(on) => toggleLevel(l, on)} />
            ))}
          </div>
        </fieldset>
        <TextInput
          label="Cities"
          hint="Separate cities with commas, for example: Toronto, Ottawa, Waterloo."
          value={citiesText}
          onChange={(e) => applyCities(e.target.value)}
          className="settings-wide-field"
        />
      </Group>

      <Group
        title="Saved searches"
        description={`What Adzuna and Jooble search for. ${searches.length} of ${MAX_SEARCHES} used. Company job boards do not use searches.`}
        testId="saved-searches"
        actions={
          editing === null ? (
            <Button size="sm"onClick={() => setEditing('new')} disabled={searches.length >= MAX_SEARCHES}>
              Add a search
            </Button>
          ) : null
        }
      >
        {editing === 'new' ? <SearchEditor onCancel={() => setEditing(null)} onDone={putSearch} /> : null}
        {searches.length === 0 && editing !== 'new' ? (
          <EmptyState title="No saved searches yet." icon="info">
            <p>Add one so Adzuna and Jooble know what to look for, for example "Junior developer" in Ontario.</p>
          </EmptyState>
        ) : (
          <ul className="settings-searches">
            {searches.map((s, i) =>
              editing === i ? (
                <li key={`edit-${i}`}>
                  <SearchEditor initial={s} onCancel={() => setEditing(null)} onDone={putSearch} />
                </li>
              ) : (
                <li key={`${s.label}-${i}`} className="settings-search">
                  <div className="settings-search-text">
                    <p className="settings-search-label">{s.label}</p>
                    <p className="settings-search-sub">
                      {searchSummary(s)}
                    </p>
                  </div>
                  <div className="settings-row-actions">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(i)} disabled={editing !== null} aria-label={`Edit search ${s.label}`}>
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => set({ searches: searches.filter((_, j) => j !== i) })}
                      disabled={editing !== null}
                      aria-label={`Remove search ${s.label}`}
                    >
                      Remove
                    </Button>
                  </div>
                </li>
              ),
            )}
          </ul>
        )}
      </Group>

      <SaveBar dirty={dirty} busy={save.pending} error={save.error} invalid={anyInvalid || editing !== null} onSave={() => void save.run()} onDiscard={() => {
        save.reset();
        setInvalid({});
        setEditing(null);
        onDiscard();
        setCitiesText((saved.filters.cities ?? []).join(', '));
      }} />
      {editing !== null ? <p className="field-hint">Finish or cancel the search you are editing before saving.</p> : null}
    </div>
  );
}

/** "Keywords: junior developer. Tech jobs in ON, BC, plus remote in Canada." */
export function searchSummary(s: SavedSearch): string {
  const where = s.provinces.length === 0 ? 'anywhere in Canada' : `in ${s.provinces.join(', ')}`;
  return `Keywords: ${s.keywords.join(' ')}. ${ROLE_FAMILY_LABELS[s.roleFamily]} jobs ${where}${s.remoteCanadaOk && s.provinces.length > 0 ? ', plus remote in Canada' : ''}.`;
}

function TimeField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <Field label={label} hint="Leave empty for no search.">
      {(p) => (
        <span className="settings-time">
          <input {...p} className="input" type="time" value={value} onChange={(e) => onChange(e.target.value)} />
          {value ? (
            <Button size="sm" variant="ghost" onClick={() => onChange('')} aria-label={`Clear ${label.toLowerCase()} time`}>
              Clear
            </Button>
          ) : null}
        </span>
      )}
    </Field>
  );
}

function SearchEditor({ initial, onCancel, onDone }: { initial?: SavedSearch; onCancel: () => void; onDone: (s: SavedSearch) => void }) {
  const [label, setLabel] = useState(initial?.label ?? '');
  const [keywords, setKeywords] = useState(initial?.keywords.join(', ') ?? '');
  const [roleFamily, setRoleFamily] = useState<RoleFamily>(initial?.roleFamily ?? 'tech');
  const [provinces, setProvinces] = useState<Province[]>(initial?.provinces ?? []);
  const [remote, setRemote] = useState(initial?.remoteCanadaOk ?? true);
  const [tried, setTried] = useState(false);

  const words = parseList(keywords);
  const labelError = label.trim() === '' ? 'Give the search a name.' : label.trim().length > 100 ? 'Use at most 100 characters.' : undefined;
  const keywordError = words.length === 0 ? 'Add at least one keyword.' : words.length > 10 ? 'Use at most 10 keywords.' : words.some((w) => w.length > 100) ? 'A keyword is too long.' : undefined;

  const done = () => {
    setTried(true);
    if (labelError || keywordError) return;
    onDone({ label: label.trim(), keywords: words, roleFamily, provinces: PROVINCES.filter((p) => provinces.includes(p)), remoteCanadaOk: remote });
  };

  return (
    <fieldset className="settings-editor" data-testid="search-editor">
      <legend className="settings-editor-title">{initial ? `Edit search: ${initial.label}` : 'New search'}</legend>
      <div className="settings-grid">
        <TextInput label="Name" value={label} onChange={(e) => setLabel(e.target.value)} error={tried ? labelError : undefined} maxLength={100} />
        <TextInput label="Keywords" hint="Separate with commas, for example: junior, developer." value={keywords} onChange={(e) => setKeywords(e.target.value)} error={tried ? keywordError : undefined} />
        <Select label="Role family" value={roleFamily} options={ROLE_OPTIONS} onChange={setRoleFamily} />
        <Checkbox label="Also search remote jobs anywhere in Canada" checked={remote} onChange={setRemote} />
      </div>
      <fieldset className="settings-fieldset">
        <legend className="field-label">Provinces {provinces.length === 0 ? '(none checked: all of Canada)' : `(${plural(provinces.length, 'province')})`}</legend>
        <div className="settings-checks settings-checks-provinces">
          {PROVINCES.map((p) => (
            <Checkbox key={p} label={PROVINCE_LABELS[p]} checked={provinces.includes(p)} onChange={(on) => setProvinces((cur) => (on ? [...cur, p] : cur.filter((x) => x !== p)))} />
          ))}
        </div>
      </fieldset>
      <div className="settings-editor-actions">
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" onClick={done}>
          {initial ? 'Update search' : 'Add search'}
        </Button>
      </div>
    </fieldset>
  );
}
