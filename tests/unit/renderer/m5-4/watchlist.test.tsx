// @vitest-environment jsdom
/**
 * M5-4 through the real shell with a fake bridge: the nav badge, the Watchlist screen (empty state,
 * filters and cursor paging, row actions, the company dialog), the import preview (counts, review
 * selections sent as row ids, include-off, windowing), the alerts (plain text only, dismiss, show
 * dismissed, open page) and the Settings → Watchlist section.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../../../../src/renderer/src/App';
import type { RouteLocation } from '../../../../src/renderer/src/ui';
import type { IpcInput, IpcOutput, Settings, SettingsView, WatchAlert, WatchlistEntry, WatchlistQuery } from '../../../../src/shared/contracts';
import { SECRET_NAMES, SettingsSchema } from '../../../../src/shared/contracts/settings';
import { baseHandlers, expectNoAxeViolations, installBridge, ipcError, type Handlers } from '../helpers';
import { alert, entry, listResult, preview, reviewRow } from './fixtures';

const renderApp = (handlers: Handlers, initial: RouteLocation = { id: 'watchlist' }) => {
  const bridge = installBridge({ ...baseHandlers(), 'watchlist.summary': () => ({ unreadAlerts: 0, needsReview: 0, lastRunAt: null }), ...handlers });
  render(<App initial={initial} />);
  return bridge;
};

const mac = () => /Mac/i.test(navigator.platform);

describe('nav', () => {
  it('Watchlist sits after Review; its badge shows summary.unreadAlerts and re-reads after a dismiss', async () => {
    let unread = 2;
    const alerts: WatchAlert[] = [alert({ id: 1 }), alert({ id: 2, companyId: 8, companyName: 'Beta Corp' })];
    renderApp({
      'watchlist.summary': () => ({ unreadAlerts: unread, needsReview: 0, lastRunAt: null }),
      'watchlist.list': () => listResult([entry({ id: 7, name: 'Acme Robotics' })]),
      'watchlist.alertsList': () => ({ alerts: alerts.filter((a) => a.dismissedAt === null).map((a) => ({ ...a })), nextCursor: null }),
      'watchlist.alertsDismiss': (input) => {
        unread -= 1;
        if ('ids' in input) for (const a of alerts) if (input.ids.includes(a.id)) a.dismissedAt = new Date().toISOString();
        return { dismissed: 1 };
      },
    });
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const labels = within(nav).getAllByRole('button').map((b) => b.querySelector('.nav-label')?.textContent);
    expect(labels).toEqual(['Review', 'Watchlist', 'Applications', 'Content', 'Profile', 'Settings']);
    const badge = await within(nav).findByTestId('nav-count-watchlist');
    expect(badge.textContent).toBe('2 new careers page alerts');

    const cards = await screen.findAllByTestId('watch-alert');
    fireEvent.click(within(cards[0]!).getByRole('button', { name: /Dismiss alert for Acme Robotics/ }));
    await waitFor(() => expect(within(nav).getByTestId('nav-count-watchlist').textContent).toBe('1 new careers page alerts'));
    await waitFor(() => expect(screen.getAllByTestId('watch-alert')).toHaveLength(1));
  });

  it('no badge when the summary fails or is 0', async () => {
    renderApp({ 'watchlist.summary': () => Promise.reject(ipcError('INTERNAL')), 'watchlist.list': () => listResult([]) }, { id: 'review' });
    await screen.findByRole('heading', { level: 2, name: 'Review queue' });
    expect(screen.queryByTestId('nav-count-watchlist')).toBeNull();
  });

  it('Ctrl/Cmd + 2 still opens Applications; + 6 opens the Watchlist', async () => {
    renderApp({ 'watchlist.list': () => listResult([]) }, { id: 'review' });
    fireEvent.keyDown(window, { key: '2', ctrlKey: !mac(), metaKey: mac() });
    expect(await screen.findByRole('heading', { level: 2, name: 'Applications' })).toBe(document.activeElement);
    fireEvent.keyDown(window, { key: '6', ctrlKey: !mac(), metaKey: mac() });
    expect(await screen.findByRole('heading', { level: 2, name: 'Watchlist' })).toBe(document.activeElement);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('button', { name: 'Watchlist' }).getAttribute('aria-keyshortcuts')).toMatch(/\+6$/);
  });
});

describe('watchlist screen', () => {
  it('empty: explains the watchlist and offers the import; no alerts section', async () => {
    renderApp({ 'watchlist.list': () => listResult([]) });
    expect(await screen.findByText('No companies on your watchlist yet.')).toBeTruthy();
    expect(screen.getByText(/watches every other careers page/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Import companies…' })).toBeTruthy();
    expect(screen.queryByTestId('watch-alerts')).toBeNull();
    await expectNoAxeViolations();
  });

  it('alerts section is hidden while the watcher channel is not implemented (M5-3 not merged)', async () => {
    const b = renderApp({ 'watchlist.list': () => listResult([entry({ name: 'Acme' })]) });
    await screen.findByTestId('watchlist-table');
    await waitFor(() => expect(b.callsOf('watchlist.alertsList')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId('watch-alerts')).toBeNull());
    expect(screen.queryByText('The alerts did not load')).toBeNull();
  });

  it('table: columns, status words with reasons, totals', async () => {
    renderApp({
      'watchlist.list': () =>
        listResult([
          entry({ id: 1, name: 'Board Co', watchMode: 'board', atsType: 'greenhouse', boardSlug: 'boardco', careersUrl: null, lastCheckedAt: new Date(Date.now() - 3 * 3600_000).toISOString() }),
          entry({ id: 2, name: 'JS Co', watchStatus: 'needs_review', watchStatusReason: 'needs_javascript' }),
          entry({ id: 3, name: 'Down Co', watchStatus: 'unreachable', watchStatusReason: 'http_error' }),
          entry({ id: 4, name: 'Off Co', enabled: false }),
        ]),
    });
    const table = await screen.findByTestId('watchlist-table');
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual(['Company', 'Province / City', 'Watching', 'Status', 'Last checked', 'On', 'Remove']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]!.textContent).toContain('Greenhouse board');
    expect(rows[0]!.textContent).toContain('3 hours ago');
    expect(rows[0]!.textContent).toContain('OK');
    expect(rows[1]!.textContent).toContain('Careers page');
    expect(rows[1]!.textContent).toContain('Needs review');
    expect(rows[1]!.textContent).toContain('Page needs JavaScript');
    expect(rows[2]!.textContent).toContain('Unreachable');
    expect(rows[3]!.textContent).toContain('Off');
    expect(rows[3]!.textContent).toContain('Never');
    expect(screen.getByTestId('watchlist-totals').textContent).toBe('4 companies: 1 job boards, 3 careers pages, 1 need review, 1 unreachable, 1 off.');
    await expectNoAxeViolations();
  });

  it('filters: debounced search, province, watching, status; counts from watchlist.list; clear', async () => {
    const b = renderApp({
      'watchlist.list': (q) => listResult([entry({ name: 'Acme' })], { totals: { matching: q?.q ? 1 : 120, all: 120, board: 20, page: 100, needsReview: 3, unreachable: 2, off: 5 } }),
    });
    await screen.findByTestId('watchlist-table');
    expect(screen.getByTestId('watchlist-count').textContent).toContain('of 120 companies');
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'acm' } });
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'acme' } });
    await waitFor(() => expect(b.callsOf('watchlist.list').at(-1)).toEqual({ limit: 50, q: 'acme' }));
    expect((b.callsOf('watchlist.list') as WatchlistQuery[]).some((q) => q.q === 'acm')).toBe(false);
    await waitFor(() => expect(screen.getByTestId('watchlist-count').textContent).toBe('Showing 1–1 of 1 company that match.'));

    fireEvent.change(screen.getByLabelText('Province'), { target: { value: 'BC' } });
    fireEvent.change(screen.getByLabelText('Watching'), { target: { value: 'smartrecruiters' } });
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'off' } });
    await waitFor(() =>
      expect(b.callsOf('watchlist.list').at(-1)).toEqual({ limit: 50, q: 'acme', province: 'BC', mode: 'board', atsType: 'smartrecruiters', enabled: false }),
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!);
    await waitFor(() => expect(b.callsOf('watchlist.list').at(-1)).toEqual({ limit: 50 }));
  });

  it('cursor paging: Next sends the cursor main gave, Previous goes back; a filter resets to page 1', async () => {
    const page1 = Array.from({ length: 50 }, (_, i) => entry({ id: 1000 + i, name: `P1 ${i}` }));
    const page2 = [entry({ id: 2000, name: 'P2 first' })];
    const b = renderApp({
      'watchlist.list': (q) =>
        q?.cursor === 'o:50'
          ? listResult(page2, { totals: { matching: 51, all: 51, board: 0, page: 51, needsReview: 0, unreachable: 0, off: 0 } })
          : listResult(page1, { nextCursor: 'o:50', totals: { matching: 51, all: 51, board: 0, page: 51, needsReview: 0, unreachable: 0, off: 0 } }),
    });
    await screen.findByText('P1 0');
    expect(screen.getByTestId('watchlist-count').textContent).toBe('Showing 1–50 of 51 companies.');
    const pager = screen.getByRole('navigation', { name: 'Pages' });
    expect(within(pager).getByRole('button', { name: 'Previous' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(within(pager).getByRole('button', { name: 'Next' }));
    await screen.findByText('P2 first');
    expect(b.callsOf('watchlist.list').at(-1)).toEqual({ limit: 50, cursor: 'o:50' });
    expect(screen.getByTestId('watchlist-count').textContent).toBe('Showing 51–51 of 51 companies.');
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Pages' })).getByRole('button', { name: 'Previous' }));
    await screen.findByText('P1 0');
    expect(b.callsOf('watchlist.list').at(-1)).toEqual({ limit: 50 });

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Pages' })).getByRole('button', { name: 'Next' }));
    await screen.findByText('P2 first');
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'needs_review' } });
    await waitFor(() => expect(b.callsOf('watchlist.list').at(-1)).toEqual({ limit: 50, status: 'needs_review' }));
  });

  it('row switch: watchlist.update { enabled } and the row shows Off', async () => {
    const acme = entry({ id: 7, name: 'Acme' });
    const b = renderApp({
      'watchlist.list': () => listResult([acme]),
      'watchlist.update': (u) => ({ ...acme, enabled: u.enabled ?? acme.enabled }),
    });
    const sw = await screen.findByRole('checkbox', { name: 'Watch Acme' });
    fireEvent.click(sw);
    await waitFor(() => expect(b.callsOf('watchlist.update')).toEqual([{ companyId: 7, enabled: false }]));
    expect(await screen.findByText('Acme is off.')).toBeTruthy();
  });

  it('company dialog: reason text, edit link (main re-classifies; the dialog shows the new mode), open page', async () => {
    let current: WatchlistEntry = entry({ id: 9, name: 'Junk Co', careersUrl: 'https://junk.example.com/blog/x', watchStatus: 'needs_review', watchStatusReason: 'not_a_careers_page' });
    const b = renderApp({
      'watchlist.list': () => listResult([current]),
      'watchlist.update': (u) => {
        current = { ...current, careersUrl: u.careersUrl ?? null, watchMode: 'board', atsType: 'greenhouse', boardSlug: 'junkco', watchStatus: 'ok', watchStatusReason: null };
        return current;
      },
      'watchlist.openPage': () => ({ opened: true }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Junk Co' }));
    const dialog = await screen.findByTestId('company-dialog');
    expect(within(dialog).getByTestId('company-reason').textContent).toContain('does not look like a careers page');
    expect(within(dialog).getByTestId('company-watching').textContent).toBe('Careers page');

    fireEvent.click(screen.getByRole('button', { name: 'Open page' }));
    await waitFor(() => expect(b.callsOf('watchlist.openPage')).toEqual([{ companyId: 9 }]));

    fireEvent.click(screen.getByRole('button', { name: 'Edit link' }));
    const field = within(dialog).getByLabelText('Careers page or job-board link');
    fireEvent.change(field, { target: { value: 'not a link' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save link' }));
    expect(await within(dialog).findByText(/Paste a full link/)).toBeTruthy();
    expect(b.callsOf('watchlist.update')).toEqual([]);

    fireEvent.change(field, { target: { value: 'https://boards.greenhouse.io/junkco' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save link' }));
    await waitFor(() => expect(b.callsOf('watchlist.update')).toEqual([{ companyId: 9, careersUrl: 'https://boards.greenhouse.io/junkco' }]));
    await waitFor(() => expect(within(screen.getByTestId('company-dialog')).getByTestId('company-watching').textContent).toBe('Greenhouse board'));
    expect(screen.getByText('Link saved. Rozgar reads its Greenhouse job board.')).toBeTruthy();
    await expectNoAxeViolations();
  });

  it('company dialog: main refusal shows as the field error', async () => {
    const acme = entry({ id: 3, name: 'Acme' });
    renderApp({
      'watchlist.list': () => listResult([acme]),
      'watchlist.update': () => Promise.reject(ipcError('FAILED', 'Another company on the watchlist already uses that job board.')),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Acme' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit link' }));
    fireEvent.change(screen.getByLabelText('Careers page or job-board link'), { target: { value: 'https://jobs.lever.co/taken' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save link' }));
    expect(await screen.findByText('Another company on the watchlist already uses that job board.')).toBeTruthy();
  });

  it('Use job board: shown with a suggestion; sends acceptSuggestion', async () => {
    let current = entry({ id: 4, name: 'Embed Co', suggestedBoard: { atsType: 'greenhouse', boardSlug: 'embedco' } });
    const b = renderApp({
      'watchlist.list': () => listResult([current]),
      'watchlist.acceptSuggestion': () => (current = { ...current, watchMode: 'board', atsType: 'greenhouse', boardSlug: 'embedco', suggestedBoard: null }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Embed Co' }));
    expect(screen.getByTestId('company-suggestion').textContent).toContain('This page embeds a Greenhouse board, so Rozgar can read its jobs directly.');
    fireEvent.click(screen.getByRole('button', { name: 'Use job board' }));
    await waitFor(() => expect(b.callsOf('watchlist.acceptSuggestion')).toEqual([{ companyId: 4 }]));
    await waitFor(() => expect(screen.queryByTestId('company-suggestion')).toBeNull());
    expect(screen.getByTestId('company-watching').textContent).toBe('Greenhouse board');
  });
});

describe('remove from the watchlist', () => {
  it('row action: asks first, Cancel sends nothing, Remove sends the id and drops the row', async () => {
    let rows = [entry({ id: 7, name: 'Gone Co' }), entry({ id: 8, name: 'Stay Co' })];
    const b = renderApp({
      'watchlist.list': () => listResult(rows),
      'watchlist.remove': (input) => {
        rows = rows.filter((r) => !input.companyIds.includes(r.id));
        return { removed: 1 };
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Gone Co from the watchlist' }));
    expect(screen.getByTestId('remove-confirm-text').textContent).toContain('Jobs you already applied to stay');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(b.callsOf('watchlist.remove')).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Remove Gone Co from the watchlist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(b.callsOf('watchlist.remove')).toEqual([{ companyIds: [7] }]));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Gone Co' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Stay Co' })).toBeTruthy();
    expect(await screen.findByText('Gone Co was removed from the watchlist.')).toBeTruthy();
  });

  it('company dialog: Remove from watchlist confirms, removes and closes the dialog', async () => {
    let rows = [entry({ id: 9, name: 'Dialog Co' })];
    const b = renderApp({
      'watchlist.list': () => listResult(rows),
      'watchlist.remove': () => {
        rows = [];
        return { removed: 1 };
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Dialog Co' }));
    fireEvent.click(screen.getByTestId('company-dialog-remove'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(b.callsOf('watchlist.remove')).toEqual([{ companyIds: [9] }]));
    await waitFor(() => expect(screen.queryByTestId('company-dialog')).toBeNull());
  });

  it('a refused removal shows the error and keeps the row', async () => {
    renderApp({
      'watchlist.list': () => listResult([entry({ id: 5, name: 'Stuck Co' })]),
      'watchlist.remove': () => {
        throw ipcError('FAILED', 'That company could not be removed.');
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Stuck Co from the watchlist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('That company could not be removed.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stuck Co' })).toBeTruthy();
  });
});

describe('import preview', () => {
  it('shows the counts, sends ticked review rows as ids and include-off; refreshes the table', async () => {
    let imported = false;
    const b = renderApp({
      'watchlist.list': () => listResult(imported ? [entry({ name: 'Imported Co' })] : []),
      'watchlist.importPick': () => preview(),
      'watchlist.importCommit': () => {
        imported = true;
        return { batchId: 3, added: 80, merged: 4, skipped: 2, off: 0 };
      },
    });
    await screen.findByText('No companies on your watchlist yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Import companies…' }));
    const dialog = await screen.findByTestId('import-preview');
    expect(dialog.textContent).toContain('companies.xlsx: 120 rows, 96 distinct links. Sheets read: All, Not Verified (page unreachable).');
    const counts = within(dialog).getByTestId('import-counts');
    expect(counts.textContent).toContain('Job boards Rozgar will read23Greenhouse 12 · Ashby 3 · Workable 1 · Workday 7');
    expect(counts.textContent).toContain('Careers pages Rozgar will watch for changes61');
    expect(counts.textContent).toContain('Already in Rozgar (will be updated)4');
    expect(counts.textContent).toContain('Duplicates merged9');

    const review = within(dialog).getByTestId('import-review');
    expect(review.textContent).toContain('Needs your review: 3');
    const junk = within(review).getByTestId('review-group-not_a_careers_page');
    expect(junk.textContent).toContain('does not look like a careers page');
    const shared = within(review).getByTestId('review-group-shared_link');
    fireEvent.click(within(junk).getByRole('checkbox', { name: 'Include Review Co 12 anyway' }));
    fireEvent.click(within(shared).getByRole('checkbox', { name: /^Include all 1/ }));
    expect(within(dialog).getByTestId('import-off').textContent).toContain('Not verified (off): 2');
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Turn these on too' }));
    await expectNoAxeViolations();

    fireEvent.click(screen.getByTestId('import-commit'));
    await waitFor(() => expect(b.callsOf('watchlist.importCommit')).toEqual([{ token: 'tok_0123456789abcdef', includeRowIds: [11, 12], includeOff: true }]));
    expect(await screen.findByText('Import done: 80 added, 4 updated, 2 skipped.')).toBeTruthy();
    await screen.findByText('Imported Co');
    expect(screen.queryByTestId('import-preview')).toBeNull();
  });

  it('nothing ticked by default; include-off defaults off; select-all toggles a whole reason', async () => {
    const rows = [reviewRow(1), reviewRow(2), reviewRow(3, { reason: 'no_link', url: null })];
    const b = renderApp({
      'watchlist.list': () => listResult([]),
      'watchlist.importPick': () => preview({ reviewRows: rows, counts: { ...preview().counts, needsReview: 3 } }),
      'watchlist.importCommit': () => ({ batchId: 1, added: 1, merged: 0, skipped: 3, off: 2 }),
    });
    await screen.findByText('No companies on your watchlist yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Import companies…' }));
    const group = await screen.findByTestId('review-group-not_a_careers_page');
    const all = within(group).getByRole('checkbox', { name: /^Include all 2/ });
    fireEvent.click(all);
    expect(within(group).getAllByRole('checkbox').every((c) => (c as HTMLInputElement).checked)).toBe(true);
    fireEvent.click(all);
    expect(within(group).getAllByRole('checkbox').some((c) => (c as HTMLInputElement).checked)).toBe(false);
    expect(screen.getByTestId('review-group-no_link').textContent).toContain('No link');
    fireEvent.click(screen.getByTestId('import-commit'));
    await waitFor(() => expect(b.callsOf('watchlist.importCommit')).toEqual([{ token: 'tok_0123456789abcdef', includeRowIds: [], includeOff: false }]));
    expect(await screen.findByText('Import done: 1 added, 0 updated, 3 skipped, 2 added switched off.')).toBeTruthy();
  });

  it('2,000 review rows: only a window is rendered; scrolling shows later rows', async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => reviewRow(i));
    renderApp({
      'watchlist.list': () => listResult([]),
      'watchlist.importPick': () => preview({ reviewRows: rows, counts: { ...preview().counts, needsReview: 2400 } }),
    });
    await screen.findByText('No companies on your watchlist yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Import companies…' }));
    const group = await screen.findByTestId('review-group-not_a_careers_page');
    expect(group.textContent).toContain('(2000)');
    expect(screen.getByTestId('import-review').textContent).toContain('Only the first 2000 are listed; the other 400 are left out.');
    const boxes = within(group).getAllByRole('checkbox');
    expect(boxes.length).toBeLessThan(40);
    const list = within(group).getByRole('group', { name: /^Rows:/ });
    list.scrollTop = 34 * 1500;
    fireEvent.scroll(list);
    expect(await within(group).findByRole('checkbox', { name: 'Include Review Co 1500 anyway' })).toBeTruthy();
    expect(within(group).queryByRole('checkbox', { name: 'Include Review Co 0 anyway' })).toBeNull();
    // Select-all still covers every row, rendered or not.
    fireEvent.click(within(group).getByRole('checkbox', { name: /^Include all 2000/ }));
    expect(within(group).getByRole<HTMLInputElement>('checkbox', { name: 'Include Review Co 1500 anyway' }).checked).toBe(true);
  });

  it('cancel discards the preview; a cancelled pick shows nothing; a refused file shows main’s message', async () => {
    let mode: 'preview' | 'cancel' | 'fail' = 'preview';
    const b = renderApp({
      'watchlist.list': () => listResult([]),
      'watchlist.importPick': () =>
        mode === 'preview' ? preview() : mode === 'cancel' ? { cancelled: true as const } : Promise.reject(ipcError('FAILED', 'That file is larger than 25 MB.')),
    });
    await screen.findByText('No companies on your watchlist yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Import companies…' }));
    await screen.findByTestId('import-preview');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('import-preview')).toBeNull());
    expect(b.callsOf('watchlist.importCommit')).toEqual([]);
    mode = 'cancel';
    fireEvent.click(screen.getByRole('button', { name: 'Import companies…' }));
    await waitFor(() => expect(b.callsOf('watchlist.importPick')).toHaveLength(2));
    expect(screen.queryByTestId('import-preview')).toBeNull();
    mode = 'fail';
    fireEvent.click(screen.getByRole('button', { name: 'Import companies…' }));
    expect(await screen.findByText('The file was not read. That file is larger than 25 MB.')).toBeTruthy();
  });
});

describe('alerts', () => {
  it('renders lines as plain text only (HTML stays text), at most 10, with company, place and time', async () => {
    const hostile = '<img src=x onerror="window.__pwned=1"><b>Senior Developer</b>';
    const lines = [hostile, ...Array.from({ length: 11 }, (_, i) => `Line ${i}`)];
    renderApp({
      'watchlist.list': () => listResult([entry({ id: 7, name: 'Acme Robotics' })]),
      'watchlist.alertsList': () => ({ alerts: [alert({ id: 5, lines, companyName: '<script>alert(1)</script> Co' })], nextCursor: null }),
    });
    const card = await screen.findByTestId('watch-alert');
    expect(card.querySelector('img, b, script')).toBeNull();
    expect(within(card).getByText(hostile)).toBeTruthy();
    expect(within(card).getByText('<script>alert(1)</script> Co')).toBeTruthy();
    expect(card.querySelectorAll('.wl-alert-lines li')).toHaveLength(10);
    expect(card.textContent).toContain('British Columbia · Vancouver');
    expect(card.textContent).toContain('Careers page changed · 2 hours ago');
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    await expectNoAxeViolations();
  });

  it('open careers page goes through watchlist.openPage with the company id only', async () => {
    const b = renderApp({
      'watchlist.list': () => listResult([entry()]),
      'watchlist.alertsList': () => ({ alerts: [alert({ id: 5, companyId: 42 })], nextCursor: null }),
      'watchlist.openPage': () => ({ opened: false }),
    });
    fireEvent.click(await screen.findByRole('button', { name: /Open careers page of Acme Robotics/ }));
    await waitFor(() => expect(b.callsOf('watchlist.openPage')).toEqual([{ companyId: 42 }]));
    expect(await screen.findByText('The page was not opened.')).toBeTruthy();
    expect(b.callsOf('app.openExternal')).toEqual([]);
  });

  it('dismiss all, then show dismissed brings them back marked Dismissed', async () => {
    const alerts = [alert({ id: 1 }), alert({ id: 2, companyName: 'Beta Corp' })];
    const b = renderApp({
      'watchlist.list': () => listResult([entry()]),
      'watchlist.alertsList': (q: IpcInput<'watchlist.alertsList'>): IpcOutput<'watchlist.alertsList'> => ({
        alerts: alerts.filter((a) => q?.includeDismissed || a.dismissedAt === null).map((a) => ({ ...a })),
        nextCursor: null,
      }),
      'watchlist.alertsDismiss': () => {
        for (const a of alerts) a.dismissedAt = '2026-12-08T10:00:00.000Z';
        return { dismissed: 2 };
      },
    });
    expect(await screen.findAllByTestId('watch-alert')).toHaveLength(2);
    fireEvent.click(screen.getByTestId('alerts-dismiss-all'));
    await waitFor(() => expect(b.callsOf('watchlist.alertsDismiss')).toEqual([{ all: true }]));
    await waitFor(() => expect(screen.queryAllByTestId('watch-alert')).toHaveLength(0));
    expect(screen.getByText('Dismissed 2 alerts.')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show dismissed' }));
    const cards = await screen.findAllByTestId('watch-alert');
    expect(cards).toHaveLength(2);
    expect(within(cards[0]!).getByText('Dismissed')).toBeTruthy();
    expect(within(cards[0]!).queryByRole('button', { name: /Dismiss alert/ })).toBeNull();
    expect(b.callsOf('watchlist.alertsList').at(-1)).toEqual({ includeDismissed: true });
  });

  it('more alerts load with the cursor', async () => {
    const b = renderApp({
      'watchlist.list': () => listResult([entry()]),
      'watchlist.alertsList': (q) =>
        q?.cursor === 'a:1' ? { alerts: [alert({ id: 2, companyName: 'Second Co' })], nextCursor: null } : { alerts: [alert({ id: 1 })], nextCursor: 'a:1' },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Show more alerts' }));
    expect(await screen.findByText('Second Co')).toBeTruthy();
    expect(b.callsOf('watchlist.alertsList').at(-1)).toEqual({ includeDismissed: false, cursor: 'a:1' });
    expect(screen.queryByRole('button', { name: 'Show more alerts' })).toBeNull();
  });
});

describe('settings → watchlist', () => {
  function settingsView(): SettingsView {
    const settings: Settings = SettingsSchema.parse({});
    return {
      settings,
      status: {
        secretsConfigured: Object.fromEntries(SECRET_NAMES.map((n) => [n, false])) as SettingsView['status']['secretsConfigured'],
        gmail: { connected: false, email: null },
        secretsLastUsed: Object.fromEntries(SECRET_NAMES.map((n) => [n, null])) as SettingsView['status']['secretsLastUsed'],
        tracker: { lastSyncedAt: null },
      },
    };
  }

  it('switch, interval, keyword chips (add, reject, remove), save sends the watchlist section; check now', async () => {
    let view = settingsView();
    let started = true;
    const b = renderApp(
      {
        'settings.get': () => view,
        'settings.set': (patch) => {
          view = { ...view, settings: { ...view.settings, ...patch } as Settings };
          return view.settings;
        },
        'watchlist.checkNow': () => {
          const r = { started };
          started = false;
          return r;
        },
      },
      { id: 'settings', params: { section: 'watchlist' } },
    );
    const panel = await screen.findByTestId('settings-watchlist');
    expect(within(panel).getByRole('checkbox', { name: /Check careers pages/ })).toHaveProperty('checked', true);
    expect(within(panel).getByLabelText<HTMLSelectElement>('How often').value).toBe('24');
    expect(within(panel).getAllByRole('option').map((o) => o.textContent)).toEqual(['Every 12 hours', 'Daily', 'Every 2 days', 'Weekly']);
    await expectNoAxeViolations();

    fireEvent.change(within(panel).getByLabelText('How often'), { target: { value: '168' } });
    const input = within(panel).getByLabelText('New keyword');
    fireEvent.change(input, { target: { value: 'Kotlin' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Add' }));
    fireEvent.change(input, { target: { value: 'kotlin' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Add' }));
    expect(await within(panel).findByText('That keyword is already in the list.')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'Elixir' } });
    fireEvent.submit(input.closest('form')!);
    fireEvent.change(input, { target: { value: 'Haskell' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Add' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Remove keyword Elixir' }));
    expect(within(within(panel).getByRole('list', { name: 'Extra keywords' })).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['Kotlin', 'Haskell']);
    expect(screen.getByRole('tab', { name: /^Watchlist\s*\(not saved\)$/ })).toBeTruthy();

    fireEvent.click(within(panel).getByRole('checkbox', { name: /Check careers pages/ }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(b.callsOf('settings.set')).toEqual([{ watchlist: { pageChecksEnabled: false, pageCheckIntervalHours: 168, extraKeywords: ['Kotlin', 'Haskell'] } }]),
    );
    expect(await screen.findByText('Watchlist settings saved.')).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Check now' }).hasAttribute('disabled')).toBe(true);

    fireEvent.click(within(panel).getByRole('checkbox', { name: /Check careers pages/ }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Check now' }));
    await waitFor(() => expect(b.callsOf('watchlist.checkNow')).toEqual([{}]));
    expect(await screen.findByText(/checking the careers pages now/)).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Check now' }));
    expect(await screen.findByText('A check is already running.')).toBeTruthy();
  });

  it('a saved interval outside the choices is kept as its own option; check now before M5-3 explains itself', async () => {
    const view = settingsView();
    view.settings = { ...view.settings, watchlist: { ...view.settings.watchlist, pageCheckIntervalHours: 36 } };
    renderApp({ 'settings.get': () => view }, { id: 'settings', params: { section: 'watchlist' } });
    const panel = await screen.findByTestId('settings-watchlist');
    expect(within(panel).getByLabelText<HTMLSelectElement>('How often').value).toBe('36');
    expect(within(panel).getByRole('option', { name: 'Every 36 hours' })).toBeTruthy();
    act(() => {
      fireEvent.click(within(panel).getByRole('button', { name: 'Check now' }));
    });
    expect(await screen.findByText(/The check did not start\. This feature is not available in this version of Rozgar yet\./)).toBeTruthy();
  });
});

describe('watcher notice', () => {
  it('a watchlist_alerts: notice links to the Watchlist; other notices get no such link', async () => {
    renderApp(
      {
        'app.notices': () => [
          { id: 'watchlist_alerts:2026-12-08T10:00:00.000Z', kind: 'info', message: '2 careers pages have new tech mentions.', at: '2026-12-08T10:00:00.000Z' },
          { id: 'n2', kind: 'tracker_numbers', message: 'Tracker.xlsx was saved as .numbers.', at: '2026-12-08T10:01:00.000Z' },
        ],
        'watchlist.list': () => listResult([]),
      },
      { id: 'review' },
    );
    const bar = await screen.findByRole('region', { name: 'Notices' });
    expect(within(bar).getAllByRole('button', { name: 'Open the Watchlist' })).toHaveLength(1);
    fireEvent.click(within(bar).getByRole('button', { name: 'Open the Watchlist' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Watchlist' })).toBeTruthy();
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Notices' })).queryByRole('button', { name: 'Open the Watchlist' })).toBeNull());
  });
});
