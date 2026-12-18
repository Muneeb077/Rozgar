/**
 * Applications list (`applications.list`), grouped by status, with the "Did you submit?" prompt for
 * fills that ended without a detected confirmation page (`applications.pendingConfirmations`:
 * Yes → `markApplied`, No → `dismissConfirmation`). Each row opens the application screen (M3-2).
 * Applications not yet submitted (queued / prepared / filled) can be deleted (`applications.delete`).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Application, ApplicationListItem, ApplicationStatus } from '../../../../shared/contracts';
import {
  Badge,
  Button,
  call,
  CHANNEL_LABELS,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  formatDate,
  formatDateTime,
  Icon,
  plural,
  Screen,
  Spinner,
  STATUS_LABELS,
  StatusBadge,
  Table,
  TextInput,
  useAction,
  useDebouncedValue,
  useIpc,
  useRouter,
  useToast,
  type Column,
} from '../../ui';

import { usePendingConfirmations, type PendingConfirmation } from './pending';

/** Section order: what needs the user first, finished outcomes last. */
export const GROUP_ORDER: readonly ApplicationStatus[] = ['filled', 'prepared', 'queued', 'Applied', 'Interview', 'Offer', 'No response', 'Rejected', 'Withdrawn'];

const GROUP_HINT: Partial<Record<ApplicationStatus, string>> = {
  prepared: 'Tailored and waiting for your review. Approve a draft before Rozgar fills the form or writes the Gmail draft.',
  filled: 'The form was filled or the Gmail draft created. Submit or send it yourself, then mark it applied.',
  Applied: 'Submitted. Change the Status in Tracker.xlsx when you hear back; Rozgar picks it up on the next sync.',
  Interview: 'Set in Tracker.xlsx.',
  Offer: 'Set in Tracker.xlsx.',
  Rejected: 'Set in Tracker.xlsx.',
  Withdrawn: 'Set in Tracker.xlsx.',
  'No response': 'Set in Tracker.xlsx.',
};

/** Statuses the user can still delete: not submitted, so not in Tracker.xlsx. */
export const DELETABLE: ReadonlySet<ApplicationStatus> = new Set<ApplicationStatus>(['queued', 'prepared', 'filled']);

const REASON: Record<PendingConfirmation['reason'], string> = {
  page_closed: 'The application tab was closed before Rozgar saw a confirmation page.',
  timeout: 'Rozgar stopped watching the form before a confirmation page appeared.',
  left_ats: 'You left the application site before a confirmation page appeared.',
};

/** B3-A06: how often the open list re-reads (only while the window is visible). */
export const LIST_POLL_MS = 30_000;
/** B3-A06: a second read after the window regains focus, when main's focus sync has written. */
export const FOCUS_RESYNC_MS = 4_000;

export function groupByStatus(items: readonly ApplicationListItem[]): { status: ApplicationStatus; items: ApplicationListItem[] }[] {
  return GROUP_ORDER.map((status) => ({ status, items: items.filter((i) => i.application.status === status) })).filter((g) => g.items.length > 0);
}

/**
 * M3-0b approval gate: a prepared draft must be approved (in the application screen, M3-2) before
 * Rozgar fills a form or creates a Gmail draft. Shown only while that still matters.
 */
export function ApprovalBadge({ application }: { application: Application }) {
  if (application.status !== 'prepared' || application.revision === 0) return null;
  return application.approvedRevision === application.revision ? (
    <Badge tone="good" icon="check">
      Approved
    </Badge>
  ) : (
    <Badge tone="progress" icon="clock">
      Awaiting your approval
    </Badge>
  );
}

export function ApplicationsScreen() {
  const toast = useToast();
  const { navigate } = useRouter();
  const pending = usePendingConfirmations();
  // B3-A06: tracker statuses change outside Rozgar (Tracker.xlsx). Main syncs on window focus and at
  // discovery runs; the open list re-reads on focus (again shortly after, once main's sync is done)
  // and every 30 s while the window is visible.
  const list = useIpc(() => call('applications.list'), [], { pollMs: () => (document.visibilityState === 'hidden' ? undefined : LIST_POLL_MS) });
  const { reload } = list;
  useEffect(() => {
    let later: ReturnType<typeof setTimeout> | undefined;
    const onFocus = () => {
      reload();
      clearTimeout(later);
      later = setTimeout(reload, FOCUS_RESYNC_MS);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      clearTimeout(later);
    };
  }, [reload]);
  // Postings their board stopped listing (B2-04): the application still works, but warn.
  const closed = useIpc(() => call('jobs.list', { reviewStates: ['closed'], languages: ['en', 'unknown', 'fr'], limit: 500 }), []);
  const closedJobs = useMemo(() => new Set((closed.data?.items ?? []).map((i) => i.job.id)), [closed.data]);
  const [text, setText] = useState('');
  const [toDelete, setToDelete] = useState<ApplicationListItem | null>(null);
  const query = useDebouncedValue(text.trim().toLowerCase(), 150);

  // A new "Did you submit?" usually means a status changed: refresh the list with it.
  const pendingKey = pending.items.map((p) => p.applicationId).join(',');
  useEffect(() => {
    if (pendingKey !== '') reload();
  }, [pendingKey, reload]);

  const items = useMemo(() => {
    const all = list.data ?? [];
    if (query === '') return all;
    return all.filter((i) => i.jobTitle.toLowerCase().includes(query) || i.companyName.toLowerCase().includes(query));
  }, [list.data, query]);
  const groups = useMemo(() => groupByStatus(items), [items]);
  const byId = useMemo(() => new Map((list.data ?? []).map((i) => [i.application.id, i])), [list.data]);

  const onError = useCallback((e: { message: string }) => toast({ tone: 'error', message: e.message }), [toast]);
  const yes = useAction(
    async (id: number) => {
      const app = await call('applications.markApplied', { id });
      pending.drop(id);
      pending.reload();
      reload();
      const item = byId.get(id);
      toast({
        tone: 'success',
        message: `Marked as applied${item ? `: ${item.jobTitle} at ${item.companyName}` : ''}.${app.trackerRowId ? ` Tracker row ${app.trackerRowId}.` : ''}`,
      });
    },
    { onError },
  );
  const no = useAction(
    async (id: number) => {
      await call('applications.dismissConfirmation', { applicationId: id });
      pending.drop(id);
      pending.reload();
      toast(`Okay. It stays "${STATUS_LABELS.filled}" until you mark it applied.`);
    },
    { onError },
  );

  const remove = useAction(
    async (item: ApplicationListItem) => {
      await call('applications.delete', { applicationId: item.application.id });
      pending.drop(item.application.id);
      setToDelete(null);
      reload();
      toast({ tone: 'success', message: `Deleted the application for ${item.jobTitle} at ${item.companyName}. The job stays in the review queue.` });
    },
    {
      onError: (e) => {
        setToDelete(null);
        onError(e);
      },
    },
  );

  const columns: Column<ApplicationListItem>[] = [
    {
      key: 'role',
      header: 'Role',
      render: (i) => (
        <span className="cell-role">
          <span className="cell-title">{i.jobTitle}</span>
          <span className="cell-sub">{i.companyName}</span>
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      width: '190px',
      render: (i) => (
        <span className="cell-badges">
          <StatusBadge status={i.application.status} />
          <ApprovalBadge application={i.application} />
          {closedJobs.has(i.application.jobId) ? (
            <Badge tone="neutral" icon="lock" title="The board no longer lists this posting.">
              Posting may be closed
            </Badge>
          ) : null}
        </span>
      ),
    },
    {
      key: 'progress',
      header: 'How and when',
      width: '180px',
      render: (i) => (
        <span className="cell-role">
          <span>{CHANNEL_LABELS[i.application.channel]}</span>
          <span className="cell-sub num">
            {i.application.appliedAt ? `Applied ${formatDate(i.application.appliedAt)}` : `Prepared ${formatDate(i.application.preparedAt)}`}
          </span>
        </span>
      ),
    },
    {
      key: 'tracker',
      header: 'Tracker',
      width: '84px',
      render: (i) => (i.application.trackerRowId ? <span className="num">{i.application.trackerRowId}</span> : <span className="muted">Not yet</span>),
    },
    {
      key: 'open',
      header: 'Actions',
      hideHeader: true,
      width: '168px',
      align: 'end',
      render: (i) => (
        <span className="cell-actions">
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Open ${i.jobTitle} at ${i.companyName}`}
            onClick={() => navigate({ id: 'application', params: { applicationId: i.application.id, jobId: i.application.jobId } })}
          >
            Open
          </Button>
          {DELETABLE.has(i.application.status) ? (
            <Button size="sm" variant="ghost" icon="x" aria-label={`Delete ${i.jobTitle} at ${i.companyName}`} onClick={() => setToDelete(i)}>
              Delete
            </Button>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <Screen
      title="Applications"
      testId="applications-screen"
      description="Everything you prepared or applied to. Statuses you set in Tracker.xlsx (Interview, Rejected, Offer…) show up here after the next sync."
      actions={
        <TextInput label="Search applications" hideLabel type="search" placeholder="Title or company" value={text} onChange={(e) => setText(e.target.value)} maxLength={200} />
      }
    >
      {pending.items.length > 0 ? (
        <section className="confirm-list" aria-labelledby="confirm-title" data-testid="pending-confirmations">
          <h3 id="confirm-title" className="confirm-heading">
            <Icon name="question" size={18} /> Did you submit?
          </h3>
          <ul>
            {pending.items.map((p) => {
              const item = byId.get(p.applicationId);
              const name = item ? `${item.jobTitle} at ${item.companyName}` : `application ${p.applicationId}`;
              return (
                <li key={p.applicationId} className="confirm-item" data-testid={`confirm-${p.applicationId}`}>
                  <div>
                    <p className="confirm-q">
                      Did you submit your application for <strong>{name}</strong>?
                    </p>
                    <p className="confirm-why">
                      {REASON[p.reason]} ({formatDateTime(p.at)})
                    </p>
                  </div>
                  <div className="confirm-actions">
                    <Button variant="primary" icon="check" onClick={() => void yes.run(p.applicationId)} busy={yes.pending} aria-label={`Yes, I submitted ${name}`}>
                      Yes, I submitted it
                    </Button>
                    <Button onClick={() => void no.run(p.applicationId)} busy={no.pending} aria-label={`No, I did not submit ${name}`}>
                      No, not submitted
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {list.status === 'loading' ? (
        <div className="loading-block">
          <Spinner label="Loading applications" />
        </div>
      ) : list.status === 'error' && !list.data ? (
        <ErrorState error={list.error!} onRetry={reload} title="Applications did not load" />
      ) : groups.length === 0 ? (
        query !== '' ? (
          <EmptyState title="No applications match this search." />
        ) : (
          <EmptyState
            title="No applications yet."
            icon="plane"
            action={
              <Button variant="primary" onClick={() => navigate({ id: 'review' })}>
                Go to the review queue
              </Button>
            }
          >
            <p>Prepare a job from the review queue and it shows up here.</p>
          </EmptyState>
        )
      ) : (
        <div className="groups">
          {groups.map((g) => (
            <section key={g.status} className="group" aria-labelledby={`group-${g.status}`} data-testid={`group-${g.status}`}>
              <header className="group-head">
                <h3 id={`group-${g.status}`} className="group-title">
                  <StatusBadge status={g.status} />
                  <span className="group-count">{plural(g.items.length, 'application')}</span>
                </h3>
                {GROUP_HINT[g.status] ? <p className="group-hint">{GROUP_HINT[g.status]}</p> : null}
              </header>
              <Table caption={`${STATUS_LABELS[g.status]} applications`} columns={columns} rows={g.items} rowKey={(i) => i.application.id} />
            </section>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={toDelete !== null}
        title="Delete this application?"
        confirmLabel="Delete application"
        confirmVariant="danger"
        busy={remove.pending}
        onConfirm={() => {
          if (toDelete) void remove.run(toDelete);
        }}
        onCancel={() => setToDelete(null)}
      >
        {toDelete ? (
          <p>
            The prepared resume, cover letter and answers for <strong>{`${toDelete.jobTitle} at ${toDelete.companyName}`}</strong> are deleted. This cannot be
            undone. The job stays in the review queue, so you can prepare it again or skip it there.
          </p>
        ) : null}
      </ConfirmDialog>
    </Screen>
  );
}
