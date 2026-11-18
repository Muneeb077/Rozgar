/**
 * AI: local-only switch, provider and Claude model per task, the Ollama address and model. Saving a
 * change that lets text leave the machine first shows a summary of Anthropic's data terms; main then
 * asks the OS to confirm it is the user (`settings.cloudAi`).
 */
import { useState } from 'react';
import type { ClaudeModelId, LlmProviderId, LlmTask, Settings } from '../../../../shared/contracts';
import { Badge, call, Checkbox, ConfirmDialog, Icon, openExternal, Select, TextInput, useAction, useToast } from '../../ui';
import {
  CLAUDE_MODEL_LABELS,
  DEFAULT_MODEL_BY_TASK,
  enablesCloudAi,
  PROVIDER_LABELS,
  reauthHint,
  TASK_LABELS,
  TASKS,
  usesCloud,
  withLocalOnly,
  type AiSettings,
} from './model';
import { OllamaStatusLine } from './OllamaStatus';
import { Group, SaveBar } from './parts';

export const ANTHROPIC_TERMS_URL = 'https://www.anthropic.com/legal/commercial-terms';

export interface AiPanelProps {
  saved: AiSettings;
  draft: AiSettings;
  dirty: boolean;
  anthropicConfigured: boolean;
  onChange: (next: AiSettings) => void;
  onDiscard: () => void;
  onSaved: (settings: Settings) => void;
  onGoToKeys: () => void;
}

const MODEL_IDS = Object.keys(CLAUDE_MODEL_LABELS) as ClaudeModelId[];
const OLLAMA_URL = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/?$/;

/** The cloud data terms, in short (SECURITY §4.5). Shown before cloud AI is turned on. */
export function CloudTerms() {
  const toast = useToast();
  return (
    <div className="settings-terms" data-testid="cloud-terms">
      <p>
        With cloud AI on, Rozgar sends your resume content and the job text to Anthropic's API. Before anything leaves this
        computer it removes your phone, email, address, salary expectation, work authorization and self-identification.
      </p>
      <ul>
        <li>Under Anthropic's commercial terms, API data is not used to train its models.</li>
        <li>Anthropic keeps API requests for a limited time to check for abuse, then deletes them.</li>
        <li>You pay Anthropic for what you use; see AI usage for Rozgar's estimate.</li>
      </ul>
      <p>
        These terms can change. Read Anthropic's current terms before turning this on.{' '}
        <button
          type="button"
          className="link-btn"
          onClick={() =>
            void openExternal(ANTHROPIC_TERMS_URL).then(
              (opened) => (opened ? undefined : toast('The page was not opened.')),
              () => toast({ tone: 'error', message: 'The page could not be opened.' }),
            )
          }
        >
          <Icon name="external" size={13} /> Anthropic's commercial terms
        </button>
      </p>
    </div>
  );
}

export function AiPanel({ saved, draft, dirty, anthropicConfigured, onChange, onDiscard, onSaved, onGoToKeys }: AiPanelProps) {
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const urlValid = OLLAMA_URL.test(draft.ollama.baseUrl) && Number(OLLAMA_URL.exec(draft.ollama.baseUrl)?.[1]) <= 65_535 && Number(OLLAMA_URL.exec(draft.ollama.baseUrl)?.[1]) >= 1;
  const modelValid = draft.ollama.model.length <= 100;
  const providerOptions = (Object.keys(PROVIDER_LABELS) as LlmProviderId[])
    .filter((p) => !(draft.localOnly && p === 'claude'))
    // The test provider exists for automated tests; only listed when something already uses it.
    .filter((p) => p !== 'mock' || TASKS.some((t) => draft.providerByTask[t] === 'mock' || saved.providerByTask[t] === 'mock'))
    .map((value) => ({ value, label: PROVIDER_LABELS[value] }));
  const ollamaUsed = TASKS.some((t) => draft.providerByTask[t] === 'ollama');

  const save = useAction(async () => {
    const settings = await call('settings.set', { ai: draft });
    onSaved(settings);
    setConfirming(false);
    toast({ tone: 'success', message: 'AI settings saved.' });
  }, { onError: () => setConfirming(false) });

  const onSave = () => {
    save.reset();
    if (enablesCloudAi(saved, draft)) setConfirming(true);
    else void save.run();
  };

  const setProvider = (task: LlmTask, p: LlmProviderId) => onChange({ ...draft, providerByTask: { ...draft.providerByTask, [task]: p } });
  const setModel = (task: LlmTask, m: ClaudeModelId | 'default') => {
    const claudeModelByTask = { ...draft.claudeModelByTask };
    if (m === 'default') delete claudeModelByTask[task];
    else claudeModelByTask[task] = m;
    onChange({ ...draft, claudeModelByTask });
  };

  return (
    <div className="settings-stack">
      <Group title="Where AI runs" description="Rozgar uses AI to score jobs, tailor your resume and write letters and answers.">
        <Checkbox
          label="Local only: keep everything on this computer"
          hint="Every task runs on Ollama on this computer. Nothing is sent to a cloud AI."
          checked={draft.localOnly}
          onChange={(on) => onChange(withLocalOnly(draft, on))}
        />
        <p className="settings-state" data-testid="ai-mode">
          {usesCloud(draft) ? (
            <Badge tone="info" icon="globe">
              Some tasks use cloud AI
            </Badge>
          ) : (
            <Badge tone="good" icon="lock">
              Nothing leaves this computer
            </Badge>
          )}
          {usesCloud(draft) && !anthropicConfigured ? (
            <span className="settings-inline-warn">
              Claude needs an Anthropic API key.{' '}
              <button type="button" className="link-btn" onClick={onGoToKeys}>
                Add it in Keys &amp; connections
              </button>
            </span>
          ) : null}
        </p>
      </Group>

      <Group title="AI per task" description="Pick a provider for each task. Claude models differ in quality and cost.">
        <table className="table settings-task-table">
          <caption className="visually-hidden">Provider and model for each AI task</caption>
          <thead>
            <tr>
              <th scope="col">Task</th>
              <th scope="col">Provider</th>
              <th scope="col">Claude model</th>
            </tr>
          </thead>
          <tbody>
            {TASKS.map((task) => {
              const provider = draft.providerByTask[task];
              return (
                <tr key={task}>
                  <th scope="row">{TASK_LABELS[task]}</th>
                  <td>
                    <Select hideLabel label={`Provider for ${TASK_LABELS[task].toLowerCase()}`} value={provider} options={providerOptions} onChange={(p) => setProvider(task, p)} />
                  </td>
                  <td>
                    {provider === 'claude' ? (
                      <Select
                        hideLabel
                        label={`Claude model for ${TASK_LABELS[task].toLowerCase()}`}
                        value={draft.claudeModelByTask[task] ?? 'default'}
                        options={[
                          { value: 'default' as const, label: `Default: ${CLAUDE_MODEL_LABELS[DEFAULT_MODEL_BY_TASK[task]]}` },
                          ...MODEL_IDS.map((value) => ({ value, label: CLAUDE_MODEL_LABELS[value] })),
                        ]}
                        onChange={(m) => setModel(task, m)}
                      />
                    ) : (
                      <span className="settings-muted">{provider === 'ollama' ? 'Uses the Ollama model below' : 'Not used'}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Group>

      <Group
        title="Ollama on this computer"
        description={
          ollamaUsed
            ? 'Rozgar connects to Ollama when a task runs. If Ollama is not running, that task stops and says so.'
            : 'Used for tasks set to Ollama, and for everything in local-only mode.'
        }
      >
        <OllamaStatusLine address={saved.ollama.baseUrl} />
        <div className="settings-grid">
          <TextInput
            label="Ollama address"
            hint="Must be on this computer: http://127.0.0.1 and a port."
            value={draft.ollama.baseUrl}
            onChange={(e) => onChange({ ...draft, ollama: { ...draft.ollama, baseUrl: e.target.value.trim() } })}
            error={urlValid ? undefined : 'Use http://127.0.0.1:<port>, for example http://127.0.0.1:11434.'}
            spellCheck={false}
          />
          <TextInput
            label="Ollama model"
            hint="The model name as Ollama lists it, for example llama3.1:8b."
            value={draft.ollama.model}
            onChange={(e) => onChange({ ...draft, ollama: { ...draft.ollama, model: e.target.value } })}
            error={modelValid ? undefined : 'Use at most 100 characters.'}
            spellCheck={false}
          />
        </div>
      </Group>

      {usesCloud(draft) ? (
        <Group title="About cloud AI">
          <CloudTerms />
        </Group>
      ) : null}

      <SaveBar dirty={dirty} busy={save.pending} error={save.error} invalid={!urlValid || !modelValid} onSave={onSave} onDiscard={() => {
        save.reset();
        onDiscard();
      }} />

      <ConfirmDialog
        open={confirming}
        title="Turn on cloud AI?"
        confirmLabel="Turn on cloud AI"
        busy={save.pending}
        onConfirm={() => void save.run()}
        onCancel={() => setConfirming(false)}
      >
        <CloudTerms />
        <p className="settings-reauth">
          <Icon name="lock" size={14} /> {reauthHint()} If you cancel, nothing changes.
        </p>
      </ConfirmDialog>
    </div>
  );
}
