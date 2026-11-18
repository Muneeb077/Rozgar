// @vitest-environment jsdom
/**
 * M3 exit check, B3-X01: while the empty queue is still counting unscored postings, it shows the
 * generic "import your resume in Content first" hint (so Tester A's B3-A01 unit test is flaky: it
 * reads the text as soon as the title appears). Fixed by the orchestrator: loading state shows a spinner only.
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../../../../src/renderer/src/App';
import { baseHandlers, installBridge, item } from '../helpers';

describe('B3-X01: empty queue while loading', () => {
  it('B3-X01: the generic "import your resume" hint is not shown while the unscored count is still loading', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    installBridge({
      ...baseHandlers(),
      'jobs.list': async (f: { reviewStates?: string[] } | undefined) => {
        if (f?.reviewStates?.includes('new')) {
          await gate;
          return { items: [item({ reviewState: 'new' }, null)], total: 1 };
        }
        return { items: [], total: 0 };
      },
    });
    render(<App />);
    // While the unscored count loads: a spinner only, never the generic "import your resume" hint.
    await screen.findByText('Checking the queue');
    expect(screen.getByTestId('review-screen').textContent).not.toMatch(/import it in Content first/);
    release();
    // Once loaded: the B3-A01 note, still without the generic hint.
    await screen.findByTestId('unscored-note');
    expect(screen.getByTestId('review-screen').textContent).not.toMatch(/import it in Content first/);
  });
});
