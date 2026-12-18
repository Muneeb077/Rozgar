/**
 * Review queue (SYSTEM_DESIGN §3.1 → §3.2): discovery controls, filters, the job list and the
 * selected job. Prepare goes to the application screen (M3-2); Skip and Open posting act here.
 */
import { useCallback, useMemo, useState } from 'react';
import type { ReviewItem } from '../../../../shared/contracts';
import {
  Button,
  call,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  formatDate,
  keysOf,
  LEVEL_LABELS,
  openExternal,
  plural,
  PROVINCE_LABELS,
  ScoreMeter,
  Screen,
  Select,
  SOURCE_LABELS,
  Spinner,
  Table,
  TextInput,
  useAction,
  useDebouncedValue,
  useIpc,
  useRouter,
  useToast,
  type Column,
} from '../../ui';

import { DiscoveryPanel } from './DiscoveryPanel';
import { activeFilterCount, DEFAULT_FILTERS, QUEUE_PAGE, sortItems, toJobFilter, type QueueFilters, type QueueView } from './filters';
import { loadProgress, saveProgress, setupPending } from '../onboarding/model';
import { JobDetail, locationText } from './JobDetail';

/** Every review state is a view; closed postings (B2-04) only appear when asked for. */
const VIEW_LABELS: Record<QueueView, string> = {
  queued: 'To review',
  new: 'More matches (not queued)',
  skipped: 'Skipped',
  applied: 'Applied',
  closed: 'Closed postings',
};
const VIEW_OPTIONS = keysOf(VIEW_LABELS).map((value) => ({ value, label: VIEW_LABELS[value] }));

const any = <K extends string>(labels: Record<K, string>, anyLabel: string) => [
  { value: 'any' as const, label: anyLabel },
  ...keysOf(labels).map((k) => ({ value: k, label: labels[k] })),
];
const LEVEL_OPTIONS = any(LEVEL_LABELS, 'Any level');
const PROVINCE_OPTIONS = any(PROVINCE_LABELS, 'Any province');
const SOURCE_OPTIONS = any(SOURCE_LABELS, 'Any source');
const SCORE_OPTIONS = ['0', '50', '60', '70', '80', '90'].map((v) => ({ value: v, label: v === '0' ? 'Any score' : `${v} or more` }));
const SORT_OPTIONS = [
  { value: 'score' as const, label: 'Best match first' },
  { value: 'date' as const, label: 'Newest first' },
];

const COLUMNS: Column<ReviewItem>[] = [
  {
    key: 'role',
    header: 'Role',
    render: (i) => (
      <span className="cell-role">
        {/* B3-A05: up to two lines at 1024 px; the full title stays in the tooltip and the row's name. */}
        <span className="cell-title" title={i.job.title}>
          {i.job.title}
        </span>
        <span className="visually-hidden"> at </span>
        <span className="cell-sub">{i.job.companyName}</span>
      </span>
    ),
  },
  { key: 'score', header: 'Match', width: '92px', render: (i) => <ScoreMeter score={i.match?.score ?? null} compact /> },
  {
    key: 'where',
    header: 'Location',
    width: '22%',
    render: (i) => (
      <span className="cell-role">
        <span>{locationText(i.job)}</span>
        <span className="cell-sub">{i.job.reviewState === 'closed' ? 'Posting may be closed' : i.job.lang === 'fr' ? 'French posting' : LEVEL_LABELS[i.job.level]}</span>
      </span>
    ),
  },
  { key: 'posted', header: 'Posted', width: '104px', align: 'end', render: (i) => <span className="num nowrap">{formatDate(i.job.postedAt ?? i.job.discoveredAt)}</span> },
];

export function ReviewScreen() {
  const { navigate } = useRouter();
  const toast = useToast();
  const [filters, setFilters] = useState<QueueFilters>(DEFAULT_FILTERS);
  const [moreFilters, setMoreFilters] = useState(false);
  const debouncedText = useDebouncedValue(filters.text);
  const debouncedCity = useDebouncedValue(filters.city);
  const jobFilter = useMemo(() => toJobFilter({ ...filters, text: debouncedText, city: debouncedCity }), [filters, debouncedText, debouncedCity]);
  const jobs = useIpc(() => call('jobs.list', jobFilter), [jobFilter]);
  const { setData, reload } = jobs;
  const items = useMemo(() => sortItems(jobs.data?.items ?? [], filters.sort), [jobs.data, filters.sort]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  /** Bumped when a discovery run ends, so the empty-queue explanation re-reads. */
  const [runSeq, setRunSeq] = useState(0);
  const selected = items.find((i) => i.job.id === selectedId) ?? items[0] ?? null;

  const set = <K extends keyof QueueFilters>(key: K, value: QueueFilters[K]) => setFilters((f) => ({ ...f, [key]: value }));
  const onError = useCallback((e: { message: string }) => toast({ tone: 'error', message: e.message }), [toast]);

  const skip = useAction(
    async (item: ReviewItem) => {
      await call('jobs.skip', { id: item.job.id });
      const index = items.findIndex((i) => i.job.id === item.job.id);
      const next = items[index + 1] ?? items[index - 1] ?? null;
      setData((d) => d && { items: d.items.filter((i) => i.job.id !== item.job.id), total: Math.max(0, d.total - 1) });
      setSelectedId(next?.job.id ?? null);
      toast({ tone: 'success', message: `Skipped ${item.job.title} at ${item.job.companyName}.` });
      // Keep keyboard focus in the list after the row disappears.
      setTimeout(() => document.querySelector<HTMLButtonElement>('[data-testid="job-table"] button.row-select[tabindex="0"]')?.focus(), 0);
    },
    { onError },
  );
  const remove = useAction(
    async (item: ReviewItem) => {
      await call('jobs.remove', { id: item.job.id });
      const index = items.findIndex((i) => i.job.id === item.job.id);
      const next = items[index + 1] ?? items[index - 1] ?? null;
      setData((d) => d && { items: d.items.filter((i) => i.job.id !== item.job.id), total: Math.max(0, d.total - 1) });
      setSelectedId(next?.job.id ?? null);
      toast({ tone: 'success', message: `Removed ${item.job.title} at ${item.job.companyName}.` });
      setTimeout(() => document.querySelector<HTMLButtonElement>('[data-testid="job-table"] button.row-select[tabindex="0"]')?.focus(), 0);
    },
    { onError },
  );
  /** True while the "remove all skipped" confirmation is open. */
  const [confirmClear, setConfirmClear] = useState(false);
  const clearSkipped = useAction(
    async () => {
      const { removed } = await call('jobs.removeSkipped');
      setConfirmClear(false);
      setSelectedId(null);
      reload();
      toast(removed > 0 ? { tone: 'success', message: `Removed ${plural(removed, 'skipped job')}.` } : 'There were no skipped jobs to remove.');
    },
    { onError },
  );
  const open = useAction(async (item: ReviewItem) => {
    const opened = await openExternal(item.job.url);
    if (!opened) toast('The posting was not opened.');
  }, { onError });

  const total = jobs.data?.total ?? 0;
  const filtered = activeFilterCount(filters);

  return (
    <Screen
      title="Review queue"
      layout="wide"
      fill
      testId="review-screen"
      description="Jobs Rozgar found for you, best match first. Prepare the ones worth applying to; skip the rest."
    >
      <DiscoveryPanel
        onRunFinished={() => {
          reload();
          setRunSeq((n) => n + 1);
        }}
      />

      <div className="toolbar" role="group" aria-label="Filters">
        <Select label="Show" value={filters.view} options={VIEW_OPTIONS} onChange={(v) => set('view', v)} className="w-view" />
        <TextInput
          label="Search"
          type="search"
          placeholder="Title or company"
          value={filters.text}
          maxLength={200}
          onChange={(e) => set('text', e.target.value)}
          className="w-search"
        />
        <Select label="Minimum match" value={String(filters.minScore)} options={SCORE_OPTIONS} onChange={(v) => set('minScore', Number(v))} />
        <Select label="Sort" value={filters.sort} options={SORT_OPTIONS} onChange={(v) => set('sort', v)} />
        <Button variant="ghost" size="sm" className="toolbar-more" aria-expanded={moreFilters} aria-controls="more-filters" onClick={() => setMoreFilters((v) => !v)}>
          {moreFilters ? 'Fewer filters' : 'More filters'}
          {filtered > 0 ? ` (${filtered} on)` : ''}
        </Button>
      </div>
      {moreFilters ? (
        <div className="toolbar toolbar-secondary" id="more-filters" role="group" aria-label="More filters">
          <Select label="Level" value={filters.level} options={LEVEL_OPTIONS} onChange={(v) => set('level', v)} />
          <Select label="Province" value={filters.province} options={PROVINCE_OPTIONS} onChange={(v) => set('province', v)} />
          <TextInput label="City" value={filters.city} maxLength={100} placeholder="e.g. Toronto" onChange={(e) => set('city', e.target.value)} />
          <Select label="Source" value={filters.source} options={SOURCE_OPTIONS} onChange={(v) => set('source', v)} />
          <div className="toolbar-checks">
            <Checkbox label="Remote in Canada only" checked={filters.remoteOnly} onChange={(v) => set('remoteOnly', v)} />
            <Checkbox label="Include French postings" checked={filters.includeFrench} onChange={(v) => set('includeFrench', v)} />
          </div>
          {filtered > 0 ? (
            <Button variant="ghost" size="sm" onClick={() => setFilters((f) => ({ ...DEFAULT_FILTERS, view: f.view, sort: f.sort }))}>
              Clear filters
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="split">
        <div className="split-list">
          <p className="list-meta" aria-live="polite" data-testid="queue-count">
            {jobs.status === 'ready' || jobs.data
              ? total > items.length
                ? `Showing ${items.length} of ${total} jobs. Narrow the filters to see the rest.`
                : plural(total, 'job')
              : null}
            {jobs.refreshing ? <Spinner size={12} label="Updating" /> : null}
          </p>
          {filters.view === 'skipped' && total > 0 ? (
            <div className="list-actions">
              <Button variant="ghost" size="sm" icon="x" onClick={() => setConfirmClear(true)} data-testid="remove-all-skipped">
                Remove all skipped
              </Button>
            </div>
          ) : null}
          {jobs.status === 'loading' ? (
            <div className="loading-block">
              <Spinner label="Loading jobs" />
            </div>
          ) : jobs.status === 'error' && !jobs.data ? (
            <ErrorState error={jobs.error!} onRetry={reload} title="The queue did not load" />
          ) : items.length === 0 ? (
            filtered > 0 ? (
              <EmptyState
                title="No jobs match these filters."
                action={
                  <Button onClick={() => setFilters((f) => ({ ...DEFAULT_FILTERS, view: f.view, sort: f.sort }))}>Clear filters</Button>
                }
              />
            ) : filters.view === 'queued' ? (
              <EmptyQueue reloadKey={runSeq} onShowNew={() => set('view', 'new')} />
            ) : (
              <EmptyState title={`No ${VIEW_OPTIONS.find((v) => v.value === filters.view)?.label.toLowerCase() ?? ''} jobs.`} />
            )
          ) : (
            <Table
              caption="Jobs"
              testId="job-table"
              columns={COLUMNS}
              rows={items}
              rowKey={(i) => i.job.id}
              selectedKey={selected?.job.id ?? null}
              onSelect={(i) => setSelectedId(i.job.id)}
            />
          )}
        </div>
        <div className="split-detail">
          {selected ? (
            <JobDetail
              key={selected.job.id}
              item={selected}
              skipping={skip.pending}
              opening={open.pending}
              onPrepare={() => navigate({ id: 'application', params: { jobId: selected.job.id } })}
              onSkip={() => void skip.run(selected)}
              onOpenPosting={() => void open.run(selected)}
              removing={remove.pending}
              onRemove={() => void remove.run(selected)}
            />
          ) : (
            <div className="detail-empty">
              <p className="muted">Select a job to see its details.</p>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmClear}
        title="Remove all skipped jobs?"
        confirmLabel="Remove all"
        confirmVariant="danger"
        busy={clearSkipped.pending}
        onConfirm={() => void clearSkipped.run()}
        onCancel={() => setConfirmClear(false)}
      >
        <p data-testid="remove-skipped-confirm-text">
          Every skipped job leaves the Skipped list, including any hidden by the current filters. Rozgar will not show these postings again, even if a
          board still lists them.
        </p>
      </ConfirmDialog>
    </Screen>
  );
}

/**
 * The empty queue (B3-A01). When discovery found postings that could not be scored (no AI set up, or
 * scoring failed), say so and point to where AI is set up, instead of the generic first-run hint.
 */
function EmptyQueue({ reloadKey, onShowNew }: { reloadKey: number; onShowNew: () => void }) {
  const { navigate } = useRouter();
  const found = useIpc(async () => {
    const [fresh, history] = await Promise.all([
      call('jobs.list', { reviewStates: ['new'], languages: ['en', 'unknown', 'fr'], limit: QUEUE_PAGE }),
      call('discovery.history', { limit: 1 }).catch(() => []),
    ]);
    const unscored = fresh.items.filter((i) => i.match === null).length;
    const scoringError = history[0]?.errors.find((e) => e.component === 'scoring')?.message ?? null;
    return { unscored, scoringError };
  }, [reloadKey]);
  // B3-X01: until the unscored count is known, show neither empty-state variant (the generic hint
  // would be wrong when postings were found but could not be scored).
  if (found.data === undefined && !found.error) {
    return (
      <div className="empty-loading" data-testid="empty-queue-loading">
        <Spinner label="Checking the queue" />
      </div>
    );
  }
  const unscored = found.data?.unscored ?? 0;
  if (unscored === 0) {
    return (
      <EmptyState title="Nothing to review right now." icon="flag">
        <p>Run discovery to look for new postings. Jobs are scored against your master resume, so import it in Content first.</p>
      </EmptyState>
    );
  }
  return (
    <EmptyState
      title="Nothing to review right now."
      icon="alert"
      action={
        <div className="empty-actions">
          <Button variant="primary" icon="sliders" onClick={() => navigate({ id: 'settings', params: { section: 'ai' } })}>
            Open Settings, AI
          </Button>
          {setupPending() ? (
            <Button
              onClick={() => {
                saveProgress({ ...loadProgress(), current: 'ai' });
                navigate({ id: 'onboarding' });
              }}
            >
              Set up AI in the setup (step 3)
            </Button>
          ) : null}
          <Button variant="ghost" onClick={onShowNew}>
            Show {unscored === 1 ? 'it' : `the ${unscored} postings`}
          </Button>
        </div>
      }
    >
      <p data-testid="unscored-note">
        Discovery found {plural(unscored, 'posting')}, but {unscored === 1 ? 'it' : 'they'} could not be scored, so nothing went to the queue.
        {found.data?.scoringError ? ` ${found.data.scoringError}` : ''} Scoring needs an AI provider: set one up in Settings, AI (and import your
        master resume in Content), then run discovery again.
      </p>
    </EmptyState>
  );
}
