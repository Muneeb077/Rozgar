/**
 * Watchlist (M5-4): the companies whose own careers sites Rozgar keeps watching. Job boards with a
 * public API are read like the other boards; every other careers page gets change alerts only.
 *
 * - Alerts on top (`AlertsSection`), then the companies table: filters, cursor paging (50 a page),
 *   the on/off switch per row and a dialog per company (reason, Edit link, Open page, Use job board).
 * - Import companies… : main shows the open dialog and returns a preview; the user confirms it.
 * - Company names, links and alert lines are untrusted text: React text only.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ImportPreview, WatchlistEntry, WatchlistListResult } from '../../../../shared/contracts';
import {
  Button,
  call,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  formatDateTime,
  keysOf,
  plural,
  PROVINCE_LABELS,
  relativeTime,
  Screen,
  Select,
  Spinner,
  Table,
  TextInput,
  useAction,
  useDebouncedValue,
  useIpc,
  useToast,
  type Column,
} from '../../ui';
import { AlertsSection } from './AlertsSection';
import { CompanyDialog } from './CompanyDialog';
import { ImportDialog } from './ImportDialog';
import {
  activeFilterCount,
  DEFAULT_FILTERS,
  hostOf,
  notifyWatchlistChanged,
  placeText,
  STATUS_OPTIONS,
  toQuery,
  WATCHING_OPTIONS,
  watchingLabel,
  WATCHLIST_PAGE,
  type WatchlistFilters,
} from './model';
import { StatusCell } from './StatusCell';
import './watchlist.css';

const PROVINCE_OPTIONS = [{ value: 'any' as const, label: 'Any province' }, ...keysOf(PROVINCE_LABELS).map((p) => ({ value: p, label: PROVINCE_LABELS[p] }))];

export function WatchlistScreen() {
  const toast = useToast();
  const [filters, setFilters] = useState<WatchlistFilters>(DEFAULT_FILTERS);
  const debouncedQ = useDebouncedValue(filters.q);
  /** Cursors of the pages seen so far; `pages[i]` opens page i (undefined = the first). */
  const [pages, setPages] = useState<(string | undefined)[]>([undefined]);
  const [pageIndex, setPageIndex] = useState(0);
  const query = useMemo(() => toQuery({ ...filters, q: debouncedQ }, pages[pageIndex]), [filters, debouncedQ, pages, pageIndex]);
  const list = useIpc(() => call('watchlist.list', query), [query]);
  const { setData, reload } = list;
  const [openId, setOpenId] = useState<number | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [alertsKey, setAlertsKey] = useState(0);
  const onError = useCallback((e: { message: string }) => toast({ tone: 'error', message: e.message }), [toast]);
  // Opening the screen re-reads the nav badge (a watcher run may have ended since the last poll).
  useEffect(() => notifyWatchlistChanged(), []);

  const setFilter = <K extends keyof WatchlistFilters>(key: K, value: WatchlistFilters[K]) => {
    setFilters((f) => ({ ...f, [key]: value }));
    setPages([undefined]);
    setPageIndex(0);
  };
  const clearFilters = () => {
    setFilters(DEFAULT_FILTERS);
    setPages([undefined]);
    setPageIndex(0);
  };

  const replaceEntry = useCallback(
    (next: WatchlistEntry) => {
      setData((d: WatchlistListResult | undefined) => d && { ...d, entries: d.entries.map((e) => (e.id === next.id ? next : e)) });
      // Totals (off, needs review) may have changed: re-read quietly.
      reload();
      notifyWatchlistChanged();
    },
    [setData, reload],
  );

  const toggle = useAction(async (entry: WatchlistEntry, enabled: boolean) => {
    const next = await call('watchlist.update', { companyId: entry.id, enabled });
    replaceEntry(next);
    toast({ tone: 'success', message: `${next.name} is ${enabled ? 'on' : 'off'}.` });
    return next;
  }, { onError });
  const [togglingId, setTogglingId] = useState<number | null>(null);
  const onToggle = (entry: WatchlistEntry, enabled: boolean) => {
    // Optimistic: the switch moves at once and goes back if main refuses.
    const flip = (on: boolean) =>
      setData((d: WatchlistListResult | undefined) => d && { ...d, entries: d.entries.map((e) => (e.id === entry.id ? { ...e, enabled: on } : e)) });
    flip(enabled);
    setTogglingId(entry.id);
    void toggle
      .run(entry, enabled)
      .then((ok) => {
        if (ok === undefined) flip(entry.enabled);
      })
      .finally(() => setTogglingId(null));
  };

  /** The company waiting for the user to confirm its removal. */
  const [removing, setRemoving] = useState<WatchlistEntry | null>(null);
  const remove = useAction(async (entry: WatchlistEntry) => {
    const { removed } = await call('watchlist.remove', { companyIds: [entry.id] });
    setRemoving(null);
    if (openId === entry.id) setOpenId(null);
    setData((d: WatchlistListResult | undefined) => d && { ...d, entries: d.entries.filter((e) => e.id !== entry.id) });
    reload();
    // Its alerts are gone too.
    setAlertsKey((k) => k + 1);
    notifyWatchlistChanged();
    toast(removed > 0 ? { tone: 'success', message: `${entry.name} was removed from the watchlist.` } : `${entry.name} was already off the watchlist.`);
  }, { onError });

  const [openingId, setOpeningId] = useState<number | null>(null);
  const openPage = useAction(async (companyId: number) => {
    const { opened } = await call('watchlist.openPage', { companyId });
    if (!opened) toast('The page was not opened.');
  }, { onError });
  const onOpenPage = (companyId: number) => {
    setOpeningId(companyId);
    void openPage.run(companyId).finally(() => setOpeningId(null));
  };

  const pick = useAction(async () => {
    const result = await call('watchlist.importPick');
    if ('token' in result) setPreview(result);
  }, { onError: (e) => toast({ tone: 'error', message: `The file was not read. ${e.message}` }) });

  const data = list.data;
  const entries = data?.entries ?? [];
  const totals = data?.totals;
  const filtered = activeFilterCount(filters);
  const opened = entries.find((e) => e.id === openId) ?? null;
  const empty = totals !== undefined && totals.all === 0;
  const first = pageIndex * WATCHLIST_PAGE;

  const columns: Column<WatchlistEntry>[] = [
    {
      key: 'name',
      header: 'Company',
      render: (e) => (
        <span className="cell-role">
          <button type="button" className="link-btn wl-name" onClick={() => setOpenId(e.id)} aria-haspopup="dialog" data-testid="company-open">
            {e.name}
          </button>
          <span className="cell-sub">{hostOf(e.careersUrl) ?? (e.watchMode === 'board' ? e.boardSlug : null) ?? 'No link'}</span>
        </span>
      ),
    },
    { key: 'where', header: 'Province / City', width: '17%', render: (e) => <span>{placeText(e.province, e.city)}</span> },
    { key: 'watching', header: 'Watching', width: '17%', render: (e) => <span>{watchingLabel(e)}</span> },
    { key: 'status', header: 'Status', width: '20%', render: (e) => <StatusCell entry={e} /> },
    {
      key: 'checked',
      header: 'Last checked',
      width: '13%',
      render: (e) => (e.lastCheckedAt ? <span className="nowrap" title={formatDateTime(e.lastCheckedAt)}>{relativeTime(e.lastCheckedAt)}</span> : <span className="muted">Never</span>),
    },
    {
      key: 'on',
      header: 'On',
      width: '56px',
      align: 'center',
      render: (e) => (
        <input
          type="checkbox"
          className="wl-switch"
          checked={e.enabled}
          disabled={togglingId === e.id || e.archivedAt !== null}
          onChange={(ev) => onToggle(e, ev.target.checked)}
          aria-label={`Watch ${e.name}`}
          title={e.archivedAt !== null ? 'Gone: paste a new link to watch this company again.' : undefined}
        />
      ),
    },
    {
      key: 'remove',
      header: <span className="visually-hidden">Remove</span>,
      width: '48px',
      align: 'center',
      render: (e) => (
        <Button
          size="sm"
          variant="ghost"
          icon="x"
          className="wl-remove"
          onClick={() => setRemoving(e)}
          aria-label={`Remove ${e.name} from the watchlist`}
          title="Remove from the watchlist"
          data-testid="company-remove"
        />
      ),
    },
  ];

  const importButton = (
    <Button variant={empty ? 'primary' : 'secondary'} icon="doc" onClick={() => void pick.run()} busy={pick.pending} data-testid="import-pick">
      Import companies…
    </Button>
  );

  return (
    <Screen
      title="Watchlist"
      layout="wide"
      testId="watchlist-screen"
      description="Companies whose own careers sites Rozgar keeps an eye on. Job boards are read like the others; other careers pages only raise an alert when they mention new tech roles."
      actions={empty ? undefined : importButton}
    >
      {empty && filtered === 0 ? (
        <EmptyState title="No companies on your watchlist yet." icon="globe" action={importButton}>
          <p>
            Import a spreadsheet of companies (.xlsx or .csv) with their careers links. Rozgar reads the job boards it knows (Greenhouse, Lever, Ashby,
            SmartRecruiters, Workable, Recruitee, Workday) and watches every other careers page, telling you when it mentions new tech roles. You review the
            list before anything is added.
          </p>
        </EmptyState>
      ) : (
        <>
          <AlertsSection reloadKey={alertsKey} onOpenPage={onOpenPage} openingId={openingId} />

          <section className="wl-companies" aria-labelledby="wl-companies-title">
            <header className="wl-section-head">
              <h3 className="wl-section-title" id="wl-companies-title">
                Companies
              </h3>
              {totals ? (
                <p className="muted wl-totals" data-testid="watchlist-totals">
                  {plural(totals.all, 'company', 'companies')}: {totals.board} job boards, {totals.page} careers pages, {totals.needsReview} need review, {totals.unreachable}{' '}
                  unreachable, {totals.off} off.
                </p>
              ) : null}
            </header>

            <div className="toolbar" role="group" aria-label="Filters">
              <TextInput
                label="Search"
                type="search"
                placeholder="Name or link"
                value={filters.q}
                maxLength={200}
                onChange={(e) => setFilter('q', e.target.value)}
                className="w-search"
              />
              <Select label="Province" value={filters.province} options={PROVINCE_OPTIONS} onChange={(v) => setFilter('province', v)} />
              <Select label="Watching" value={filters.watching} options={WATCHING_OPTIONS} onChange={(v) => setFilter('watching', v)} />
              <Select label="Status" value={filters.status} options={STATUS_OPTIONS} onChange={(v) => setFilter('status', v)} />
              {filtered > 0 ? (
                <Button variant="ghost" size="sm" onClick={clearFilters}>
                  Clear filters
                </Button>
              ) : null}
            </div>

            <p className="list-meta" aria-live="polite" data-testid="watchlist-count">
              {totals
                ? totals.matching === 0
                  ? 'No companies match.'
                  : `Showing ${first + 1}–${first + entries.length} of ${plural(totals.matching, 'company', 'companies')}${filtered > 0 ? ' that match' : ''}.`
                : null}
              {list.refreshing ? <Spinner size={12} label="Updating" /> : null}
            </p>

            {list.status === 'loading' ? (
              <div className="loading-block">
                <Spinner label="Loading the watchlist" />
              </div>
            ) : list.status === 'error' && !data ? (
              <ErrorState error={list.error!} onRetry={reload} title="The watchlist did not load" />
            ) : entries.length === 0 ? (
              <EmptyState title="No companies match these filters." action={<Button onClick={clearFilters}>Clear filters</Button>} />
            ) : (
              <Table caption="Watched companies" testId="watchlist-table" columns={columns} rows={entries} rowKey={(e) => e.id} />
            )}

            {pageIndex > 0 || data?.nextCursor ? (
              <nav className="wl-pager" aria-label="Pages">
                <Button size="sm" icon="chevronLeft" disabled={pageIndex === 0 || list.refreshing} onClick={() => setPageIndex((i) => Math.max(0, i - 1))}>
                  Previous
                </Button>
                <span className="muted">Page {pageIndex + 1}</span>
                <Button
                  size="sm"
                  disabled={!data?.nextCursor || list.refreshing}
                  onClick={() => {
                    const next = data?.nextCursor;
                    if (!next) return;
                    setPages((p) => [...p.slice(0, pageIndex + 1), next]);
                    setPageIndex((i) => i + 1);
                  }}
                >
                  Next
                </Button>
              </nav>
            ) : null}
          </section>
        </>
      )}

      {preview ? (
        <ImportDialog
          preview={preview}
          onCancel={() => setPreview(null)}
          onImported={(r) => {
            setPreview(null);
            toast({
              tone: 'success',
              message: `Import done: ${r.added} added, ${r.merged} updated, ${r.skipped} skipped${r.off > 0 ? `, ${r.off} added switched off` : ''}.`,
            });
            setPages([undefined]);
            setPageIndex(0);
            reload();
            setAlertsKey((k) => k + 1);
            notifyWatchlistChanged();
          }}
        />
      ) : null}

      {opened ? (
        <CompanyDialog
          key={opened.id}
          entry={opened}
          onClose={() => setOpenId(null)}
          onChanged={replaceEntry}
          onToggle={onToggle}
          toggling={togglingId === opened.id}
          onOpenPage={(e) => onOpenPage(e.id)}
          opening={openingId === opened.id}
          onRemove={setRemoving}
        />
      ) : null}

      <ConfirmDialog
        open={removing !== null}
        title={removing ? `Remove ${removing.name}?` : 'Remove company?'}
        confirmLabel="Remove"
        confirmVariant="danger"
        busy={remove.pending}
        onConfirm={() => {
          if (removing) void remove.run(removing);
        }}
        onCancel={() => setRemoving(null)}
      >
        <p data-testid="remove-confirm-text">
          Rozgar stops checking this company and hides its job postings. Jobs you already applied to stay. Rozgar will not add it back on its own; import it
          again to watch it.
        </p>
      </ConfirmDialog>
    </Screen>
  );
}
