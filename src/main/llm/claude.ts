/**
 * `ClaudeProvider` (SYSTEM_DESIGN §2, SECURITY §4.5): the official Anthropic TypeScript SDK with
 *
 * - its transport replaced by `createAnthropicFetch` (only `https://api.anthropic.com` Messages API,
 *   through the M1-1 HttpClient; SDK retries off, Rozgar's retry/backoff instead);
 * - the base URL, API key and logging pinned, so `ANTHROPIC_BASE_URL`, profiles and auth tokens from
 *   the environment are never used and the SDK never logs;
 * - structured outputs (`output_config.format` from the zod schema), validated again with zod;
 * - no tools, no streaming; adaptive thinking (the models' default) with optional per-task effort;
 * - prompt caching on the stable prefix (system prompt, trusted context);
 * - the server-side refusal fallback (`fallbacks: "default"`) on models that support it.
 *
 * The API key is fetched for each call and only lives in the per-call SDK client.
 */
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { HttpClient } from '../../shared/contracts/job';
import type { LlmProvider, LlmRequest, LlmResponse, LlmTask, LlmUsage } from '../../shared/contracts/llm';
import { isHttpClientError, type HttpClientError } from '../net/errors';
import type { RetryOptions } from '../net/retry';
import { ANTHROPIC_ORIGIN, createAnthropicFetch } from './anthropic-fetch';
import { LlmError } from './errors';
import { parseStructuredOutput } from './output';
import { DEFAULT_CLAUDE_MODEL_BY_TASK, SERVER_FALLBACK_BETA, SERVER_FALLBACK_MODELS } from './pricing';
import { buildPrompt, type PromptExtras } from './prompt';

export type ClaudeEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ClaudeProviderOptions {
  /** The M1-1 HttpClient (`core.http`). Must allow `api.anthropic.com` (it does by default). */
  http: HttpClient;
  /** Returns the API key for one call (`secrets.getForUse('anthropic_api_key')`). */
  getApiKey: () => Promise<string | null>;
  modelByTask?: Partial<Record<LlmTask, string>>;
  /** Unset: the model's default effort. */
  effortByTask?: Partial<Record<LlmTask, ClaudeEffort>>;
  /** Server-side refusal fallback on models that support it. Default true. */
  refusalFallback?: boolean;
  /** Per HTTP attempt. Default 180 s. */
  timeoutMs?: number;
  retry?: Omit<RetryOptions, 'signal'>;
  random?: (bytes: number) => Buffer;
}

/** Internal request shape: the contract request plus the gateway's repair note. */
export type ProviderRequest<T> = LlmRequest<T> & PromptExtras;

const SILENT_LOGGER = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

type CreateParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type ContentBlock = Anthropic.Beta.Messages.BetaTextBlockParam;

function httpCause(err: unknown): HttpClientError | null {
  let cur: unknown = err;
  for (let i = 0; i < 5 && cur instanceof Error; i++) {
    if (isHttpClientError(cur)) return cur;
    cur = cur.cause;
  }
  return null;
}

function mapSdkError(err: unknown, signal: AbortSignal | undefined): LlmError {
  if (err instanceof LlmError) return err;
  const d = { provider: 'claude' as const };
  if (signal?.aborted || err instanceof Anthropic.APIUserAbortError) return new LlmError('aborted', 'The AI request was cancelled', d);
  const http = httpCause(err);
  if (http) {
    if (http.code === 'ABORTED') return new LlmError('aborted', 'The AI request was cancelled', d);
    if (http.code === 'TIMEOUT') return new LlmError('timeout', 'The AI request timed out', d);
    if (http.code === 'BLOCKED_HOST' || http.code === 'BLOCKED_URL' || http.code === 'BLOCKED_ADDRESS') {
      return new LlmError('blocked', 'The AI request was blocked by the network policy', d);
    }
    return new LlmError('network', 'The Claude API could not be reached', d);
  }
  if (err instanceof Anthropic.APIConnectionTimeoutError) return new LlmError('timeout', 'The AI request timed out', d);
  if (err instanceof Anthropic.APIConnectionError) return new LlmError('network', 'The Claude API could not be reached', d);
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new LlmError('auth', 'The Anthropic API key was rejected', { ...d, status: err.status });
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new LlmError('rate_limited', 'The Claude API rate limit was reached; try again later', { ...d, status: err.status });
  }
  if (err instanceof Anthropic.APIError) {
    const status = typeof err.status === 'number' ? err.status : undefined;
    return new LlmError('provider_error', `The Claude API returned an error${status ? ` (${status})` : ''}`, {
      ...d,
      ...(status ? { status } : {}),
    });
  }
  return new LlmError('provider_error', 'The Claude request failed', d);
}

export class ClaudeProvider implements LlmProvider {
  readonly id = 'claude' as const;
  readonly #opts: ClaudeProviderOptions;

  constructor(options: ClaudeProviderOptions) {
    this.#opts = options;
  }

  modelFor(task: LlmTask): string {
    return this.#opts.modelByTask?.[task] ?? DEFAULT_CLAUDE_MODEL_BY_TASK[task];
  }

  /** The exact Messages API body for a request (exported for tests and previews). */
  buildParams<T>(req: ProviderRequest<T>): CreateParams {
    const model = this.modelFor(req.task);
    const prompt = buildPrompt(req, { ...(req.repairNote ? { repairNote: req.repairNote } : {}) }, this.#opts.random);
    let format: Anthropic.Beta.Messages.BetaJSONOutputFormat;
    try {
      const f = zodOutputFormat(req.schema);
      format = { type: 'json_schema', schema: f.schema };
    } catch {
      throw new LlmError('bad_request', 'The output schema cannot be expressed as JSON Schema', { provider: 'claude' });
    }
    const content: ContentBlock[] = [];
    if (prompt.trusted !== '') content.push({ type: 'text', text: prompt.trusted, cache_control: { type: 'ephemeral' } });
    if (prompt.untrusted !== '') content.push({ type: 'text', text: prompt.untrusted });
    if (content.length === 0) content.push({ type: 'text', text: 'Respond now.' });
    const effort = this.#opts.effortByTask?.[req.task];
    const fallback = (this.#opts.refusalFallback ?? true) && SERVER_FALLBACK_MODELS.has(model);
    return {
      model,
      max_tokens: req.maxTokens,
      system: [{ type: 'text', text: prompt.system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content }],
      output_config: { format, ...(effort ? { effort } : {}) },
      ...(fallback ? { betas: [SERVER_FALLBACK_BETA], fallbacks: 'default' as const } : {}),
    };
  }

  async complete<T>(req: ProviderRequest<T>): Promise<LlmResponse<T>> {
    const params = this.buildParams(req);
    const apiKey = await this.#opts.getApiKey();
    if (!apiKey) throw new LlmError('not_configured', 'Add an Anthropic API key in Settings to use Claude', { provider: 'claude' });
    const timeoutMs = this.#opts.timeoutMs ?? 180_000;
    const client = new Anthropic({
      apiKey,
      authToken: null,
      baseURL: ANTHROPIC_ORIGIN,
      fetch: createAnthropicFetch({ http: this.#opts.http, apiKey, timeoutMs, ...(this.#opts.retry ? { retry: this.#opts.retry } : {}) }),
      maxRetries: 0,
      // Explicit so the SDK never refuses a large non-streaming max_tokens; per-attempt limits are ours.
      timeout: timeoutMs * 6,
      logLevel: 'off',
      logger: SILENT_LOGGER,
      defaultHeaders: {},
    });

    let message: Anthropic.Beta.Messages.BetaMessage;
    try {
      message = await client.beta.messages.create(params, { ...(req.signal ? { signal: req.signal } : {}) });
    } catch (err) {
      throw mapSdkError(err, req.signal);
    }

    const model = message.model;
    const usage: LlmUsage = {
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens,
      cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0,
    };
    const ctx = { provider: 'claude' as const, model, usage };
    if (message.stop_reason === 'refusal') throw new LlmError('refused', 'Claude declined this request', ctx);
    if (message.stop_reason === 'max_tokens') throw new LlmError('truncated', 'The AI reply was cut off (token limit)', ctx);
    if (message.stop_reason !== 'end_turn' && message.stop_reason !== 'stop_sequence') {
      throw new LlmError('invalid_output', 'The model did not return a final answer', {
        ...ctx,
        issues: [{ path: '(root)', message: 'Unexpected stop reason' }],
      });
    }
    let text = '';
    for (const block of message.content) {
      if (block.type === 'text') text += block.text;
      else if (block.type === 'thinking' || block.type === 'redacted_thinking' || block.type === 'fallback') continue;
      else {
        // Rozgar defines no tools: any tool call is out of contract.
        throw new LlmError('invalid_output', 'The model returned content Rozgar does not accept', {
          ...ctx,
          issues: [{ path: '(root)', message: `Unexpected ${block.type} block` }],
        });
      }
    }
    const data = parseStructuredOutput(text, req.schema, ctx);
    return { data, model, usage };
  }
}
