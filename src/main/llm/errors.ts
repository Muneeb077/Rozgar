/**
 * Typed failures of the LLM gateway. Messages are user-facing and never contain prompt text, model
 * output, API keys or URLs.
 */
import type { LlmProviderId, LlmUsage } from '../../shared/contracts/llm';

export const LLM_ERROR_CODES = [
  /** `localOnly` is on and the task is routed to a cloud provider. */
  'local_only',
  /** Missing API key, missing Ollama model, unknown provider. */
  'not_configured',
  /** The request itself is invalid (sizes, schema not representable as JSON Schema). */
  'bad_request',
  /** A redaction post-check found a sensitive value still present. Nothing was sent. */
  'redaction_failed',
  /** The model's output did not parse or did not match the schema (after the repair retry). */
  'invalid_output',
  /** The model stopped at `max_tokens`. */
  'truncated',
  /** The model declined (`stop_reason: "refusal"`). */
  'refused',
  /** 401/403 from the provider. */
  'auth',
  /** 429 after retries. */
  'rate_limited',
  /** Any other provider HTTP error. */
  'provider_error',
  /** The URL/host was refused by the network policy. */
  'blocked',
  'network',
  'timeout',
  /** The caller's AbortSignal fired. */
  'aborted',
] as const;
export type LlmErrorCode = (typeof LLM_ERROR_CODES)[number];

/** One schema problem: a JSON path and the validator's message (no input values). */
export interface LlmOutputIssue {
  path: string;
  message: string;
}

export interface LlmErrorDetails {
  provider?: LlmProviderId;
  /** The model that produced the failed output, when a call was billed. */
  model?: string;
  /** Tokens spent on the failed call, so the gateway can still record usage. */
  usage?: LlmUsage;
  issues?: LlmOutputIssue[];
  /** Provider HTTP status, when there was one. */
  status?: number;
}

export class LlmError extends Error {
  readonly provider: LlmProviderId | undefined;
  readonly model: string | undefined;
  readonly usage: LlmUsage | undefined;
  readonly issues: LlmOutputIssue[] | undefined;
  readonly status: number | undefined;

  constructor(
    readonly code: LlmErrorCode,
    message: string,
    details: LlmErrorDetails = {},
  ) {
    super(message);
    this.name = 'LlmError';
    this.provider = details.provider;
    this.model = details.model;
    this.usage = details.usage;
    this.issues = details.issues;
    this.status = details.status;
  }
}

export function isLlmError(err: unknown, code?: LlmErrorCode): err is LlmError {
  return err instanceof LlmError && (code === undefined || err.code === code);
}
