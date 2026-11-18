/**
 * "Preview what will be sent" (`ai.previewRequest`, SECURITY §4.5): the exact, redacted request a task
 * would send for this application. Previewing sends nothing.
 */
import { useState } from 'react';
import type { LlmTask } from '../../../../shared/contracts';
import { Badge, call, Dialog, ErrorState, Facts, Select, Spinner, useIpc } from '../../ui';
import { PREVIEW_TASKS } from './model';

export function AiPreview({ applicationId, open, onClose }: { applicationId: number; open: boolean; onClose: () => void }) {
  const [task, setTask] = useState<LlmTask>('tailor');
  const preview = useIpc(() => call('ai.previewRequest', { applicationId, task }), [applicationId, task], { enabled: open });
  const p = preview.data;
  return (
    <Dialog open={open} title="Preview what will be sent to the AI" onClose={onClose}>
      <div className="ai-preview" data-testid="ai-preview">
        <p className="muted">This is the request Rozgar would send for this task, after it removed your personal details. Opening it sends nothing.</p>
        <Select
          label="Task"
          value={task}
          options={PREVIEW_TASKS.map((t) => ({ value: t.task, label: t.label }))}
          onChange={setTask}
        />
        {preview.status === 'loading' || (preview.refreshing && p?.task !== task) ? (
          <Spinner label="Loading the preview" />
        ) : preview.status === 'error' ? (
          <ErrorState error={preview.error!} onRetry={preview.reload} title="The preview did not load" />
        ) : p ? (
          <>
            <Facts
              items={[
                { label: 'Provider', value: `${p.provider} (${p.model})` },
                {
                  label: 'Leaves this computer',
                  value: p.leavesMachine ? (
                    <Badge tone="progress" icon="globe">
                      Yes, sent to the provider
                    </Badge>
                  ) : (
                    <Badge tone="good" icon="lock">
                      No, runs locally
                    </Badge>
                  ),
                },
                { label: 'Personal details removed', value: String(p.redactions) },
                { label: 'Size', value: `about ${p.estimatedInputTokens.toLocaleString()} tokens in, up to ${p.maxTokens.toLocaleString()} out` },
              ]}
            />
            <h3 className="sub-title">Instructions (Rozgar’s own)</h3>
            <pre className="preview-block" tabIndex={0}>
              {p.system}
            </pre>
            <h3 className="sub-title">Your content (redacted)</h3>
            <pre className="preview-block" tabIndex={0} data-testid="preview-trusted">
              {p.trusted}
            </pre>
            {p.untrusted.map((u, i) => (
              <div key={i}>
                <h3 className="sub-title">Posting text {p.untrusted.length > 1 ? i + 1 : ''} (treated as data, never as instructions)</h3>
                <pre className="preview-block" tabIndex={0}>
                  {u}
                </pre>
              </div>
            ))}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
