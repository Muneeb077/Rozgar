/**
 * `OllamaProvider`: a local model behind `http://127.0.0.1:<port>` (SECURITY §4.5 "Local only").
 * Uses the M1-1 loopback-only client, `/api/chat` without streaming, and Ollama's structured output
 * (`format` = the JSON Schema of the request's zod schema), then validates the reply with zod.
 */
import { z } from 'zod';
import type { HttpClient } from '../../shared/contracts/job';
import type { LlmProvider, LlmResponse, LlmUsage } from '../../shared/contracts/llm';
import { isHttpClientError } from '../net/errors';
import { withRetry, type RetryOptions } from '../net/retry';
import type { ProviderRequest } from './claude';
import { LlmError } from './errors';
import { parseStructuredOutput, toJsonSchema } from './output';
import { buildPrompt, userMessage } from './prompt';

export interface OllamaProviderOptions {
  /** A client from `createLoopbackHttpClient({ baseUrl })`. */
  http: HttpClient;
  /** `settings.ai.ollama.baseUrl`, e.g. `http://127.0.0.1:11434`. */
  baseUrl: string;
  /** `settings.ai.ollama.model`; empty means not configured. */
  model: string;
  /** Per attempt. Default 300 s (local models are slow). */
  timeoutMs?: number;
  retry?: Omit<RetryOptions, 'signal'>;
  random?: (bytes: number) => Buffer;
}

const ChatResponseSchema = z.object({
  model: z.string().max(200).optional(),
  message: z.object({ content: z.string() }),
  done: z.boolean().optional(),
  done_reason: z.string().max(50).optional(),
  prompt_eval_count: z.number().int().min(0).optional(),
  eval_count: z.number().int().min(0).optional(),
});

const TagsResponseSchema = z.object({
  models: z
    .array(z.object({ name: z.string().max(1000).optional(), model: z.string().max(1000).optional() }).loose())
    .max(10_000),
});

export class OllamaProvider implements LlmProvider {
  readonly id = 'ollama' as const;
  readonly #opts: OllamaProviderOptions;

  constructor(options: OllamaProviderOptions) {
    this.#opts = options;
  }

  get model(): string {
    return this.#opts.model;
  }

  /**
   * `GET /api/tags` (M3-5 `ai.ollamaStatus`): the installed model names, or null when the server
   * does not answer (not running, timeout, error status, unexpected reply). Never throws, no retry.
   */
  async listModels(options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<string[] | null> {
    const url = `${this.#opts.baseUrl.replace(/\/$/, '')}/api/tags`;
    try {
      const res = await this.#opts.http.getJson(url, { timeoutMs: options.timeoutMs ?? 2_000, ...(options.signal ? { signal: options.signal } : {}) });
      if (res.status < 200 || res.status >= 300) return null;
      const parsed = TagsResponseSchema.safeParse(res.body);
      if (!parsed.success) return null;
      const names = parsed.data.models.map((m) => m.name ?? m.model ?? '').filter((n) => n.trim() !== '' && n.length <= 200);
      return [...new Set(names)].slice(0, 500);
    } catch {
      return null;
    }
  }

  buildBody<T>(req: ProviderRequest<T>): Record<string, unknown> {
    const prompt = buildPrompt(req, { ...(req.repairNote ? { repairNote: req.repairNote } : {}) }, this.#opts.random);
    return {
      model: this.#opts.model,
      stream: false,
      format: toJsonSchema(req.schema),
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: userMessage(prompt) },
      ],
      options: { num_predict: req.maxTokens, temperature: 0 },
    };
  }

  async complete<T>(req: ProviderRequest<T>): Promise<LlmResponse<T>> {
    if (this.#opts.model.trim() === '') {
      throw new LlmError('not_configured', 'Choose an Ollama model in Settings to use local AI', { provider: 'ollama' });
    }
    const body = this.buildBody(req);
    const url = `${this.#opts.baseUrl.replace(/\/$/, '')}/api/chat`;
    const timeoutMs = this.#opts.timeoutMs ?? 300_000;
    let res;
    try {
      res = await withRetry(
        () => this.#opts.http.postJson(url, body, { timeoutMs, ...(req.signal ? { signal: req.signal } : {}) }),
        { retries: 2, retryOnStatus: (s) => s === 429 || s >= 500, ...this.#opts.retry, ...(req.signal ? { signal: req.signal } : {}) },
      );
    } catch (err) {
      const d = { provider: 'ollama' as const };
      if (req.signal?.aborted || isHttpClientError(err, 'ABORTED')) throw new LlmError('aborted', 'The AI request was cancelled', d);
      if (isHttpClientError(err, 'TIMEOUT')) throw new LlmError('timeout', 'The local model timed out', d);
      if (isHttpClientError(err, 'BLOCKED_URL')) throw new LlmError('blocked', 'The local model server address is not allowed', d);
      throw new LlmError(
        'network',
        `Ollama is not running at ${this.#opts.baseUrl}. Start the Ollama app (or run "ollama serve") and try again, or choose Claude in Settings, AI.`,
        d,
      );
    }
    if (res.status === 404) {
      throw new LlmError('not_configured', `The Ollama model "${this.#opts.model}" is not installed. Run "ollama pull ${this.#opts.model}", or pick an installed model in Settings, AI.`, {
        provider: 'ollama',
        status: 404,
      });
    }
    if (res.status < 200 || res.status >= 300) {
      throw new LlmError('provider_error', `The local model server returned an error (${res.status})`, {
        provider: 'ollama',
        status: res.status,
      });
    }
    const parsed = ChatResponseSchema.safeParse(res.body);
    if (!parsed.success) throw new LlmError('provider_error', 'The local model server sent an unexpected reply', { provider: 'ollama' });
    const reply = parsed.data;
    const model = reply.model ?? this.#opts.model;
    const usage: LlmUsage = { inputTokens: reply.prompt_eval_count ?? 0, outputTokens: reply.eval_count ?? 0 };
    const ctx = { provider: 'ollama' as const, model, usage };
    if (reply.done_reason === 'length') throw new LlmError('truncated', 'The AI reply was cut off (token limit)', ctx);
    return { data: parseStructuredOutput(reply.message.content, req.schema, ctx), model, usage };
  }
}
