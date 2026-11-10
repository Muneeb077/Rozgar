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
  /** Prompt-cache hits billed at the cache-read rate (B0-A04). Omitted when the provider has no cache. */
  cacheReadTokens?: number;
  /** Tokens written to the prompt cache. Omitted when the provider has no cache. */
  cacheWriteTokens?: number;
}

export interface LlmResponse<T> {
  data: T;
  /** The model that actually answered (e.g. the Claude model id or the Ollama model name). */
  model: string;
  usage: LlmUsage;
}

export interface LlmProvider {
  id: LlmProviderId;
  complete<T>(req: LlmRequest<T>): Promise<LlmResponse<T>>;
}

// ---------------------------------------------------------------------------------------------
// Observability: AI usage (SYSTEM_DESIGN §6) and request preview (SECURITY §4.5) — B0-A03
// ---------------------------------------------------------------------------------------------

const CountSchema = z.number().int().min(0);

/** `ai.usage` input: an inclusive range of local calendar days (at most 366 days). */
export const AiUsageRangeSchema = z
  .object({ from: z.iso.date(), to: z.iso.date() })
  .strict()
  .refine((r) => r.from <= r.to, { message: 'from must be <= to', path: ['from'] })
  .refine((r) => Date.parse(r.to) - Date.parse(r.from) <= 366 * 86_400_000, {
    message: 'range is limited to 366 days',
    path: ['to'],
  });
export type AiUsageRange = z.infer<typeof AiUsageRangeSchema>;

/** Aggregated usage for one day x provider x model x task. */
export const AiUsageRowSchema = z.object({
  day: z.iso.date(),
  provider: LlmProviderIdSchema,
  model: z.string().max(100),
  task: LlmTaskSchema,
  requests: CountSchema,
  inputTokens: CountSchema,
  outputTokens: CountSchema,
  cacheReadTokens: CountSchema,
  cacheWriteTokens: CountSchema,
  /** Estimated cost in USD from the built-in price table; 0 for local providers. */
  estimatedCostUsd: z.number().min(0),
});
export type AiUsageRow = z.infer<typeof AiUsageRowSchema>;

export const AiUsageReportSchema = z.object({
  rows: z.array(AiUsageRowSchema).max(10_000),
  totalEstimatedCostUsd: z.number().min(0),
});
export type AiUsageReport = z.infer<typeof AiUsageReportSchema>;

/** `ai.previewRequest` input: which prepared application and which task to preview. */
export const AiPreviewRequestInputSchema = z
  .object({ applicationId: z.number().int().positive(), task: LlmTaskSchema })
  .strict();
export type AiPreviewRequestInput = z.infer<typeof AiPreviewRequestInputSchema>;

/**
 * Exactly what would be sent to the provider, after PII redaction (SECURITY §4.5 "preview AI
 * request"). Previewing sends nothing.
 */
export const AiRequestPreviewSchema = z.object({
  task: LlmTaskSchema,
  provider: LlmProviderIdSchema,
  model: z.string().max(100),
  /** False for Ollama/mock: the content never leaves the machine. */
  leavesMachine: z.boolean(),
  system: z.string().max(100_000),
  trusted: z.string().max(200_000),
  untrusted: z.array(z.string().max(200_000)).max(20),
  /** How many PII spans the redactor replaced. */
  redactions: CountSchema,
  estimatedInputTokens: CountSchema,
  maxTokens: CountSchema,
});
export type AiRequestPreview = z.infer<typeof AiRequestPreviewSchema>;
