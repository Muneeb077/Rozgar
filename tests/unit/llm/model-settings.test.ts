/** B1-01: `ai.claudeModelByTask` picks the Claude model per task, from a known-model allowlist. */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createLlmGateway } from '../../../src/main/llm/gateway';
import { CLAUDE_PRICING_USD_PER_MTOK, DEFAULT_CLAUDE_MODEL_BY_TASK } from '../../../src/main/llm/pricing';
import {
  AiSettingsSchema,
  CLAUDE_MODEL_IDS,
  SettingsPatchSchema,
  defaultSettings,
  type Settings,
} from '../../../src/shared/contracts/settings';
import { FAKE_KEY, NO_WAIT, aiSettings, fakeClaude, messageReply } from './fake-anthropic';

const Out = z.object({ score: z.number().int().min(0).max(100), matched: z.array(z.string()) }).strict();

describe('contract', () => {
  it('defaults to an empty map (built-in per-task defaults apply)', () => {
    expect(defaultSettings().ai.claudeModelByTask).toEqual({});
  });

  it('accepts a partial map of known models and rejects unknown models and tasks', () => {
    expect(AiSettingsSchema.parse({ claudeModelByTask: { tailor: 'claude-opus-5-5' } }).claudeModelByTask).toEqual({ tailor: 'claude-opus-5-5' });
    for (const bad of [{ score: 'gpt-5' }, { score: 'claude-haiku-5-5 ' }, { review: 'claude-opus-5-5' }, { score: '' }]) {
      expect(AiSettingsSchema.safeParse({ claudeModelByTask: bad }).success, JSON.stringify(bad)).toBe(false);
    }
    expect(SettingsPatchSchema.safeParse({ ai: { claudeModelByTask: { answer: 'claude-sonnet-5' } } }).success).toBe(true);
  });

  it('every allowed model has a price and every built-in default is allowed', () => {
    for (const id of CLAUDE_MODEL_IDS) expect(CLAUDE_PRICING_USD_PER_MTOK[id], id).toBeDefined();
    for (const m of Object.values(DEFAULT_CLAUDE_MODEL_BY_TASK)) expect(CLAUDE_MODEL_IDS).toContain(m);
  });
});

describe('gateway', () => {
  it('uses the chosen model per task, the default for the rest, and follows setting changes', async () => {
    let ai: Settings['ai'] = aiSettings({ claudeModelByTask: { score: 'claude-sonnet-5-5' } });
    const fc = fakeClaude([messageReply(), messageReply(), messageReply()]);
    const g = createLlmGateway({
      getAiSettings: () => ai,
      getSecretForUse: () => Promise.resolve(FAKE_KEY),
      getRedactionRules: () => ({ sensitiveValues: [] }),
      http: fc.http,
      claude: { retry: NO_WAIT },
    });
    const req = { task: 'score' as const, system: 's', trusted: 't', untrusted: ['u'], schema: Out, maxTokens: 2000 };
    await g.complete(req);
    expect(fc.bodies()[0]!['model']).toBe('claude-sonnet-5-5');
    expect((await g.previewRequest({ ...req, task: 'tailor' })).model).toBe(DEFAULT_CLAUDE_MODEL_BY_TASK.tailor);

    ai = aiSettings({ claudeModelByTask: {} });
    await g.complete(req);
    expect(fc.bodies()[1]!['model']).toBe(DEFAULT_CLAUDE_MODEL_BY_TASK.score);
  });

  it('ignores a model outside the allowlist even if one slipped past validation', async () => {
    const fc = fakeClaude([messageReply()]);
    const g = createLlmGateway({
      getAiSettings: () => aiSettings({ claudeModelByTask: { score: 'claude-evil' as never } }),
      getSecretForUse: () => Promise.resolve(FAKE_KEY),
      getRedactionRules: () => ({ sensitiveValues: [] }),
      http: fc.http,
      claude: { retry: NO_WAIT },
    });
    await g.complete({ task: 'score', system: 's', trusted: 't', untrusted: ['u'], schema: Out, maxTokens: 2000 });
    expect(fc.bodies()[0]!['model']).toBe(DEFAULT_CLAUDE_MODEL_BY_TASK.score);
  });
});
