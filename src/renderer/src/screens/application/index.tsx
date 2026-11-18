/**
 * Application review screen (M3-2). Opened from the review queue's Prepare (`{ jobId }`) or from the
 * applications list (`{ applicationId, jobId }`).
 *
 * Flow: prepare (or reopen the stored draft) → review the resume diff, the cover letter and the
 * answers → save edits (a new version, approval cleared) → approve the current version → fill / Gmail
 * draft / open the posting → "Did you submit?" / mark applied. Main enforces the approval gate; this
 * screen makes it visible.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PreparedApplication } from '../../../../shared/contracts';
import { Button, call, Screen, Spinner, toUiError, UiError, useAction, useRouter, useToast } from '../../ui';
import { cancelPrepare, explainMessage } from './model';
import { PrepareProgress } from './PrepareProgress';
import { ReviewBody } from './ReviewBody';
import './application.css';

export interface ApplicationScreenProps {
  jobId?: number;
  applicationId?: number;
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'preparing'; jobId: number; startedAt: number }
  | { kind: 'ready'; prepared: PreparedApplication }
  | { kind: 'error'; error: UiError; jobId: number | undefined; during: 'prepare' | 'load' };

export function ApplicationScreen({ jobId, applicationId }: ApplicationScreenProps) {
  const { back, canGoBack } = useRouter();
  const toast = useToast();
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const seq = useRef(0);
  // The prepare call itself then fails with "Preparing was cancelled." once main has stopped the run.
  const [cancelRequested, setCancelRequested] = useState(false);

  const prepare = useCallback((job: number) => {
    const mine = ++seq.current;
    setCancelRequested(false);
    setPhase({ kind: 'preparing', jobId: job, startedAt: Date.now() });
    call('applications.prepare', { jobId: job }).then(
      (prepared) => {
        if (mine === seq.current) setPhase({ kind: 'ready', prepared });
      },
      (err: unknown) => {
        if (mine === seq.current) setPhase({ kind: 'error', error: toUiError(err), jobId: job, during: 'prepare' });
      },
    );
  }, []);

  const open = useCallback(
    async (mine: number, autoPrepare = true) => {
      try {
        let id = applicationId;
        if (id === undefined && jobId !== undefined) {
          // From the review queue: reopen a stored draft instead of re-tailoring it.
          const existing = (await call('applications.list')).find((i) => i.application.jobId === jobId);
          if (existing && existing.application.revision > 0) id = existing.application.id;
        }
        if (id === undefined) {
          if (jobId !== undefined && mine === seq.current) {
            if (autoPrepare) prepare(jobId);
            else setPhase({ kind: 'error', error: new UiError('FAILED', 'There is no saved draft for this job yet.'), jobId, during: 'prepare' });
          }
          return;
        }
        const prepared = await call('applications.get', { applicationId: id });
        if (mine === seq.current) setPhase({ kind: 'ready', prepared });
      } catch (err) {
        if (mine !== seq.current) return;
        const e = toUiError(err);
        if (autoPrepare && jobId !== undefined && explainMessage(e.message).next === 'prepare') prepare(jobId);
        else setPhase({ kind: 'error', error: e, jobId, during: 'load' });
      }
    },
    [applicationId, jobId, prepare],
  );

  useEffect(() => {
    const counter = seq;
    const mine = ++counter.current;
    void open(mine);
    return () => {
      // Results of a load started for other params (or before unmount) are ignored.
      counter.current++;
    };
  }, [open]);

  const cancel = useAction(
    async (job: number) => {
      const r = await cancelPrepare(job);
      if (r.cancelled) setCancelRequested(true);
      else toast('Rozgar had already finished preparing; the draft opens in a moment.');
    },
    { onError: (e) => toast({ tone: 'error', message: e.message }) },
  );

  const title = phase.kind === 'ready' ? 'Review and approve' : phase.kind === 'preparing' ? 'Preparing application' : 'Application';

  return (
    <Screen
      title={title}
      testId="application-screen"
      layout="wide"
      before={
        canGoBack ? (
          <Button variant="ghost" size="sm" icon="chevronLeft" onClick={back} className="back-btn">
            Back
          </Button>
        ) : null
      }
    >
      {phase.kind === 'loading' ? (
        <div className="loading-block">
          <Spinner label="Loading the application" />
        </div>
      ) : phase.kind === 'preparing' ? (
        <PrepareProgress
          jobId={phase.jobId}
          startedAt={phase.startedAt}
          cancelling={cancel.pending || cancelRequested}
          onCancel={() => void cancel.run(phase.jobId)}
        />
      ) : phase.kind === 'error' ? (
        <PhaseError
          phase={phase}
          onRetry={(job) => (phase.during === 'prepare' && job !== undefined ? prepare(job) : void open(++seq.current))}
          onReopen={() => void open(++seq.current, false)}
        />
      ) : (
        <ReviewBody
          key={phase.prepared.application.id}
          initial={phase.prepared}
          onPrepareAgain={(job) => prepare(job)}
        />
      )}
    </Screen>
  );
}

function PhaseError({ phase, onRetry, onReopen }: { phase: Extract<Phase, { kind: 'error' }>; onRetry: (jobId: number | undefined) => void; onReopen: () => void }) {
  const { navigate } = useRouter();
  const x = explainMessage(phase.error.message);
  const cancelled = x.title === 'Cancelled';
  return (
    <section className="phase-error" role="alert" data-testid="application-error">
      <h3 className="signoff-title">{cancelled ? 'Preparing was cancelled' : phase.during === 'prepare' ? 'Rozgar could not prepare this application' : x.title}</h3>
      <p>{cancelled ? 'Nothing changed: a draft you saved before, its version and its approval are kept as they were.' : phase.error.message}</p>
      <div className="signoff-buttons">
        {x.next === 'settings' ? (
          <Button variant="primary" onClick={() => navigate({ id: 'settings' })}>
            Open Settings
          </Button>
        ) : null}
        {x.next !== 'none' ? (
          <Button variant={x.next === 'settings' ? 'secondary' : 'primary'} icon="refresh" onClick={() => onRetry(phase.jobId)}>
            {phase.during === 'prepare' ? 'Prepare again' : 'Try again'}
          </Button>
        ) : null}
        {cancelled ? <Button onClick={onReopen}>Open the saved draft</Button> : null}
        <Button variant="ghost" onClick={() => navigate({ id: 'applications' })}>
          Go to Applications
        </Button>
      </div>
    </section>
  );
}
