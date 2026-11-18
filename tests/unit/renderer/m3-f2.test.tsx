// @vitest-environment jsdom
/**
 * Fixer M3-F2 (round 2) regression tests for Tester A's renderer findings that the tester's own
 * `it.fails` tests do not cover (those are converted in `testerA/review-and-lists.test.tsx`):
 *
 * - B3-A02: the setup counts job sources with problems once each and lists other problems apart;
 * - B3-A03: a setup link to a full screen shows "Back to setup", which reopens the same step;
 * - B3-A08: the notice bar re-reads right after a call that can raise a notice;
 * - B3-A09: the setup's motivation field says it goes into every cover letter, with a live preview;
 * - B3-A12: unsaved typing blocks the window unload and "Skip this step" asks first.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../../src/renderer/src/App';
import { STORAGE_KEY } from '../../../src/renderer/src/screens/onboarding/model';
import { runProblems } from '../../../src/renderer/src/screens/onboarding/steps';
import { call } from '../../../src/renderer/src/ui/ipc';
import { defaultSettings, SECRET_NAMES, type DiscoveryRunSummary, type Profile, type SecretName, type SettingsView } from '../../../src/shared/contracts';
import type { AppNotice } from '../../../src/shared/contracts/ipc';
import { ProfileSchema } from '../../../src/shared/contracts/application';
import { baseHandlers, expectNoAxeViolations, installBridge, type Handlers } from './helpers';

const RUN: DiscoveryRunSummary = {
  runId: 'r1',
  trigger: 'manual',
  state: 'succeeded',
  startedAt: '2026-11-17T10:00:00.000Z',
  finishedAt: '2026-11-17T10:01:00.000Z',
  jobsFound: 30,
  jobsNew: 30,
  perSource: [],
  errors: [
    ...['a', 'b', 'c', 'd', 'e'].map((b) => ({ component: 'greenhouse', message: `Board ${b} did not answer.` })),
    { component: 'lever', message: 'Board x did not answer.' },
    { component: 'lever', message: 'Board y did not answer.' },
    { component: 'scoring', message: 'Match scoring failed; new jobs will be scored on the next run.' },
  ],
};

function view(): SettingsView {
  const configured = Object.fromEntries(SECRET_NAMES.map((n) => [n, false])) as Record<SecretName, boolean>;
  return { settings: defaultSettings(), status: { secretsConfigured: configured, gmail: { connected: false, email: null }, secretsLastUsed: Object.fromEntries(SECRET_NAMES.map((n) => [n, null])) as Record<SecretName, string | null>, tracker: { lastSyncedAt: null } } };
}

function setupApp(step: string, over: Handlers = {}) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ current: step, skipped: [], completed: [], finished: false }));
  const profile: Profile = ProfileSchema.parse({});
  const bridge = installBridge({
    ...baseHandlers(),
    'settings.get': () => view(),
    'profile.get': () => profile,
    'content.list': () => [],
    'ai.ollamaStatus': () => ({ reachable: false, models: [] }),
    ...over,
  });
  render(<App initial={{ id: 'onboarding' }} />);
  return bridge;
}

beforeEach(() => localStorage.clear());

describe('B3-A02: setup run problems', () => {
  it('counts each job source once and lists the other problems on their own', () => {
    const p = runProblems(RUN);
    expect(p.sources).toEqual(['greenhouse', 'lever']);
    expect(p.other.map((e) => e.component)).toEqual(['scoring']);
  });

  it('the last step says "2 sources had a problem" (not 8) and names the scoring problem with a way to set up AI', async () => {
    setupApp('discovery', { 'discovery.history': () => [RUN] });
    const done = await screen.findByTestId('discovery-done');
    expect(done.textContent).toMatch(/2 sources had a problem \(Greenhouse, Lever\)/);
    expect(done.textContent).not.toMatch(/8 sources/);
    const list = within(screen.getByTestId('discovery-problems'));
    expect(list.getByText(/Match scoring failed/)).toBeTruthy();
    fireEvent.click(list.getByRole('button', { name: 'choose where AI runs' }));
    expect(await screen.findByTestId('step-ai')).toBeTruthy();
  });
});

describe('B3-A03: back to the setup', () => {
  it('leaving the setup shows "Back to setup" on the next screens; it reopens the same step and then disappears', async () => {
    setupApp('tracker');
    await screen.findByTestId('step-tracker');
    expect(screen.queryByTestId('return-bar')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Leave setup for now' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Review queue' })).toBeTruthy();
    expect(screen.getByTestId('return-bar').textContent).toMatch(/setup is not finished/);
    await expectNoAxeViolations();
    // Still offered after moving on through the sidebar.
    fireEvent.click(screen.getByRole('button', { name: /^Applications/ }));
    await screen.findByRole('heading', { level: 2, name: 'Applications' });
    fireEvent.click(within(screen.getByTestId('return-bar')).getByRole('button', { name: 'Back to setup' }));
    expect(await screen.findByTestId('step-tracker')).toBeTruthy();
    expect(screen.queryByTestId('return-bar')).toBeNull();
  });

  it('a screen opened normally has no return bar', async () => {
    installBridge(baseHandlers());
    render(<App initial={{ id: 'review' }} />);
    await screen.findByRole('heading', { level: 2, name: 'Review queue' });
    expect(screen.queryByTestId('return-bar')).toBeNull();
  });
});

describe('B3-A08: notices right after the action that raised them', () => {
  it('choosing a tracker folder re-reads app.notices at once (no 60 s wait, no focus needed)', async () => {
    let notices: AppNotice[] = [];
    installBridge({
      ...baseHandlers(),
      'app.notices': () => notices,
      'settings.chooseTrackerFolder': () => {
        notices = [{ id: 'n1', kind: 'tracker_cloud_folder', message: 'The tracker folder is inside Dropbox.', at: '2026-11-17T10:00:00.000Z' }];
        return { folder: '/Users/me/Dropbox/Jobs' };
      },
    });
    render(<App initial={{ id: 'review' }} />);
    await screen.findByRole('heading', { level: 2, name: 'Review queue' });
    expect(screen.queryByTestId('notice-bar')).toBeNull();
    await act(async () => {
      await call('settings.chooseTrackerFolder');
    });
    await waitFor(() => expect(screen.getByTestId('notice-bar').textContent).toContain('Dropbox'), { timeout: 1_000 });
  });
});

describe('B3-A09 and B3-A12: the setup\'s "Your details" step', () => {
  it('the motivation field says it goes into every cover letter, and the preview shows where', async () => {
    setupApp('profile');
    const field = await screen.findByRole('textbox', { name: /Cover-letter motivation paragraph/ });
    const hint = document.getElementById(field.getAttribute('aria-describedby')!.split(' ')[0]!)!.textContent ?? '';
    expect(hint).toMatch(/every cover letter/);
    expect(screen.queryByText(/What you want in your next job/)).toBeNull();
    expect(screen.getByTestId('motivation-preview-text').textContent).toMatch(/Your paragraph would go here/);
    fireEvent.change(field, { target: { value: 'I like building tools people rely on.' } });
    expect(screen.getByTestId('motivation-preview-text').textContent).toBe('I like building tools people rely on.');
    await expectNoAxeViolations();
  });

  it('typing then "Skip this step" asks first ("Stay" keeps the typing); closing the window is blocked while unsaved', async () => {
    setupApp('profile');
    await screen.findByTestId('step-profile');
    const unload = () => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(unload()).toBe(false);
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Jordan' } });
    expect(unload()).toBe(true);

    fireEvent.click(screen.getByTestId('setup-next'));
    const dlg = await screen.findByRole('alertdialog', { name: 'Leave this step without saving?', hidden: true });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Stay on this step', hidden: true }));
    expect(screen.getByTestId('step-profile')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('First name').value).toBe('Jordan');

    fireEvent.click(screen.getByTestId('setup-next'));
    fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Leave this step without saving?', hidden: true })).getByRole('button', { name: 'Leave and discard what I typed', hidden: true }));
    expect(await screen.findByTestId('step-ai')).toBeTruthy();
    expect(unload()).toBe(false);
  });

  it('without typing, "Skip this step" moves on at once', async () => {
    setupApp('profile');
    await screen.findByTestId('step-profile');
    fireEvent.click(screen.getByTestId('setup-next'));
    expect(await screen.findByTestId('step-ai')).toBeTruthy();
    expect(screen.queryByRole('alertdialog', { name: 'Leave this step without saving?', hidden: true })).toBeNull();
  });
});
