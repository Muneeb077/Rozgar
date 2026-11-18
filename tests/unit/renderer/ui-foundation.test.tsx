// @vitest-environment jsdom
/**
 * M3-1 ui/ foundation: IPC client (error mapping, useIpc, useAction), text sanitising, filters,
 * design-system components (labels, keyboard), router focus + guard.
 */
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { GOOGLE_THIRD_PARTY_ACCESS_URL as CONTRACT_URL } from '../../../src/shared/contracts/ipc';
import { DEFAULT_FILTERS, activeFilterCount, sortItems, toJobFilter } from '../../../src/renderer/src/screens/review/filters';
import {
  Button,
  call,
  Checkbox,
  ConfirmDialog,
  descriptionParagraphs,
  GOOGLE_THIRD_PARTY_ACCESS_URL,
  ScoreMeter,
  Select,
  StatusBadge,
  Table,
  Tabs,
  TextInput,
  toUiError,
  ToastProvider,
  useAction,
  useIpc,
  useToast,
  UiError,
} from '../../../src/renderer/src/ui';
import { expectNoAxeViolations, installBridge, ipcError, item } from './helpers';

describe('toUiError', () => {
  it('keeps main’s user-facing message for FAILED', () => {
    const e = toUiError(ipcError('FAILED', 'The tracker file is locked.'));
    expect(e).toMatchObject({ code: 'FAILED', message: 'The tracker file is locked.', retryable: true });
  });

  it('replaces internal codes with fixed friendly texts and keeps validation issues', () => {
    expect(toUiError(ipcError('INTERNAL', 'TypeError at foo.ts:12')).message).not.toContain('foo.ts');
    expect(toUiError(ipcError('NOT_IMPLEMENTED')).code).toBe('NOT_IMPLEMENTED');
    const err = new Error('RozgarIpcError:INVALID_INPUT:bad\nRozgarIpcIssues:[{"path":"id","message":"Expected number"}]');
    const e = toUiError(err);
    expect(e.code).toBe('INVALID_INPUT');
    expect(e.issues).toEqual([{ path: 'id', message: 'Expected number' }]);
    expect(e.retryable).toBe(false);
  });

  it('maps unknown errors to UNKNOWN', () => {
    expect(toUiError(new Error('boom')).code).toBe('UNKNOWN');
    expect(toUiError('x')).toBeInstanceOf(UiError);
  });
});

describe('call', () => {
  it('calls the bridge method of the channel with the input', async () => {
    const b = installBridge({ 'jobs.skip': () => ({ ok: true }) });
    await expect(call('jobs.skip', { id: 3 })).resolves.toEqual({ ok: true });
    expect(b.callsOf('jobs.skip')).toEqual([{ id: 3 }]);
  });

  it('rejects with UNAVAILABLE when there is no bridge', async () => {
    await expect(call('app.ping')).rejects.toThrow(/missing/);
  });
});

describe('useIpc / useAction', () => {
  it('loads, reports errors, and retries', async () => {
    let n = 0;
    installBridge({
      'app.ping': () => {
        n++;
        if (n === 1) throw ipcError('FAILED', 'Not yet.');
        return 'pong';
      },
    });
    const { result } = renderHook(() => useIpc(() => call('app.ping'), []));
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error?.message).toBe('Not yet.');
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.data).toBe('pong');
  });

  it('ignores a stale response when deps change', async () => {
    const resolvers: ((v: { items: never[]; total: number }) => void)[] = [];
    installBridge({ 'jobs.list': () => new Promise((r) => resolvers.push(r)) });
    const { result, rerender } = renderHook(({ text }) => useIpc(() => call('jobs.list', { text }), [text]), { initialProps: { text: 'a' } });
    rerender({ text: 'b' });
    await waitFor(() => expect(resolvers).toHaveLength(2));
    act(() => resolvers[1]!({ items: [], total: 2 }));
    await waitFor(() => expect(result.current.data?.total).toBe(2));
    act(() => resolvers[0]!({ items: [], total: 1 }));
    await new Promise((r) => setTimeout(r, 10));
    expect(result.current.data?.total).toBe(2);
  });

  it('useAction never throws and calls onError', async () => {
    installBridge({ 'jobs.skip': () => Promise.reject(ipcError('FAILED', 'Nope.')) });
    const onError = vi.fn();
    const { result } = renderHook(() => useAction((id: number) => call('jobs.skip', { id }), { onError }));
    let out: unknown = 'unset';
    await act(async () => {
      out = await result.current.run(1);
    });
    expect(out).toBeUndefined();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'Nope.' }));
    expect(result.current.error?.message).toBe('Nope.');
    expect(result.current.pending).toBe(false);
  });
});

describe('descriptionParagraphs (SECURITY §4.4: text only)', () => {
  it('reduces HTML to paragraphs and drops scripts, styles and attributes', () => {
    const out = descriptionParagraphs('<h2>About</h2><p>We <b>build</b> robots.<script>alert(1)</script></p><style>p{}</style><ul><li>TypeScript</li><li>React</li></ul><img src=x onerror=alert(1)>');
    expect(out).toEqual(['About', 'We build robots.', '• TypeScript', '• React']);
  });

  it('decodes entity-escaped HTML (Greenhouse) once and still yields text only', () => {
    const out = descriptionParagraphs('&lt;p&gt;Hello &amp;amp; welcome&lt;/p&gt;&lt;p&gt;&lt;script&gt;x()&lt;/script&gt;Bye&lt;/p&gt;');
    expect(out).toEqual(['Hello & welcome', 'Bye']);
  });

  it('splits plain text on blank lines', () => {
    expect(descriptionParagraphs('One\nline\n\nTwo  ')).toEqual(['One\nline', 'Two']);
    expect(descriptionParagraphs('a < b and c > d')).toEqual(['a < b and c > d']);
  });

  it('the Google access URL matches the contract constant', () => {
    expect(GOOGLE_THIRD_PARTY_ACCESS_URL).toBe(CONTRACT_URL);
  });
});

describe('review filters', () => {
  it('maps the defaults to the queued view', () => {
    expect(toJobFilter(DEFAULT_FILTERS)).toEqual({ reviewStates: ['queued'], limit: 300 });
    expect(activeFilterCount(DEFAULT_FILTERS)).toBe(0);
  });

  it('maps every filter', () => {
    const f = { ...DEFAULT_FILTERS, view: 'closed' as const, roleFamily: 'sales' as const, level: 'mid' as const, province: 'BC' as const, city: ' Vancouver ', remoteOnly: true, source: 'lever' as const, minScore: 70, includeFrench: true, text: ' acme ' };
    expect(toJobFilter(f)).toEqual({
      reviewStates: ['closed'],
      limit: 300,
      roleFamilies: ['sales'],
      levels: ['mid'],
      provinces: ['BC'],
      cities: ['Vancouver'],
      remote: ['remote_ca'],
      sources: ['lever'],
      minScore: 70,
      languages: ['en', 'unknown', 'fr'],
      text: 'acme',
    });
    expect(activeFilterCount(f)).toBe(9);
  });

  it('sorts by date (newest posting first) or keeps main’s score order', () => {
    const a = item({ id: 1, postedAt: '2026-11-01T00:00:00.000Z' }, 90);
    const b = item({ id: 2, postedAt: '2026-11-09T00:00:00.000Z' }, 60);
    expect(sortItems([a, b], 'score').map((i) => i.job.id)).toEqual([1, 2]);
    expect(sortItems([a, b], 'date').map((i) => i.job.id)).toEqual([2, 1]);
  });
});

describe('components', () => {
  it('form controls are labelled and wire hints/errors', async () => {
    const onChange = vi.fn();
    render(
      <div>
        <TextInput label="City" hint="As on the posting" error="Too long" value="" onChange={() => undefined} />
        <Select label="Level" value="any" options={[{ value: 'any', label: 'Any' }, { value: 'mid', label: 'Mid' }]} onChange={onChange} />
        <Checkbox label="Remote only" checked={false} onChange={onChange} />
        <Button busy>Save</Button>
      </div>,
    );
    const city = screen.getByLabelText('City');
    expect(city).toHaveProperty('ariaInvalid', 'true');
    expect(city.getAttribute('aria-describedby')?.split(' ')).toHaveLength(2);
    fireEvent.change(screen.getByLabelText('Level'), { target: { value: 'mid' } });
    expect(onChange).toHaveBeenCalledWith('mid');
    fireEvent.click(screen.getByLabelText('Remote only'));
    expect(onChange).toHaveBeenCalledWith(true);
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    await expectNoAxeViolations();
  });

  it('status badges and the score meter carry words, not only colour', () => {
    render(
      <div>
        <StatusBadge status="filled" />
        <ScoreMeter score={82} />
        <ScoreMeter score={null} compact />
      </div>,
    );
    expect(screen.getByText('Filled, not submitted')).toBeTruthy();
    const meter = screen.getByRole('meter');
    expect(meter.getAttribute('aria-valuetext')).toBe('82 out of 100, strong match');
    expect(screen.getByText('Not scored yet')).toBeTruthy();
  });

  it('selectable table: roving tabindex and arrow keys select rows', () => {
    function T() {
      const [sel, setSel] = useState(1);
      return (
        <Table
          caption="Things"
          columns={[{ key: 'n', header: 'Name', render: (r: { id: number }) => `Row ${r.id}` }]}
          rows={[{ id: 1 }, { id: 2 }, { id: 3 }]}
          rowKey={(r) => r.id}
          selectedKey={sel}
          onSelect={(r) => setSel(r.id)}
        />
      );
    }
    render(<T />);
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((b) => b.tabIndex)).toEqual([0, -1, -1]);
    buttons[0]!.focus();
    fireEvent.keyDown(buttons[0]!, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toBe('Row 2');
    expect(screen.getByRole('button', { name: 'Row 2' }).getAttribute('aria-current')).toBe('true');
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement?.textContent).toBe('Row 3');
  });

  it('tabs move with arrow keys', () => {
    function T() {
      const [a, setA] = useState<'x' | 'y'>('x');
      return (
        <Tabs label="Views" tabs={[{ key: 'x', label: 'X' }, { key: 'y', label: 'Y', count: 2 }]} active={a} onChange={setA}>
          <p>Panel {a}</p>
        </Tabs>
      );
    }
    render(<T />);
    fireEvent.keyDown(screen.getByRole('tab', { name: 'X' }), { key: 'ArrowRight' });
    expect(screen.getByText('Panel y')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Y/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('confirm dialog: labelled, cancel and confirm', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConfirmDialog open title="Discard?" confirmLabel="Discard" onConfirm={onConfirm} onCancel={onCancel}>
        <p>Your edits are lost.</p>
      </ConfirmDialog>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Discard', hidden: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel', hidden: true }));
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('toasts announce politely, errors assertively', () => {
    function T() {
      const toast = useToast();
      return (
        <>
          <button type="button" onClick={() => toast('Saved.')}>ok</button>
          <button type="button" onClick={() => toast({ tone: 'error', message: 'Failed.' })}>bad</button>
        </>
      );
    }
    render(
      <ToastProvider>
        <T />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText('ok'));
    fireEvent.click(screen.getByText('bad'));
    expect(screen.getByRole('status').textContent).toContain('Saved.');
    expect(screen.getByRole('alert').textContent).toContain('Failed.');
  });
});
