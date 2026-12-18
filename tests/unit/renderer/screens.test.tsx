// @vitest-environment jsdom
/**
 * M3-1 screens through the real shell with a fake bridge: navigation + focus, notice bar, review
 * queue (filters, keyboard selection, skip, prepare, open posting, discovery), applications list
 * (groups, "Did you submit?", approval / closed badges), keyboard and axe checks.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/renderer/src/App';
import { useNavigationGuard } from '../../../src/renderer/src/ui';
import { ROUTES } from '../../../src/renderer/src/routes';
import type { JobFilter } from '../../../src/shared/contracts';
import { appItem, baseHandlers, expectNoAxeViolations, IDLE_STATUS, installBridge, item, type Handlers } from './helpers';

const renderApp = (handlers: Handlers, initial?: Parameters<typeof App>[0]['initial']) => {
  const bridge = installBridge({ ...baseHandlers(), ...handlers });
  render(<App initial={initial} />);
  return bridge;
};

describe('shell', () => {
  it('nav lists the six screens (M5-4: Watchlist after Review); navigating moves focus to the screen title', async () => {
    renderApp({});
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getAllByRole('button').map((b) => b.textContent)).toEqual(['Review', 'Watchlist', 'Applications', 'Content', 'Profile', 'Settings']);
    expect(within(nav).getByRole('button', { name: 'Review' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(within(nav).getByRole('button', { name: 'Settings' }));
    const h2 = await screen.findByRole('heading', { level: 2, name: 'Settings' });
    expect(document.activeElement).toBe(h2);
    expect(within(nav).getByRole('button', { name: 'Settings' }).getAttribute('aria-current')).toBe('page');
  });

  it('Ctrl/Cmd + number jumps to a top-level screen', async () => {
    renderApp({});
    const mac = /Mac/i.test(navigator.platform);
    fireEvent.keyDown(window, { key: '2', ctrlKey: !mac, metaKey: mac });
    expect(await screen.findByRole('heading', { level: 2, name: 'Applications' })).toBe(document.activeElement);
  });

  it('notice bar shows app.notices, dismisses, and links Gmail access through app.openExternal', async () => {
    const b = renderApp({
      'app.notices': () => [
        { id: 'n1', kind: 'gmail_not_revoked', message: 'Google did not confirm the revoke.', at: '2026-11-17T10:00:00.000Z' },
        { id: 'n2', kind: 'tracker_numbers', message: 'Tracker.xlsx was saved as .numbers.', at: '2026-11-17T10:01:00.000Z' },
      ],
      'app.openExternal': () => ({ opened: true }),
    });
    const bar = await screen.findByRole('region', { name: 'Notices' });
    expect(within(bar).getAllByRole('listitem')).toHaveLength(2);
    fireEvent.click(within(bar).getByRole('button', { name: 'Open Google account access' }));
    await waitFor(() => expect(b.callsOf('app.openExternal')).toEqual([{ url: 'https://myaccount.google.com/connections' }]));
    fireEvent.click(within(bar).getByRole('button', { name: /Dismiss notice: Tracker/ }));
    await waitFor(() => expect(within(bar).getAllByRole('listitem')).toHaveLength(1));
    expect(b.callsOf('app.dismissNotice')).toEqual([{ id: 'n2' }]);
    await expectNoAxeViolations();
  });

  it('a navigation guard asks before leaving', async () => {
    function Dirty() {
      useNavigationGuard(true, 'Unsaved profile.');
      return <h2 id="screen-title">Dirty</h2>;
    }
    installBridge(baseHandlers());
    render(<App routes={{ ...ROUTES, profile: { ...ROUTES.profile, render: () => <Dirty /> } }} initial={{ id: 'profile' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(await screen.findByText('Unsaved profile.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stay on this screen', hidden: true }));
    expect(screen.getByText('Dirty')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Leave and discard changes', hidden: true }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Review queue' })).toBeTruthy();
  });
});

describe('review queue', () => {
  const items = [
    item({ id: 1, title: 'Frontend Developer', companyName: 'Hootsuite', description: '&lt;p&gt;Ship &lt;b&gt;React&lt;/b&gt;&lt;/p&gt;&lt;script&gt;bad()&lt;/script&gt;' }, 91),
    item({ id: 2, title: 'Data Analyst', companyName: 'Geotab', lang: 'fr' }, 64),
    item({ id: 3, title: 'QA Analyst', companyName: 'Contoso' }, null),
  ];

  it('lists jobs, shows the first in detail as text only, and passes axe', async () => {
    renderApp({ 'jobs.list': () => ({ items, total: 3 }) });
    const table = await screen.findByTestId('job-table');
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    const detail = screen.getByTestId('job-detail');
    expect(within(detail).getByRole('heading', { level: 3 }).textContent).toBe('Frontend Developer');
    const desc = screen.getByTestId('job-description');
    expect(desc.textContent).toBe('Ship React');
    expect([...desc.querySelectorAll('*')].every((el) => el.tagName === 'P')).toBe(true);
    expect(within(detail).getByText('Kubernetes')).toBeTruthy();
    expect(within(detail).getByText('Not in your resume:', { exact: false })).toBeTruthy();
    await expectNoAxeViolations();
  });

  it('keyboard: arrow keys move the selection; French flag shown', async () => {
    renderApp({ 'jobs.list': () => ({ items, total: 3 }) });
    const first = await screen.findByRole('button', { name: /Frontend Developer\s*at\s*Hootsuite/ });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toMatch(/Data Analyst\s*at\s*Geotab/);
    const detail = screen.getByTestId('job-detail');
    expect(within(detail).getByRole('heading', { level: 3 }).textContent).toBe('Data Analyst');
    expect(within(detail).getByText('French posting')).toBeTruthy();
  });

  it('filters reach jobs.list; the default view is the queue', async () => {
    const b = renderApp({ 'jobs.list': () => ({ items, total: 3 }) });
    await screen.findByTestId('job-table');
    expect((b.callsOf('jobs.list').at(-1) as JobFilter).reviewStates).toEqual(['queued']);
    // Tech only: there is no role family filter.
    expect(screen.queryByLabelText('Role family')).toBeNull();
    fireEvent.change(screen.getByLabelText('Minimum match'), { target: { value: '70' } });
    await waitFor(() => expect(b.callsOf('jobs.list').at(-1)).toMatchObject({ minScore: 70 }));
    expect(b.callsOf('jobs.list').at(-1)).not.toHaveProperty('roleFamilies');
    fireEvent.click(screen.getByRole('button', { name: /More filters/ }));
    fireEvent.click(screen.getByLabelText('Remote in Canada only'));
    fireEvent.click(screen.getByLabelText('Include French postings'));
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'closed' } });
    await waitFor(() => expect(b.callsOf('jobs.list').at(-1)).toMatchObject({ remote: ['remote_ca'], languages: ['en', 'unknown', 'fr'], reviewStates: ['closed'] }));
  });

  it('skip removes the job, selects the next and says so', async () => {
    const b = renderApp({ 'jobs.list': () => ({ items, total: 3 }), 'jobs.skip': () => ({ ok: true }) });
    await screen.findByTestId('job-table');
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(3));
    expect(b.callsOf('jobs.skip')).toEqual([{ id: 1 }]);
    expect(within(screen.getByTestId('job-detail')).getByRole('heading', { level: 3 }).textContent).toBe('Data Analyst');
    expect(await screen.findByText('Skipped Frontend Developer at Hootsuite.')).toBeTruthy();
    expect(screen.getByTestId('queue-count').textContent).toContain('2 jobs');
  });

  it('a failed skip keeps the job and shows main’s message', async () => {
    renderApp({ 'jobs.list': () => ({ items, total: 3 }), 'jobs.skip': () => Promise.reject(new Error('RozgarIpcError:FAILED:The database is busy.')) });
    await screen.findByTestId('job-table');
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(await screen.findByText('The database is busy.')).toBeTruthy();
    expect(screen.getAllByRole('row')).toHaveLength(4);
  });

  it('skipped view: Remove clears one job; Remove all skipped asks first, then clears them all', async () => {
    const skipped = items.map((i) => ({ ...i, job: { ...i.job, reviewState: 'skipped' as const } }));
    let left = skipped;
    const b = renderApp({
      'jobs.list': (f) => (f.reviewStates?.includes('skipped') ? { items: left, total: left.length } : { items: [], total: 0 }),
      'jobs.remove': () => ({ ok: true }),
      'jobs.removeSkipped': () => {
        const removed = left.length;
        left = [];
        return { removed };
      },
    });
    fireEvent.change(await screen.findByLabelText('Show'), { target: { value: 'skipped' } });
    await screen.findByTestId('job-table');
    // A skipped job offers Remove in place of Skip.
    expect(within(screen.getByTestId('job-detail')).queryByRole('button', { name: 'Skip' })).toBeNull();
    fireEvent.click(screen.getByTestId('job-remove'));
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(3));
    expect(b.callsOf('jobs.remove')).toEqual([{ id: 1 }]);
    expect(await screen.findByText('Removed Frontend Developer at Hootsuite.')).toBeTruthy();

    fireEvent.click(screen.getByTestId('remove-all-skipped'));
    await screen.findByTestId('remove-skipped-confirm-text');
    expect(b.callsOf('jobs.removeSkipped')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Remove all', hidden: true }));
    expect(await screen.findByText('Removed 3 skipped jobs.')).toBeTruthy();
    expect(b.callsOf('jobs.removeSkipped')).toHaveLength(1);
    expect(await screen.findByText('No skipped jobs.')).toBeTruthy();
  });

  it('prepare opens the application screen with the jobId; open posting goes through app.openExternal', async () => {
    const b = renderApp({ 'jobs.list': () => ({ items, total: 3 }), 'app.openExternal': () => ({ opened: true }) });
    await screen.findByTestId('job-table');
    fireEvent.click(screen.getByRole('button', { name: 'Open posting' }));
    await waitFor(() => expect(b.callsOf('app.openExternal')).toEqual([{ url: items[0]!.job.url }]));
    fireEvent.click(screen.getByRole('button', { name: 'Prepare application' }));
    // M3-2: the application screen starts preparing that job (no stored draft for it).
    await screen.findByTestId('application-screen');
    await waitFor(() => expect(b.callsOf('applications.prepare')).toEqual([{ jobId: 1 }]));
    expect(screen.getByRole('button', { name: 'Applications' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Review queue' })).toBeTruthy();
  });

  it('empty queue explains what to do; Run now starts discovery and shows progress', async () => {
    let state: 'idle' | 'running' = 'idle';
    const b = renderApp({
      'discovery.runNow': () => {
        state = 'running';
        return { started: true, runId: 'r1' };
      },
      'discovery.status': () =>
        state === 'running' ? { ...IDLE_STATUS, state: 'running', runId: 'r1', progress: { sourcesDone: 1, sourcesTotal: 3, jobsFound: 12, jobsNew: 4 } } : IDLE_STATUS,
    });
    expect(await screen.findByText('Nothing to review right now.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Run discovery now' }));
    expect(await screen.findByText(/1 of 3 done, 12 postings found,\s*4 new/)).toBeTruthy();
    expect(b.callsOf('discovery.runNow')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Discovery running' })).toHaveProperty('disabled', true);
  });

  it('a load error offers a retry', async () => {
    let fail = true;
    renderApp({
      'jobs.list': () => {
        if (fail) throw new Error('RozgarIpcError:INTERNAL:stack');
        return { items, total: 3 };
      },
    });
    expect(await screen.findByText('The queue did not load')).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('job-table')).toBeTruthy();
  });
});

describe('applications list', () => {
  const list = [
    appItem(1, { status: 'prepared', revision: 2, approvedRevision: null }, 'Frontend Developer', 'Hootsuite'),
    appItem(2, { status: 'filled' }, 'QA Analyst', 'Contoso'),
    appItem(3, { status: 'Applied', appliedAt: '2026-11-13T10:00:00.000Z', trackerRowId: 'RZ-3' }, 'Analyst', 'Geotab'),
    appItem(4, { status: 'Interview', trackerRowId: 'RZ-4' }, 'Designer', 'Shopify'),
    appItem(5, { status: 'prepared', revision: 1, approvedRevision: 1 }, 'Support', 'Wave'),
  ];

  it('groups by status with tracker ids, approval and closed badges', async () => {
    renderApp({
      'applications.list': () => list,
      'jobs.list': (f) => ({ items: (f).reviewStates?.includes('closed') ? [item({ id: 1004, reviewState: 'closed' })] : [], total: 0 }),
    }, { id: 'applications' });
    await screen.findByTestId('group-prepared');
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual(['Filled, not submitted1 application', 'Prepared2 applications', 'Applied1 application', 'Interview1 application']);
    const prepared = screen.getByTestId('group-prepared');
    expect(within(prepared).getByText('Awaiting your approval')).toBeTruthy();
    expect(within(prepared).getByText('Approved')).toBeTruthy();
    expect(within(screen.getByTestId('group-Interview')).getByText('RZ-4')).toBeTruthy();
    expect(await within(screen.getByTestId('group-Interview')).findByText('Posting may be closed')).toBeTruthy();
    await expectNoAxeViolations();
  });

  it('Open goes to the application screen with both ids', async () => {
    const b = renderApp({ 'applications.list': () => list }, { id: 'applications' });
    fireEvent.click(await screen.findByRole('button', { name: 'Open QA Analyst at Contoso' }));
    // M3-2: the application screen opens the stored draft.
    await screen.findByTestId('application-screen');
    await waitFor(() => expect(b.callsOf('applications.get')).toEqual([{ applicationId: 2 }]));
  });

  it('"Did you submit?": Yes marks applied, No dismisses', async () => {
    let pending = [
      { applicationId: 2, reason: 'page_closed' as const, at: '2026-11-17T10:00:00.000Z' },
      { applicationId: 1, reason: 'timeout' as const, at: '2026-11-17T10:00:00.000Z' },
    ];
    const markApplied = vi.fn((input: { id: number }) => {
      pending = pending.filter((p) => p.applicationId !== input.id);
      return { ...list[1]!.application, status: 'Applied' as const, trackerRowId: 'RZ-2' };
    });
    const b = renderApp({
      'applications.list': () => list,
      'applications.pendingConfirmations': () => pending,
      'applications.markApplied': markApplied,
      'applications.dismissConfirmation': (i) => {
        pending = pending.filter((p) => p.applicationId !== i.applicationId);
        return { ok: true };
      },
    }, { id: 'applications' });
    const prompt = await screen.findByTestId('pending-confirmations');
    expect(within(prompt).getByText('QA Analyst at Contoso')).toBeTruthy();
    expect(within(prompt).getByText(/tab was closed/)).toBeTruthy();
    // Sidebar count.
    expect(within(screen.getByRole('navigation')).getByText('waiting for your answer', { exact: false })).toBeTruthy();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Yes, I submitted QA Analyst at Contoso' }));
    await waitFor(() => expect(markApplied).toHaveBeenCalledWith({ id: 2 }));
    expect(await screen.findByText(/Marked as applied: QA Analyst at Contoso\. Tracker row RZ-2\./)).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'No, I did not submit Frontend Developer at Hootsuite' }));
    await waitFor(() => expect(b.callsOf('applications.dismissConfirmation')).toEqual([{ applicationId: 1 }]));
    await waitFor(() => expect(screen.queryByTestId('pending-confirmations')).toBeNull());
  });

  it('Delete is offered only before submission and asks for confirmation', async () => {
    let current = list;
    const b = renderApp({
      'applications.list': () => current,
      'applications.delete': (i) => {
        current = current.filter((x) => x.application.id !== i.applicationId);
        return { ok: true };
      },
    }, { id: 'applications' });
    await screen.findByTestId('group-prepared');
    expect(screen.getByRole('button', { name: 'Delete Frontend Developer at Hootsuite' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete QA Analyst at Contoso' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete Analyst at Geotab' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete Designer at Shopify' })).toBeNull();
    // Cancel keeps it.
    fireEvent.click(screen.getByRole('button', { name: 'Delete Frontend Developer at Hootsuite' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Frontend Developer at Hootsuite')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(b.callsOf('applications.delete')).toEqual([]);
    // Confirm deletes it.
    fireEvent.click(screen.getByRole('button', { name: 'Delete Frontend Developer at Hootsuite' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete application' }));
    await waitFor(() => expect(b.callsOf('applications.delete')).toEqual([{ applicationId: 1 }]));
    expect(await screen.findByText(/Deleted the application for Frontend Developer at Hootsuite/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete Frontend Developer at Hootsuite' })).toBeNull());
  });

  it('empty list points to the review queue', async () => {
    renderApp({}, { id: 'applications' });
    fireEvent.click(await screen.findByRole('button', { name: 'Go to the review queue' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Review queue' })).toBeTruthy();
    await act(() => Promise.resolve());
  });
});
