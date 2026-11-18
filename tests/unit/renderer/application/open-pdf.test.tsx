// @vitest-environment jsdom
/**
 * B3-A07: "Open resume PDF" (ATS card) and "Open cover-letter PDF" (letter tab) call
 * `applications.openArtifact` with only the application id and the kind; a refusal is shown as a
 * toast. No button when there is no such PDF.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../../../../src/renderer/src/App';
import type { PreparedApplication, Profile } from '../../../../src/shared/contracts';
import { appItem, baseHandlers, installBridge, type Handlers } from '../helpers';
import { pool, prepared } from './fixtures';

const profile = {
  contact: { firstName: 'Jordan', lastName: 'Testperson', email: '', phone: '', city: 'Toronto', province: 'ON' },
  savedAnswers: [],
  letterMotivation: '',
} as unknown as Profile;

const PDF = (kind: 'resume_pdf' | 'cover_letter_pdf', id: number) => ({ id, applicationId: 7, kind, path: `/x/${kind}.pdf`, sha256: 'a'.repeat(64), atsReport: null });

function setup(p: PreparedApplication, extra: Handlers = {}) {
  const handlers: Handlers = {
    ...baseHandlers(),
    'applications.list': () => [{ ...appItem(7, p.application, 'Backend Developer', 'Acme'), application: p.application }],
    'applications.get': () => p,
    'content.list': () => pool(),
    'profile.get': () => profile,
    'applications.openArtifact': () => ({ ok: true }),
    ...extra,
  };
  const bridge = installBridge(handlers);
  render(<App initial={{ id: 'application', params: { applicationId: 7, jobId: 42 } }} />);
  return bridge;
}

const both = () =>
  prepared({
    artifacts: [PDF('resume_pdf', 1), PDF('cover_letter_pdf', 2)],
    atsReport: { passed: true, pageCount: 1, checks: [{ name: 'Text extractable', passed: true, detail: 'ok' }] },
  });

describe('B3-A07: open the generated PDFs from the review screen', () => {
  it('"Open resume PDF" and "Open cover-letter PDF" ask main to open them by application and kind', async () => {
    const bridge = setup(both());
    fireEvent.click(await screen.findByRole('button', { name: 'Open resume PDF' }));
    await waitFor(() => expect(bridge.callsOf('applications.openArtifact')).toEqual([{ applicationId: 7, kind: 'resume_pdf' }]));
    fireEvent.click(screen.getByRole('tab', { name: /Cover letter/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open cover-letter PDF' }));
    await waitFor(() =>
      expect(bridge.callsOf('applications.openArtifact')).toEqual([
        { applicationId: 7, kind: 'resume_pdf' },
        { applicationId: 7, kind: 'cover_letter_pdf' },
      ]),
    );
  });

  it('no button when the version has no such PDF', async () => {
    setup(prepared({ artifacts: [], atsReport: { passed: false, pageCount: 0, checks: [{ name: 'compile', passed: false, detail: 'x' }] } }));
    await screen.findByTestId('resume-diff');
    expect(screen.queryByRole('button', { name: 'Open resume PDF' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /Cover letter/ }));
    await screen.findByTestId('letter-tab');
    expect(screen.queryByRole('button', { name: 'Open cover-letter PDF' })).toBeNull();
  });

  it("main's refusal is shown to the user", async () => {
    setup(both(), {
      'applications.openArtifact': () => {
        throw new Error('RozgarIpcError:FAILED:The generated file is outside Rozgar’s folder.');
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Open resume PDF' }));
    expect(await screen.findByText('The generated file is outside Rozgar’s folder.')).toBeTruthy();
  });
});
