import { describe, expect, it } from 'vitest';
import { CLAUDE_PRICING_USD_PER_MTOK, DEFAULT_CLAUDE_MODEL_BY_TASK, estimateCostUsd } from '../../../src/main/llm/pricing';

describe('pricing', () => {
  it('has a price for every default model', () => {
    for (const model of Object.values(DEFAULT_CLAUDE_MODEL_BY_TASK)) expect(CLAUDE_PRICING_USD_PER_MTOK[model]).toBeDefined();
    expect(DEFAULT_CLAUDE_MODEL_BY_TASK.score).toBe('claude-haiku-5-5');
    expect(DEFAULT_CLAUDE_MODEL_BY_TASK.tailor).toBe('claude-sonnet-5-5');
  });

  it('prices Sonnet 5.5 input, output, cache reads and 5-minute cache writes', () => {
    const usd = estimateCostUsd('claude-sonnet-5-5', {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 1_000_000,
    });
    expect(usd).toBeCloseTo(2 + 10 + 0.1 + 2.5, 8);
  });

  it('prices Haiku 5.5 at the long-context rate above 100K prompt tokens', () => {
    expect(estimateCostUsd('claude-haiku-5-5', { inputTokens: 100_000, outputTokens: 0 })).toBeCloseTo(0.01, 8);
    expect(estimateCostUsd('claude-haiku-5-5', { inputTokens: 100_001, outputTokens: 1_000 })).toBeCloseTo(
      (100_001 * 0.5 + 1_000 * 2.5) / 1e6,
      8,
    );
    // Cached tokens count towards the threshold.
    expect(estimateCostUsd('claude-haiku-5-5', { inputTokens: 10, outputTokens: 0, cacheReadTokens: 100_000 })).toBeCloseTo(
      (10 * 0.5 + 100_000 * 0.05) / 1e6,
      8,
    );
  });

  it('returns 0 for unknown models', () => {
    expect(estimateCostUsd('llama3.1:8b', { inputTokens: 5, outputTokens: 5 })).toBe(0);
  });
});
