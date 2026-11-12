/**
 * Claude model defaults and the one price table used for cost estimates (SYSTEM_DESIGN §6).
 *
 * Source: the `claude-api` skill's model table (cached 2026-11-03), first-party API rates in USD per
 * million tokens. Cache writes use the 5-minute TTL multiplier (1.25x input), the only TTL Rozgar
 * uses. Where the skill gives no explicit cache-read rate, the standard 0.1x of input is assumed
 * (marked below). Update this table, and only this table, when prices change.
 */
import type { LlmTask, LlmUsage } from '../../shared/contracts/llm';

/** Default Claude model per task (SYSTEM_DESIGN §2: Haiku for scoring, Sonnet for writing). */
export const DEFAULT_CLAUDE_MODEL_BY_TASK: Readonly<Record<LlmTask, string>> = {
  score: 'claude-haiku-5-5',
  tailor: 'claude-sonnet-5-5',
  cover_letter: 'claude-sonnet-5-5',
  answer: 'claude-sonnet-5-5',
};

export interface TokenRates {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ModelPricing extends TokenRates {
  /** Higher rates that apply to the whole request when its prompt exceeds the threshold. */
  longContext?: TokenRates & { thresholdInputTokens: number };
}

const cacheWrite5m = (input: number) => input * 1.25;

/** USD per 1M tokens. */
export const CLAUDE_PRICING_USD_PER_MTOK: Readonly<Record<string, ModelPricing>> = {
  'claude-haiku-5-5': {
    input: 0.1,
    output: 0.5,
    cacheRead: 0.01, // assumed 0.1x input
    cacheWrite: cacheWrite5m(0.1),
    longContext: {
      thresholdInputTokens: 100_000,
      input: 0.5,
      output: 2.5,
      cacheRead: 0.05, // assumed 0.1x input
      cacheWrite: cacheWrite5m(0.5),
    },
  },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: cacheWrite5m(2) },
  // Possible server-side refusal-fallback targets, so a fallback answer is still priced.
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: cacheWrite5m(2) }, // cacheRead assumed 0.1x
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: cacheWrite5m(4) },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: cacheWrite5m(5) }, // cacheRead assumed 0.1x
};

/**
 * Models that accept the server-side refusal fallback (`fallbacks: "default"`, beta
 * `server-side-fallback-2026-07-01`). Claude Haiku 5.5 has none.
 */
export const SERVER_FALLBACK_MODELS: ReadonlySet<string> = new Set(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-opus-5']);
export const SERVER_FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** Estimated USD cost of one call; 0 for unknown models (and for local providers). */
export function estimateCostUsd(model: string, usage: LlmUsage): number {
  const pricing = CLAUDE_PRICING_USD_PER_MTOK[model];
  if (!pricing) return 0;
  const cacheRead = usage.cacheReadTokens ?? 0;
  const cacheWrite = usage.cacheWriteTokens ?? 0;
  const promptTokens = usage.inputTokens + cacheRead + cacheWrite;
  const rates: TokenRates =
    pricing.longContext && promptTokens > pricing.longContext.thresholdInputTokens ? pricing.longContext : pricing;
  const usd =
    (usage.inputTokens * rates.input +
      usage.outputTokens * rates.output +
      cacheRead * rates.cacheRead +
      cacheWrite * rates.cacheWrite) /
    1_000_000;
  // Round to 1e-8 USD so sums stay stable.
  return Math.round(usd * 1e8) / 1e8;
}
