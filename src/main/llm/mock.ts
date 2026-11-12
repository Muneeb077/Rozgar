/**
 * `MockProvider`: deterministic, offline provider for tests and development. It builds the same
 * fenced prompt as the real providers, hands it to a responder, and validates the responder's
 * output with the request's schema exactly like a real model reply.
 */
import type { LlmProvider, LlmResponse, LlmTask } from '../../shared/contracts/llm';
import type { ProviderRequest } from './claude';
import { LlmError } from './errors';
import { parseStructuredOutput } from './output';
import { buildPrompt, estimateTokens, userMessage, type BuiltPrompt } from './prompt';

export interface MockCall {
  req: ProviderRequest<unknown>;
  prompt: BuiltPrompt;
  /** The user message as one string. */
  user: string;
}

/**
 * Returns the raw model output: a string is used as the reply text, anything else is
 * JSON-serialized. Throwing an `LlmError` simulates a provider failure.
 */
export type MockResponder = (call: MockCall) => unknown;

export interface MockProviderOptions {
  model?: string;
  random?: (bytes: number) => Buffer;
}

export class MockProvider implements LlmProvider {
  readonly id = 'mock' as const;
  readonly calls: MockCall[] = [];
  readonly #respond: MockResponder;
  readonly #opts: MockProviderOptions;

  constructor(respond: MockResponder | Partial<Record<LlmTask, unknown>>, options: MockProviderOptions = {}) {
    this.#respond = typeof respond === 'function' ? (respond) : (call) => respond[call.req.task];
    this.#opts = options;
  }

  get model(): string {
    return this.#opts.model ?? 'mock';
  }

  async complete<T>(req: ProviderRequest<T>): Promise<LlmResponse<T>> {
    if (req.signal?.aborted) throw new LlmError('aborted', 'The AI request was cancelled', { provider: 'mock' });
    const prompt = buildPrompt(req, { ...(req.repairNote ? { repairNote: req.repairNote } : {}) }, this.#opts.random);
    const call: MockCall = { req: req, prompt, user: userMessage(prompt) };
    this.calls.push(call);
    const raw = await Promise.resolve(this.#respond(call));
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw ?? null);
    const usage = { inputTokens: estimateTokens(prompt.system, call.user), outputTokens: estimateTokens(text) };
    const data = parseStructuredOutput(text, req.schema, { provider: 'mock', model: this.model, usage });
    return { data, model: this.model, usage };
  }
}
