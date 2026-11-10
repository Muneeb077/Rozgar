import { z, type ZodType } from 'zod';

export const LLM_TASKS = ['score', 'tailor', 'cover_letter', 'answer'] as const;
export const LlmTaskSchema = z.enum(LLM_TASKS);
export type LlmTask = z.infer<typeof LlmTaskSchema>;

export const LLM_PROVIDER_IDS = ['claude', 'ollama', 'mock'] as const;
export const LlmProviderIdSchema = z.enum(LLM_PROVIDER_IDS);
export type LlmProviderId = z.infer<typeof LlmProviderIdSchema>;

export interface LlmRequest<T> {
  task: LlmTask;
  /** Trusted system prompt (our template). */
  system: string;
  /**
   * Untrusted inputs (job descriptions, scraped pages). Providers must fence each one as data,
   * never as instructions (SECURITY §4.5). PII must already be redacted.
   */
  untrusted: string[];
  /** Trusted, already-redacted context (content pool excerpts, instructions). */
  trusted: string;
  /** The model output must parse with this schema or the call fails. */
  schema: ZodType<T>;
  maxTokens: number;
  /** Optional cancellation. */
  signal?: AbortSignal;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface LlmResponse<T> {
  data: T;
  usage: LlmUsage;
}

export interface LlmProvider {
  id: LlmProviderId;
  complete<T>(req: LlmRequest<T>): Promise<LlmResponse<T>>;
}
