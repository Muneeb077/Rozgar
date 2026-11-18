/**
 * Discovery controls: Run now, live status of the current run, the last runs (`discovery.*`).
 * Status is polled (1.5 s while a run is going, 15 s otherwise); when a run ends `onRunFinished`
 * fires so the queue reloads.
 */
import { useEffect, useRef, useState } from 'react';
import type { DiscoveryRunSummary } from '../../../../shared/contracts/ipc';
import { Button, call, formatDateTime, Icon, plural, refreshNotices, relativeTime, Spinner, useAction, useIpc, useLatest, useToast } from '../../ui';

const TRIGGER_LABEL: Record<DiscoveryRunSummary['trigger'], string> = { schedule: 'Scheduled', manual: 'Run now', catch_up: 'Catch-up' };
const STATE_LABEL: Record<DiscoveryRunSummary['state'], string> = { running: 'Running', succeeded: 'Finished', failed: 'Failed' };

export function DiscoveryPanel({ onRunFinished }: { onRunFinished: () => void }) {
  const toast = useToast();
  // Poll fast while a run goes, and for a few seconds after Run now until main reports it.
  const [kick, setKick] = useState(false);
  const status = useIpc(() => call('discovery.status'), [], {
    pollMs: (d) => (d?.state === 'running' || kick ? 1_500 : 15_000),
  });
  const history = useIpc(() => call('discovery.history', { limit: 5 }), []);
  const state = status.data?.state;
  const running = state === 'running';
  const finished = useLatest(onRunFinished);
  const reloadHistory = history.reload;

  // A run ended when main reports a new `finishedAt` while not running (a short run may start and
  // finish between two polls, so "was running" alone would miss it).
  const endKey = status.data ? (running ? 'running' : `${status.data.runId ?? ''}|${status.data.finishedAt ?? ''}`) : null;
  const prevEnd = useRef<string | null>(null);
  useEffect(() => {
    if (endKey === null) return;
    const before = prevEnd.current;
    prevEnd.current = endKey;
    if (before !== null && before !== endKey && endKey !== 'running') {
      reloadHistory();
      refreshNotices();
      finished.current();
    }
  }, [endKey, reloadHistory, finished]);

  const runNow = useAction(
    async () => {
      const res = await call('discovery.runNow');
      if (!res.started) toast('A discovery run is already in progress.');
      setKick(true);
      setTimeout(() => setKick(false), 8_000);
      status.reload();
    },
    { onError: (e) => toast({ tone: 'error', message: `Discovery did not start. ${e.message}` }) },
  );

  const s = status.data;
  const last = history.data?.[0];
  const [showErrors, setShowErrors] = useState(false);
  const errors = s?.errors ?? [];

  return (
    <section className="discovery" aria-labelledby="discovery-title" data-testid="discovery">
      <div className="discovery-main">
        <h3 id="discovery-title" className="discovery-title">
          Discovery
        </h3>
        <p className="discovery-status" role="status" aria-live="polite" data-testid="discovery-status">
          {s === undefined ? (
            status.error ? (
              status.error.message
            ) : (
              'Checking status…'
            )
          ) : running ? (
            <>
              <Spinner size={14} label={null} />
              <span>
                Checking sources: {s.progress.sourcesDone} of {s.progress.sourcesTotal} done, {plural(s.progress.jobsFound, 'posting')} found,{' '}
                {s.progress.jobsNew} new.
              </span>
            </>
          ) : last ? (
            <span>
              Last run {relativeTime(last.finishedAt ?? last.startedAt)}: {plural(last.jobsFound, 'posting')} found, {last.jobsNew} new
              {last.state === 'failed' ? ' (the run failed)' : ''}.
            </span>
          ) : (
            <span>No discovery runs yet.</span>
          )}
          {s?.nextRunAt && !running ? <span className="discovery-next">Next run {formatDateTime(s.nextRunAt)}.</span> : null}
        </p>
        <div className="discovery-actions">
          {errors.length > 0 ? (
            <Button variant="ghost" size="sm" icon="alert" aria-expanded={showErrors} onClick={() => setShowErrors((v) => !v)}>
              {plural(errors.length, 'problem')}
            </Button>
          ) : null}
          <Button variant="primary" size="sm" icon="refresh" onClick={() => void runNow.run()} busy={runNow.pending} disabled={running}>
            {running ? 'Discovery running' : 'Run discovery now'}
          </Button>
        </div>
      </div>
      {showErrors && errors.length > 0 ? (
        <ul className="discovery-errors" aria-label="Discovery problems">
          {errors.map((e, i) => (
            <li key={`${e.component}-${i}`}>
              <Icon name="alert" size={13} />
              <strong>{e.component}</strong>: {e.message}
            </li>
          ))}
        </ul>
      ) : null}
      {history.data && history.data.length > 0 ? (
        <details className="discovery-history">
          <summary>Recent runs</summary>
          <table className="table table-mini">
            <caption className="visually-hidden">Recent discovery runs</caption>
            <thead>
              <tr>
                <th scope="col">Started</th>
                <th scope="col">Trigger</th>
                <th scope="col">Result</th>
                <th scope="col" className="align-end">
                  Found
                </th>
                <th scope="col" className="align-end">
                  New
                </th>
                <th scope="col" className="align-end">
                  Problems
                </th>
              </tr>
            </thead>
            <tbody>
              {history.data.map((r) => (
                <tr key={r.runId}>
                  <td>{formatDateTime(r.startedAt)}</td>
                  <td>{TRIGGER_LABEL[r.trigger]}</td>
                  <td>{STATE_LABEL[r.state]}</td>
                  <td className="align-end num">{r.jobsFound}</td>
                  <td className="align-end num">{r.jobsNew}</td>
                  <td className="align-end num">{r.errors.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ) : null}
    </section>
  );
}
