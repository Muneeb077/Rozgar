// @vitest-environment jsdom
/**
 * M3-2 application review screen through the real shell with a fake bridge: diff, letter edit →
 * approval cleared → approve → fill result; blank required answers; M3-0c citations; prepare flow.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../../../../src/renderer/src/App';
import type { PreparedApplication, Profile, SaveDraftInput } from '../../../../src/shared/contracts';
import { appItem, baseHandlers, expectNoAxeViolations, installBridge, type Handlers } from '../helpers';
import { LETTER, application, pool, prepared } from './fixtures';

const profile = {
  contact: { firstName: 'Jordan', lastName: 'Testperson', email: '', phone: '', city: 'Toronto', province: 'ON' },
  savedAnswers: [],
  letterMotivation: 'I care about software that people rely on every day.',
} as unknown as Profile;

function draft(over: Partial<PreparedApplication> = {}): PreparedApplication {
  return prepared({
    resume: {
      jobId: 42,
      sections: [
        {
          section: 'experience',
          items: [
            {
              itemId: 'exp-acme',
              bullets: [
                { sourceItemId: 'exp-acme.b2', text: 'Reduced page load time by 40% using React code splitting.' },
                { sourceItemId: 'exp-acme.b1', text: 'Built a payments API in Node.js serving 2,000 merchants.' },
              ],
            },
          ],
        },
        { section: 'skills', items: [] },
      ],
      skills: ['React', 'TypeScript'],
    },
    artifacts: [{ id: 1, applicationId: 7, kind: 'resume_pdf', path: '/x/r.pdf', sha256: 'a'.repeat(64), atsReport: null }],
    atsReport: { passed: true, pageCount: 1, checks: [{ name: 'Text extractable', passed: true, detail: 'All text extracted.' }] },
    ...over,
  });
}

function setup(first: PreparedApplication, extra: Handlers = {}) {
  let current = first;
  const handlers: Handlers = {
    ...baseHandlers(),
    'applications.list': () => [{ ...appItem(7, current.application, 'Backend Developer', 'Acme'), application: current.application }],
    'applications.get': () => current,
    'content.list': () => pool(),
    'profile.get': () => profile,
    'applications.approve': ({ revision }) => {
      current = { ...current, application: { ...current.application, approvedRevision: revision } };
      return { ok: true, approvedRevision: revision };
    },
    'applications.saveDraft': (input: SaveDraftInput) => {
      const e = input.edits;
      current = {
        ...current,
        application: { ...current.application, revision: current.application.revision + 1, approvedRevision: null },
        coverLetter: e.coverLetter ?? current.coverLetter,
        answers: current.answers.map((a) => {
          const ed = e.answers?.find((x) => x.id === a.id);
          return ed ? { ...a, answer: ed.answer, origin: 'user' as const } : a;
        }),
      };
      return current;
    },
    'applications.fill': () => {
      if (current.application.approvedRevision !== current.application.revision) throw new Error('RozgarIpcError:FAILED:Review and approve this application first. Rozgar fills forms…');
      current = { ...current, application: { ...current.application, status: 'filled' } };
      return {
        application: current.application,
        outcome: 'browser_filled' as const,
        detail: 'Filled 8 fields, resume attached. Review the form, then click Submit yourself. Left blank for you: Pronouns; Salary (required).',
      };
    },
    ...extra,
  };
  const bridge = installBridge(handlers);
  render(<App initial={{ id: 'application', params: { applicationId: 7, jobId: 42 } }} />);
  return { bridge, get: () => current };
}

describe('application review screen', () => {
  it('shows the diff with word labels and the source bullet; Fill waits for approval', async () => {
    setup(draft());
    const diff = await screen.findByTestId('resume-diff');
    expect(await screen.findByText('Backend Developer')).toBeTruthy();
    const row = within(diff).getByText('Reduced page load time by 40% using React code splitting.').closest('li')!;
    expect(within(row).getByText('Reworded')).toBeTruthy();
    expect(within(row).getByText('Moved')).toBeTruthy();
    expect(row.textContent).toContain('Your original: Cut page load time by 40% with React code splitting.');
    expect(within(diff).getAllByText('Left out').length).toBeGreaterThan(0);
    expect(within(screen.getByTestId('ats-report')).getByText('Pass')).toBeTruthy();
    const fill = screen.getByTestId('action-fill');
    expect(fill).toHaveProperty('disabled', true);
    expect(screen.getByText(/Approve this application first\./)).toBeTruthy();
    expect(screen.getByText(/It never clicks Submit/)).toBeTruthy();
    await expectNoAxeViolations();
  });

  it('approve → edit letter clears the approval → approve again → fill shows what was left blank', async () => {
    const { bridge } = setup(draft());
    fireEvent.click(await screen.findByTestId('approve'));
    await waitFor(() => expect(screen.getByTestId('approval-headline').textContent).toMatch(/^Approved \(version 1\)/));
    expect(screen.getByTestId('action-fill')).toHaveProperty('disabled', false);

    fireEvent.click(screen.getByRole('tab', { name: /Cover letter/ }));
    expect(screen.getByTestId('letter-salutation').textContent).toContain('Dear Acme Hiring Team,');
    fireEvent.click(screen.getByTestId('edit-letter'));
    const editor = screen.getByTestId('letter-editor');
    fireEvent.change(editor, { target: { value: `${(editor as HTMLTextAreaElement).value}\n\nI also wrote the deployment runbook.` } });
    // Unsaved edit: neither fill nor approve.
    expect(screen.getByTestId('action-fill')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByTestId('save-draft'));
    await waitFor(() => expect(screen.getByTestId('approval-headline').textContent).toMatch(/^Approval cleared: version 2/));
    const saved = bridge.callsOf('applications.saveDraft')[0] as SaveDraftInput;
    expect(saved.edits.coverLetter).toBe(LETTER.replace('testing practice.\n\n', 'testing practice.\n\nI also wrote the deployment runbook.\n\n'));
    expect(screen.getByTestId('action-fill')).toHaveProperty('disabled', true);

    fireEvent.click(screen.getByTestId('approve'));
    await waitFor(() => expect(screen.getByTestId('action-fill')).toHaveProperty('disabled', false));
    expect(bridge.callsOf('applications.approve')).toEqual([
      { applicationId: 7, revision: 1 },
      { applicationId: 7, revision: 2 },
    ]);
    fireEvent.click(screen.getByTestId('action-fill'));
    const result = await screen.findByTestId('fill-result');
    expect(within(result).getByText('Form filled, not submitted')).toBeTruthy();
    expect(within(screen.getByTestId('left-blank')).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['Pronouns', 'Salary (required)']);
    expect(bridge.callsOf('applications.fill')).toEqual([{ jobId: 42 }]);
  });

  it('blank required answers need an acknowledgement; profile answers are marked never sent to AI', async () => {
    setup(
      draft({
        questions: [
          { label: 'How did you hear about us?', kind: 'select', required: true, options: ['LinkedIn', 'Referral'] },
          { label: 'Are you legally authorized to work in Canada?', kind: 'boolean', required: true },
        ],
        answers: [
          { id: 11, applicationId: 7, question: 'How did you hear about us?', answer: '', origin: 'profile' },
          { id: 12, applicationId: 7, question: 'Are you legally authorized to work in Canada?', answer: 'Yes', origin: 'profile' },
        ],
      }),
    );
    expect(await screen.findByText(/1 required question is still blank\./)).toBeTruthy();
    // B3-A10: the question is in the collapsible list, with a link to the Answers tab.
    expect(within(screen.getByTestId('blank-required')).getByText('How did you hear about us?')).toBeTruthy();
    expect(screen.getByTestId('blank-to-answers')).toBeTruthy();
    expect(screen.getByTestId('approve')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByLabelText('I will answer the blank required questions on the form myself.'));
    expect(screen.getByTestId('approve')).toHaveProperty('disabled', false);
    // B3-A10: the link under the count opens the Answers tab.
    fireEvent.click(screen.getByTestId('blank-to-answers'));
    expect(screen.getByRole('tab', { name: /Answers/ }).getAttribute('aria-selected')).toBe('true');
    const row = screen.getByTestId('answer-12');
    expect(within(row).getByText('Never sent to AI')).toBeTruthy();
    expect(within(row).getByText('From your Profile')).toBeTruthy();
    fireEvent.change(within(screen.getByTestId('answer-11')).getByRole('combobox'), { target: { value: 'Referral' } });
    expect(screen.queryByText(/required question is still blank/)).toBeNull();
    expect(screen.getByTestId('unsaved')).toBeTruthy();
    await expectNoAxeViolations();
  });

  it('M3-0c citations: a cited sentence names its entry; a sentence the user wrote says it is not re-checked', async () => {
    const withCites = {
      ...draft(),
      letterSentences: [{ text: 'I built a payments API in Node.js serving 2,000 merchants.', cites: 'exp-acme.b1', citeLabel: 'Software Developer, Acme Corp' }],
      groundingIssues: [{ kind: 'unsupported_claim', sourceItemId: null, text: 'I already work at the firm.', detail: 'relationship claim', resolution: 'dropped', area: 'letter' }],
    } satisfies PreparedApplication;
    setup(withCites);
    fireEvent.click(await screen.findByRole('tab', { name: /Cover letter/ }));
    const body = screen.getByTestId('letter-body');
    expect(within(body).getByText('Cites: Software Developer, Acme Corp')).toBeTruthy();
    expect(within(body).getAllByText('Your own words: Rozgar does not re-check text you write.').length).toBe(2);
    const dropped = screen.getByTestId('letter-dropped');
    expect(dropped.textContent).toContain('I already work at the firm.');
    expect(dropped.textContent).toContain('Rozgar removed this sentence from the cover letter.');
  });

  it('from the review queue: no stored draft → prepare runs with step progress, then the review opens', async () => {
    let resolve: (p: PreparedApplication) => void = () => undefined;
    const b = installBridge({
      ...baseHandlers(),
      'applications.prepare': () => new Promise<PreparedApplication>((r) => (resolve = r)),
      'applications.prepareStatus': () => ({ running: true, step: 'tailor', startedAt: new Date().toISOString() }),
      'content.list': () => pool(),
      'profile.get': () => profile,
    });
    render(<App initial={{ id: 'application', params: { jobId: 42 } }} />);
    expect(await screen.findByTestId('prepare-progress')).toBeTruthy();
    const steps = screen.getByTestId('prepare-steps');
    await waitFor(() => expect(within(steps).getByText('Choose and reword bullets for this job').closest('li')!.getAttribute('aria-current')).toBe('step'));
    expect(within(steps).getByText('Read the questions on the application form').closest('li')!.textContent).toContain('done');
    resolve(draft({ application: application({ revision: 1 }) }));
    expect(await screen.findByTestId('resume-diff')).toBeTruthy();
    expect(b.callsOf('applications.prepare')).toEqual([{ jobId: 42 }]);
  });

  it('Cancel: asks main to stop; the cancelled prepare is explained and the saved draft can be reopened', async () => {
    let reject: (e: Error) => void = () => undefined;
    let running = true;
    const b = installBridge({
      ...baseHandlers(),
      'applications.prepare': () => new Promise<PreparedApplication>((_r, j) => (reject = j)),
      'applications.prepareStatus': () => ({ running, step: running ? 'score' : null, startedAt: null }),
      'applications.cancelPrepare': () => ({ ok: true, cancelled: true }),
    });
    render(<App initial={{ id: 'application', params: { jobId: 42 } }} />);
    fireEvent.click(await screen.findByTestId('cancel-prepare'));
    await waitFor(() => expect(b.callsOf('applications.cancelPrepare')).toEqual([{ jobId: 42 }]));
    expect(await screen.findByText('Cancelling…')).toBeTruthy();
    running = false;
    reject(new Error('RozgarIpcError:FAILED:Preparing was cancelled.'));
    const err = await screen.findByTestId('application-error');
    expect(err.textContent).toContain('Preparing was cancelled');
    expect(err.textContent).toContain('Nothing changed');
    expect(within(err).getByRole('button', { name: 'Open the saved draft' })).toBeTruthy();
  });

  it('a prepare error is explained with a retry', async () => {
    installBridge({
      ...baseHandlers(),
      'applications.prepare': () => Promise.reject(new Error('RozgarIpcError:FAILED:Import your master resume (.tex) first')),
    });
    render(<App initial={{ id: 'application', params: { jobId: 42 } }} />);
    const err = await screen.findByTestId('application-error');
    expect(err.textContent).toContain('Import your master resume (.tex) first');
  });
});
