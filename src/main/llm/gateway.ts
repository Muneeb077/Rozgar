/**
 * `LlmGateway` (SYSTEM_DESIGN §2 "LLM gateway", SECURITY §4.5): the only way main-process modules
 * talk to a model.
 *
 * - Picks the provider per task from `settings.ai.providerByTask`; refuses cloud providers while
 *   `localOnly` is on (also re-checked here, not only in the settings schema).
 * - Redacts PII from **every** string of a request that leaves the machine (system, trusted, each
 *   untrusted input, the repair note), then post-checks that no Profile value is left.
 * - Gets the Anthropic key per call through the injected `getSecretForUse`; never stores it.
 * - One repair retry when the output fails the schema, then a typed `invalid_output` failure.
 * - Records one usage row per billed call through the injected sink (`llm_usage` shape).
 * - `previewRequest()` returns exactly what would be sent, without sending anything.
 */
import type { HttpClient } from '../../shared/contracts/job';
import {
  AiRequestPreviewSchema,
  LLM_TASKS,
  type AiRequestPreview,
  type LlmProvider,
  type LlmProviderId,
  type LlmRequest,
  type LlmResponse,
  type LlmTask,
  type LlmUsage,
} from '../../shared/contracts/llm';
import { CLAUDE_MODEL_IDS, REMOTE_LLM_PROVIDER_IDS, type Settings } from '../../shared/contracts/settings';
import type { Logger } from '../log/logger';
import { createLoopbackHttpClient } from '../net/loopback';
import { ClaudeProvider, type ClaudeProviderOptions, type ProviderRequest } from './claude';
import { LlmError, isLlmError } from './errors';
import { MockProvider } from './mock';
import { OllamaProvider, type OllamaProviderOptions } from './ollama';
import { repairNote } from './output';
import { estimateCostUsd } from './pricing';
import { buildPrompt, estimateTokens, userMessage } from './prompt';
import { createPiiRedactor, type RedactionRules } from './redact';

export type AiSettings = Settings['ai'];

/** One `llm_usage` row (SYSTEM_DESIGN §6). */
export interface LlmUsageRecord {
  /** ISO-8601 UTC. */
  at: string;
  task: LlmTask;
  provider: LlmProviderId;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  estimatedCostUsd: number;
}

export type LlmUsageSink = (row: LlmUsageRecord) => void | Promise<void>;

export interface LlmGatewayDeps {
  getAiSettings: () => AiSettings;
  /** `secrets.getForUse`; only `anthropic_api_key` is ever requested. */
  getSecretForUse: (name: 'anthropic_api_key') => Promise<string | null>;
  /** Profile values and extra patterns to redact; read for every call. */
  getRedactionRules?: () => RedactionRules | Promise<RedactionRules>;
  recordUsage?: LlmUsageSink;
  /** The M1-1 HttpClient for Claude (`core.http`). Required when a task uses Claude. */
  http?: HttpClient;
  /** Loopback client factory for Ollama; default `createLoopbackHttpClient`. */
  createOllamaHttp?: (baseUrl: string) => HttpClient;
  appVersion?: string;
  claude?: Omit<ClaudeProviderOptions, 'http' | 'getApiKey'>;
  ollama?: Pick<OllamaProviderOptions, 'timeoutMs' | 'retry' | 'random'>;
  /** Replace a provider (tests, or the mock provider in development). */
  providers?: Partial<Record<LlmProviderId, LlmProvider>>;
  log?: Logger;
  now?: () => Date;
}

export const LLM_REQUEST_LIMITS = {
  systemChars: 100_000,
  trustedChars: 200_000,
  untrustedItems: 20,
  untrustedChars: 200_000,
  maxTokens: 128_000,
} as const;

export interface LlmGateway {
  /** Runs one structured completion for `req.task` on the configured provider. */
  complete<T>(req: LlmRequest<T>): Promise<LlmResponse<T>>;
  /** What `complete(req)` would send (after redaction). Sends nothing. */
  previewRequest(req: LlmRequest<unknown>): Promise<AiRequestPreview>;
  /**
   * `ai.ollamaStatus` (M3-5): asks the Ollama server from `settings.ai.ollama.baseUrl` (loopback
   * client only) for its models. Never throws: anything but a good reply is `reachable: false`.
   */
  ollamaStatus(options?: { timeoutMs?: number }): Promise<OllamaStatus>;
}

export interface OllamaStatus {
  reachable: boolean;
  models: string[];
}

/** `ai.ollamaStatus` timeout: the status line must not hang the screen. */
export const OLLAMA_STATUS_TIMEOUT_MS = 2_000;

const isRemote = (id: LlmProviderId) => (REMOTE_LLM_PROVIDER_IDS as readonly string[]).includes(id);

function validate(req: LlmRequest<unknown>): void {
  const L = LLM_REQUEST_LIMITS;
  const ok =
    typeof req.system === 'string' &&
    typeof req.trusted === 'string' &&
    Array.isArray(req.untrusted) &&
    req.system.length <= L.systemChars &&
    req.trusted.length <= L.trustedChars &&
    req.untrusted.length <= L.untrustedItems &&
    req.untrusted.every((u) => typeof u === 'string' && u.length <= L.untrustedChars) &&
    Number.isInteger(req.maxTokens) &&
    req.maxTokens >= 1 &&
    req.maxTokens <= L.maxTokens &&
    typeof req.schema?.safeParse === 'function';
  if (!ok) throw new LlmError('bad_request', 'The AI request is too large or malformed');
}

export function createLlmGateway(deps: LlmGatewayDeps): LlmGateway {
  const log = deps.log?.child('llm');
  const now = deps.now ?? (() => new Date());
  let claude: { key: string; provider: ClaudeProvider } | null = null;
  let ollama: { key: string; provider: OllamaProvider } | null = null;

  /** The Claude provider for the current `ai.claudeModelByTask` (B1-01); rebuilt when it changes. */
  function claudeProvider(settings: AiSettings): ClaudeProvider {
    if (!deps.http) throw new LlmError('not_configured', 'Claude is not available in this build', { provider: 'claude' });
    const modelByTask: Partial<Record<LlmTask, string>> = { ...deps.claude?.modelByTask };
    for (const task of LLM_TASKS) {
      const chosen = settings.claudeModelByTask?.[task];
      // Settings are validated against CLAUDE_MODEL_IDS; re-check so a bad value never reaches the API.
      if (chosen && (CLAUDE_MODEL_IDS as readonly string[]).includes(chosen)) modelByTask[task] = chosen;
    }
    const key = LLM_TASKS.map((t) => modelByTask[t] ?? '').join('\n');
    if (claude?.key !== key) {
      claude = {
        key,
        provider: new ClaudeProvider({
          ...deps.claude,
          modelByTask,
          http: deps.http,
          getApiKey: () => deps.getSecretForUse('anthropic_api_key'),
        }),
      };
    }
    return claude.provider;
  }

  function ollamaProvider(settings: AiSettings): OllamaProvider {
    const { baseUrl, model } = settings.ollama;
    const key = `${baseUrl}\n${model}`;
    if (ollama?.key !== key) {
      const http = deps.createOllamaHttp
        ? deps.createOllamaHttp(baseUrl)
        : createLoopbackHttpClient({ baseUrl, version: deps.appVersion ?? '0.0.0' });
      ollama = { key, provider: new OllamaProvider({ ...deps.ollama, http, baseUrl, model }) };
    }
    return ollama.provider;
  }

  function resolve(task: LlmTask): { id: LlmProviderId; provider: LlmProvider; model: string } {
    const settings = deps.getAiSettings();
    const id = settings.providerByTask[task];
    if (settings.localOnly && isRemote(id)) {
      throw new LlmError('local_only', 'Local-only mode is on: cloud AI is disabled', { provider: id });
    }
    const override = deps.providers?.[id];
    if (override) {
      const model = override instanceof MockProvider ? override.model : override instanceof ClaudeProvider ? override.modelFor(task) : id;
      return { id, provider: override, model };
    }
    switch (id) {
      case 'claude': {
        const p = claudeProvider(settings);
        return { id, provider: p, model: p.modelFor(task) };
      }
      case 'ollama': {
        const p = ollamaProvider(settings);
        return { id, provider: p, model: p.model };
      }
      default:
        throw new LlmError('not_configured', 'The mock AI provider is not available', { provider: id });
    }
  }

  async function redactRequest<T>(req: LlmRequest<T>, remote: boolean): Promise<{ req: LlmRequest<T>; count: number; redact: (s: string) => string }> {
    if (!remote) return { req, count: 0, redact: (s) => s };
    const redactor = createPiiRedactor(deps.getRedactionRules ? await deps.getRedactionRules() : {});
    let count = 0;
    const redact = (s: string) => {
      const r = redactor.redact(s);
      count += r.count;
      if (redactor.leftovers(r.text).length > 0) {
        throw new LlmError('redaction_failed', 'Personal data could not be removed from the AI request; nothing was sent');
      }
      return r.text;
    };
    const out: LlmRequest<T> = {
      ...req,
      system: redact(req.system),
      trusted: redact(req.trusted),
      untrusted: req.untrusted.map(redact),
    };
    return { req: out, count, redact };
  }

  async function record(task: LlmTask, provider: LlmProviderId, model: string, usage: LlmUsage): Promise<void> {
    if (!deps.recordUsage) return;
    const row: LlmUsageRecord = {
      at: now().toISOString(),
      task,
      provider,
      model: model.slice(0, 100),
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens ?? 0,
      cacheWriteTokens: usage.cacheWriteTokens ?? 0,
      estimatedCostUsd: provider === 'claude' ? estimateCostUsd(model, usage) : 0,
    };
    try {
      await deps.recordUsage(row);
    } catch (err) {
      log?.warn('llm usage could not be recorded', { error: err });
    }
  }

  return {
    async complete<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      validate(req);
      const { id, provider } = resolve(req.task);
      const remote = isRemote(id);
      const { req: outgoing, redact } = await redactRequest(req, remote);

      let attempt: ProviderRequest<T> = outgoing;
      for (let n = 0; ; n++) {
        const started = Date.now();
        try {
          const res = await provider.complete(attempt);
          await record(req.task, id, res.model, res.usage);
          log?.info('llm call', { task: req.task, provider: id, model: res.model, ...res.usage, ms: Date.now() - started, attempt: n + 1 });
          return res;
        } catch (err) {
          const e = isLlmError(err) ? err : new LlmError('provider_error', 'The AI request failed', { provider: id });
          if (e.usage) await record(req.task, id, e.model ?? id, e.usage);
          log?.warn('llm call failed', { task: req.task, provider: id, code: e.code, status: e.status, ms: Date.now() - started, attempt: n + 1 });
          if (e.code === 'invalid_output' && n === 0 && !req.signal?.aborted) {
            attempt = { ...outgoing, repairNote: redact(repairNote(e.issues ?? [])) };
            continue;
          }
          throw e;
        }
      }
    },

    async previewRequest(req) {
      validate(req);
      const { id, model } = resolve(req.task);
      const remote = isRemote(id);
      const { req: outgoing, count } = await redactRequest(req, remote);
      const prompt = buildPrompt(outgoing);
      return AiRequestPreviewSchema.parse({
        task: req.task,
        provider: id,
        model: model.slice(0, 100),
        leavesMachine: remote,
        system: outgoing.system,
        trusted: outgoing.trusted,
        untrusted: outgoing.untrusted,
        redactions: count,
        estimatedInputTokens: estimateTokens(prompt.system, userMessage(prompt)),
        maxTokens: req.maxTokens,
      });
    },

    async ollamaStatus(options = {}) {
      try {
        const models = await ollamaProvider(deps.getAiSettings()).listModels({ timeoutMs: options.timeoutMs ?? OLLAMA_STATUS_TIMEOUT_MS });
        return models === null ? { reachable: false, models: [] } : { reachable: true, models };
      } catch (err) {
        // A base URL that is not loopback (refused by the loopback client) or unreadable settings.
        log?.warn('ollama status failed', { error: err instanceof Error ? err.name : 'unknown' });
        return { reachable: false, models: [] };
      }
    },
  };
}
