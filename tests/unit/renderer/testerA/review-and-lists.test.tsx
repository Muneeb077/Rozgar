// @vitest-environment jsdom
/**
 * Tester A (M3 round 1): renderer checks with a fake bridge for what the e2e fixtures cannot reach
 * (French postings) and for the open findings (`it.fails` with the bug id):
 *
 * - job detail flags: French, closed, apply-by-email, applied (Prepare / Skip disabled);
 * - B3-A01: the empty queue does not say that found postings could not be scored;
 * - B3-A05: queue titles have no full-text tooltip when the column cuts them;
 * - B3-A06: the Applications list does not re-read when the window regains focus.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../../../../src/renderer/src/App';
import { JobDetail } from '../../../../src/renderer/src/screens/review/JobDetail';
import { appItem, baseHandlers, installBridge, item, type Handlers } from '../helpers';

const renderApp = (handlers: Handlers, initial?: Parameters<typeof App>[0]['initial']) => {
  const bridge = installBridge({ ...baseHandlers(), ...handlers });
  render(<App initial={initial} />);
  return bridge;
};
const noop = () => undefined;

describe('job detail flags', () => {
  it('a French posting says so (with the reason), next to the closed badge', () => {
    render(<JobDetail item={item({ lang: 'fr', reviewState: 'closed' })} onPrepare={noop} onSkip={noop} onOpenPosting={noop} skipping={false} opening={false} />);
    const french = screen.getByText('French posting');
    expect(french.closest('[title]')?.getAttribute('title')).toMatch(/Rozgar writes English applications/);
    expect(screen.getByText('Posting may be closed')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Prepare application' }).disabled).toBe(false);
  });

  it('an email-only posting is marked; an applied job cannot be prepared or skipped again', () => {
    render(
      <JobDetail
        item={item({ applyEmail: 'jobs@example.ca', applyUrl: null, reviewState: 'applied' })}
        onPrepare={noop}
        onSkip={noop}
        onOpenPosting={noop}
        skipping={false}
        opening={false}
      />,
    );
    expect(screen.getByText('Apply by email')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Prepare application' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Skip' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Open posting' }).disabled).toBe(false);
  });
});

describe('open findings', () => {
  it('B3-A01: postings found but not scored (no AI) — the empty queue says so instead of "import your resume"', async () => {
    renderApp({
      'jobs.list': (f) => (f?.reviewStates?.includes('new') ? { items: [item({ reviewState: 'new' }, null)], total: 1 } : { items: [], total: 0 }),
      'discovery.history': () => [
        {
          runId: 'r1',
          trigger: 'manual',
          state: 'succeeded',
          startedAt: '2026-11-17T10:00:00.000Z',
          finishedAt: '2026-11-17T10:00:05.000Z',
          jobsFound: 1,
          jobsNew: 1,
          perSource: [],
          errors: [{ component: 'scoring', message: 'Match scoring failed; new jobs will be scored on the next run.' }],
        },
      ],
    });
    await screen.findByText('Nothing to review right now.');
    expect(screen.getByTestId('review-screen').textContent).toMatch(/not scored|could not be scored|scoring failed/i);
  });

  it('B3-A05: a job title in the queue offers its full text when the column cuts it (title attribute)', async () => {
    const long = item({ title: 'Senior Full-Stack Software Developer, Payments Platform (Remote)' });
    renderApp({ 'jobs.list': () => ({ items: [long], total: 1 }) });
    const table = await screen.findByTestId('job-table');
    const cell = table.querySelector('.cell-title')!;
    expect(cell.closest('[title]')?.getAttribute('title')).toBe(long.job.title);
  });

  it('B3-A06: the Applications list re-reads when the window regains focus (tracker statuses sync then)', async () => {
    let status: 'Applied' | 'Interview' = 'Applied';
    renderApp({ 'applications.list': () => [appItem(7, { status, appliedAt: '2026-11-16T10:00:00.000Z', trackerRowId: 'RZ-7' }, 'Developer', 'Contoso')] }, { id: 'applications' });
    await screen.findByTestId('group-Applied');
    status = 'Interview';
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(within(screen.getByTestId('group-Interview')).getByText('Developer')).toBeTruthy(), { timeout: 1_500 });
  });
});
