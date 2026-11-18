/**
 * Prepare progress: the steps in the order main runs them, the current one from
 * `applications.prepareStatus` (polled every second), the elapsed time, and Cancel
 * (`applications.cancelPrepare`: the run stops at its next step and changes nothing).
 */
import { useEffect, useState } from 'react';
import { Button, Icon, Spinner, useIpc } from '../../ui';
import { formatElapsed, PREPARE_RUN_ORDER, prepareStatus, stepIndex } from './model';

export function PrepareProgress({ jobId, startedAt, onCancel, cancelling }: { jobId: number; startedAt: number; onCancel: () => void; cancelling: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const status = useIpc(() => prepareStatus(jobId), [jobId], { pollMs: 1000 });
  const current = status.data?.running ? stepIndex(status.data.step) : -1;
  const since = status.data?.startedAt ? Date.parse(status.data.startedAt) : startedAt;
  return (
    <section className="prepare" aria-labelledby="prepare-title" data-testid="prepare-progress" aria-busy="true">
      <h3 className="prepare-title" id="prepare-title">
        <Spinner size={18} label={null} /> {cancelling ? 'Cancelling…' : 'Preparing your application'}
      </h3>
      <p className="muted">
        {formatElapsed(now - (Number.isFinite(since) ? since : startedAt))} so far. This usually takes under a minute; a slow AI or a long posting takes longer.
      </p>
      <ol className="prepare-steps" aria-live="polite" data-testid="prepare-steps">
        {PREPARE_RUN_ORDER.map((s, i) => {
          const state = current === -1 ? 'unknown' : i < current ? 'done' : i === current ? 'now' : 'next';
          return (
            <li key={s.id} className={`prepare-step step-${state}`} aria-current={state === 'now' ? 'step' : undefined}>
              <span className="step-mark" aria-hidden="true">
                {state === 'done' ? <Icon name="check" size={13} /> : state === 'now' ? <Icon name="dot" size={13} /> : <Icon name="ring" size={13} />}
              </span>
              <span>{s.label}</span>
              {state === 'done' ? <span className="step-tag"> done</span> : state === 'now' ? <span className="step-now"> running now</span> : null}
              {s.ai ? <span className="step-ai"> (uses the AI)</span> : null}
            </li>
          );
        })}
      </ol>
      <div className="prepare-actions">
        <Button onClick={onCancel} busy={cancelling} data-testid="cancel-prepare">
          {cancelling ? 'Cancelling' : 'Cancel preparing'}
        </Button>
        <span className="muted">Cancelling keeps everything as it was; nothing of this run is saved.</span>
      </div>
    </section>
  );
}
