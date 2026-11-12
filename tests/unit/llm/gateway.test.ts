import { describe, expect, it, vi } from 'vitest';
import { LlmError, isLlmError } from '../../../src/main/llm/errors';
import { createLlmGateway, type LlmGatewayDeps, type LlmUsageRecord } from '../../../src/main/llm/gateway';
import { MockProvider } from '../../../src/main/llm/mock';
import type { LlmRequest } from '../../../src/shared/contracts/llm';
import {
  FAKE_KEY,
  NO_WAIT,
  OLLAMA_BASE,
  ScoreSchema,
  aiSettings,
  fakeClaude,
  fakeOllama,
  messageReply,
  ollamaReply,
  type Score,
} from './fake-anthropic';

const req = (patch: Partial<LlmRequest<Score>> = {}): LlmRequest<Score> => ({
  task: 'score',
  system: 'Score it.',
  trusted: 'Candidate pool',
  untrusted: ['Job text'],
  schema: ScoreSchema,
  maxTokens: 1000,
  ...patch,
});

async function failure(p: Promise<unknown>) {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error('expected a failure');
}

function setup(over: Partial<LlmGatewayDeps> = {}, replies = [messageReply()]) {
  const fc = fakeClaude(replies);
  const rows: LlmUsageRecord[] = [];
  const getSecretForUse = vi.fn((_name: 'anthropic_api_key') => Promise.resolve<string | null>(FAKE_KEY));
  const deps: LlmGatewayDeps = {
    getAiSettings: () => aiSettings(),
    getSecretForUse,
    recordUsage: (r) => {
      rows.push(r);
    },
    http: fc.http,
    claude: { retry: NO_WAIT },
    now: () => new Date('2026-11-10T12:00:00.000Z'),
    ...over,
  };
  return { gateway: createLlmGateway(deps), fc, rows, getSecretForUse };
}

describe('provider selection', () => {
  it('uses the provider configured for each task', async () => {
    const mock = new MockProvider({ tailor: { score: 9, matched: [] } });
    const { gateway, fc } = setup({
      getAiSettings: () => aiSettings({ providerByTask: { score: 'claude', tailor: 'mock', cover_letter: 'claude', answer: 'claude' } }),
      providers: { mock },
    });
    expect((await gateway.complete(req())).model).toBe('claude-haiku-5-5');
    expect((await gateway.complete(req({ task: 'tailor' }))).data).toEqual({ score: 9, matched: [] });
    expect(fc.requests).toHaveLength(1);
    expect(mock.calls).toHaveLength(1);
  });

  it('refuses Claude while localOnly is on, without reading the key or sending anything', async () => {
    const { gateway, fc, getSecretForUse } = setup({ getAiSettings: () => aiSettings({ localOnly: true }) });
    const err = await failure(gateway.complete(req()));
    expect(isLlmError(err, 'local_only')).toBe(true);
    expect(fc.requests).toHaveLength(0);
    expect(getSecretForUse).not.toHaveBeenCalled();
    expect(isLlmError(await failure(gateway.previewRequest(req())), 'local_only')).toBe(true);
  });

  it('runs Ollama through the loopback client from settings', async () => {
    const fo = fakeOllama([ollamaReply({ score: 3, matched: [] })]);
    const createOllamaHttp = vi.fn((_base: string) => fo.http);
    const { gateway, rows } = setup({
      getAiSettings: () =>
        aiSettings({
          localOnly: true,
          providerByTask: { score: 'ollama', tailor: 'ollama', cover_letter: 'ollama', answer: 'ollama' },
          ollama: { baseUrl: OLLAMA_BASE, model: 'llama3.1:8b' },
        }),
      createOllamaHttp,
      ollama: { retry: NO_WAIT },
    });
    const res = await gateway.complete(req());
    expect(res.data.score).toBe(3);
    await gateway.complete(req());
    expect(createOllamaHttp).toHaveBeenCalledTimes(1);
    expect(createOllamaHttp).toHaveBeenCalledWith(OLLAMA_BASE);
    expect(rows[0]).toMatchObject({ provider: 'ollama', model: 'llama3.1:8b', estimatedCostUsd: 0, inputTokens: 321 });
  });

  it('reports a missing mock provider and a missing HttpClient as not_configured', async () => {
    const a = setup({ getAiSettings: () => aiSettings({ providerByTask: { score: 'mock', tailor: 'mock', cover_letter: 'mock', answer: 'mock' } }) });
    expect(isLlmError(await failure(a.gateway.complete(req())), 'not_configured')).toBe(true);
    const b = setup({ http: undefined });
    expect(isLlmError(await failure(b.gateway.complete(req())), 'not_configured')).toBe(true);
  });

  it('fetches the API key for every call', async () => {
    const { gateway, getSecretForUse } = setup();
    await gateway.complete(req());
    await gateway.complete(req());
    expect(getSecretForUse).toHaveBeenCalledTimes(2);
    expect(getSecretForUse).toHaveBeenCalledWith('anthropic_api_key');
  });
});

describe('request validation', () => {
  it.each([
    ['too many untrusted inputs', { untrusted: Array.from({ length: 21 }, () => 'x') }],
    ['an oversized untrusted input', { untrusted: ['x'.repeat(200_001)] }],
    ['an oversized system prompt', { system: 'x'.repeat(100_001) }],
    ['maxTokens 0', { maxTokens: 0 }],
    ['fractional maxTokens', { maxTokens: 1.5 }],
  ])('rejects %s', async (_n, patch) => {
    const { gateway, fc } = setup();
    expect(isLlmError(await failure(gateway.complete(req(patch as Partial<LlmRequest<Score>>))), 'bad_request')).toBe(true);
    expect(fc.requests).toHaveLength(0);
  });
});

describe('repair retry', () => {
  it('retries once with the schema problems, then succeeds', async () => {
    const { gateway, fc, rows } = setup({}, [messageReply({ text: '{"score": "eighty"}' }), messageReply()]);
    const res = await gateway.complete(req());
    expect(res.data.score).toBe(80);
    expect(fc.requests).toHaveLength(2);
    const second = JSON.stringify(fc.bodies()[1]);
    expect(second).toContain('Your previous reply was rejected');
    expect(second).toContain('- score:');
    expect(JSON.stringify(fc.bodies()[0])).not.toContain('previous reply');
    // The system prompt is unchanged (cache prefix stays stable).
    expect(fc.bodies()[1]!.system).toEqual(fc.bodies()[0]!.system);
    expect(rows).toHaveLength(2);
  });

  it('fails with invalid_output after the single repair attempt', async () => {
    const { gateway, fc, rows } = setup({}, [messageReply({ text: 'not json' })]);
    const err = await failure(gateway.complete(req()));
    expect(isLlmError(err, 'invalid_output')).toBe(true);
    expect(fc.requests).toHaveLength(2);
    expect(rows).toHaveLength(2);
  });

  it('does not repair refusals or truncation', async () => {
    const a = setup({}, [messageReply({ stopReason: 'refusal', text: '' })]);
    expect(isLlmError(await failure(a.gateway.complete(req())), 'refused')).toBe(true);
    expect(a.fc.requests).toHaveLength(1);
    expect(a.rows).toHaveLength(1);
  });

  it('wraps unexpected provider exceptions', async () => {
    const bad = new MockProvider(() => {
      throw new Error('boom with secret details');
    });
    const { gateway } = setup({
      getAiSettings: () => aiSettings({ providerByTask: { score: 'mock', tailor: 'mock', cover_letter: 'mock', answer: 'mock' } }),
      providers: { mock: bad },
    });
    const err = await failure(gateway.complete(req()));
    expect(isLlmError(err, 'provider_error')).toBe(true);
    expect((err as Error).message).not.toContain('secret');
  });

  it('passes typed provider errors through', async () => {
    const mock = new MockProvider(() => {
      throw new LlmError('rate_limited', 'slow down');
    });
    const { gateway } = setup({
      getAiSettings: () => aiSettings({ providerByTask: { score: 'mock', tailor: 'mock', cover_letter: 'mock', answer: 'mock' } }),
      providers: { mock },
    });
    expect(isLlmError(await failure(gateway.complete(req())), 'rate_limited')).toBe(true);
  });
});

describe('usage', () => {
  it('records one row per billed call with an estimated cost', async () => {
    const { gateway, rows } = setup({}, [
      messageReply({ model: 'claude-sonnet-5-5', usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 2000, cache_creation_input_tokens: 100 } }),
    ]);
    await gateway.complete(req({ task: 'cover_letter' }));
    expect(rows).toEqual([
      {
        at: '2026-11-10T12:00:00.000Z',
        task: 'cover_letter',
        provider: 'claude',
        model: 'claude-sonnet-5-5',
        inputTokens: 1000,
        outputTokens: 500,
        cacheReadTokens: 2000,
        cacheWriteTokens: 100,
        estimatedCostUsd: (1000 * 2 + 500 * 10 + 2000 * 0.1 + 100 * 2.5) / 1e6,
      },
    ]);
  });

  it('never fails a call because the usage sink fails', async () => {
    const { gateway } = setup({
      recordUsage: () => {
        throw new Error('disk full');
      },
    });
    expect((await gateway.complete(req())).data.score).toBe(80);
  });

  it('records nothing when no tokens were billed', async () => {
    const { gateway, rows } = setup({ getSecretForUse: () => Promise.resolve(null) });
    expect(isLlmError(await failure(gateway.complete(req())), 'not_configured')).toBe(true);
    expect(rows).toHaveLength(0);
  });
});

describe('previewRequest', () => {
  it('shows the redacted request for Claude and sends nothing', async () => {
    const { gateway, fc, getSecretForUse } = setup({
      getRedactionRules: () => ({ sensitiveValues: ['Permanent resident'], salary: { min: 120_000, max: 130_000 } }),
    });
    const preview = await gateway.previewRequest(
      req({ trusted: 'Contact jane@example.com, permanent resident', untrusted: ['Pay: $120,000', 'Call 416-555-0199'] }),
    );
    expect(preview).toMatchObject({
      task: 'score',
      provider: 'claude',
      model: 'claude-haiku-5-5',
      leavesMachine: true,
      trusted: 'Contact [REDACTED_EMAIL], [REDACTED_PERSONAL]',
      untrusted: ['Pay: [REDACTED_SALARY]', 'Call [REDACTED_PHONE]'],
      redactions: 4,
      maxTokens: 1000,
    });
    expect(preview.estimatedInputTokens).toBeGreaterThan(100);
    expect(fc.requests).toHaveLength(0);
    expect(getSecretForUse).not.toHaveBeenCalled();
  });

  it('marks local providers as not leaving the machine and does not redact', async () => {
    const mock = new MockProvider({}, { model: 'mock-1' });
    const { gateway } = setup({
      getAiSettings: () => aiSettings({ providerByTask: { score: 'mock', tailor: 'mock', cover_letter: 'mock', answer: 'mock' } }),
      providers: { mock },
    });
    const preview = await gateway.previewRequest(req({ trusted: 'jane@example.com' }));
    expect(preview).toMatchObject({ provider: 'mock', model: 'mock-1', leavesMachine: false, redactions: 0, trusted: 'jane@example.com' });
    expect(mock.calls).toHaveLength(0);
  });
});
