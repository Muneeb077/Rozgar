/**
 * Is Ollama running on this computer, and which models does it have? (`ai.ollamaStatus`, M3-5.)
 * Main asks the saved address only (loopback), with a short timeout, and never fails: "not running"
 * is a status. Used in Settings, AI and in the first-run setup.
 */
import { useEffect } from 'react';
import type { OllamaStatus } from '../../../../shared/contracts';
import { Badge, Button, call, plural, Spinner, useIpc } from '../../ui';

export function OllamaStatusLine({ address, onStatus }: { address: string; onStatus?: (status: OllamaStatus) => void }) {
  const status = useIpc(() => call('ai.ollamaStatus'), [address]);
  const data = status.data;
  useEffect(() => {
    if (data && onStatus) onStatus(data);
  }, [data, onStatus]);

  return (
    <div className="ollama-status" data-testid="ollama-status" role="status" aria-live="polite">
      {status.status === 'loading' || (status.refreshing && !data) ? (
        <span className="settings-muted">
          <Spinner size={14} label={null} /> Checking Ollama at {address}…
        </span>
      ) : data?.reachable ? (
        <span>
          <Badge tone="good" icon="check">
            Ollama is running
          </Badge>{' '}
          {data.models.length > 0 ? (
            <>
              {plural(data.models.length, 'model')} installed: <span className="ollama-models">{data.models.join(', ')}</span>
            </>
          ) : (
            <>No models installed yet. In a terminal, run “ollama pull llama3.1:8b”, then check again.</>
          )}
        </span>
      ) : (
        <span>
          <Badge tone="waiting" icon="alert">
            Ollama is not running
          </Badge>{' '}
          Nothing answered at {address}. Install Ollama from ollama.com, start it, then check again.
        </span>
      )}{' '}
      <Button size="sm" variant="ghost" icon="refresh" onClick={status.reload} busy={status.refreshing}>
        Check again
      </Button>
    </div>
  );
}
