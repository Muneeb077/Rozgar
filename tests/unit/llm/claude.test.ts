import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ClaudeProvider, type ClaudeProviderOptions } from '../../../src/main/llm/claude';
import { isLlmError } from '../../../src/main/llm/errors';
import type { LlmRequest } from '../../../src/shared/contracts/llm';
import { FAKE_KEY, NO_WAIT, ScoreSchema, errorReply, fakeClaude, messageReply, type Score } from './fake-anthropic';

function req(patch: Partial<LlmRequest<Score>> = {}): LlmRequest<Score> {
  return {
    task: 'score',
    system: 'Score the job against the candidate.',
    trusted: 'Candidate skills: TypeScript, SQL.',
    untrusted: ['Senior TypeScript developer wanted.'],
    schema: ScoreSchema,
    maxTokens: 2000,
    ...patch,
  };
}

function provider(fc: ReturnType<typeof fakeClaude>, opts: Partial<ClaudeProviderOptions> = {}) {
  return new ClaudeProvider({ http: fc.http, getApiKey: () => Promise.resolve(FAKE_KEY), retry: NO_WAIT, ...opts });
}

async function failure(p: Promise<unknown>) {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error('expected a failure');
}

describe('ClaudeProvider request', () => {
  it('sends one non-streaming Messages API request with structured output, caching and no tools', async () => {
    const fc = fakeClaude([messageReply()]);
    const res = await provider(fc).complete(req());
    expect(res.data).toEqual({ score: 80, matched: ['TypeScript'] });
    expect(fc.requests).toHaveLength(1);
    const r = fc.requests[0]!;
    expect(r.url.href).toBe('https://api.anthropic.com/v1/messages');
    expect(r.method).toBe('POST');
    expect(r.headers['authorization']).toBe(`Bearer ${FAKE_KEY}`);
    expect(r.headers['anthropic-version']).toBeDefined();
    expect(Object.keys(r.headers).sort()).toEqual(
      ['accept', 'accept-encoding', 'anthropic-version', 'authorization', 'content-length', 'content-type', 'user-agent'].sort(),
    );
    expect(r.headers['user-agent']).toBe('Rozgar/0.1.0-test');
    const body = fc.bodies()[0]!;
    expect(body.model).toBe('claude-haiku-5-5');
    expect(body.max_tokens).toBe(2000);
    expect(body.stream).toBeUndefined();
    expect(body.tools).toBeUndefined();
    expect(body.tool_choice).toBeUndefined();
    expect(body.thinking).toBeUndefined();
    expect(body).not.toHaveProperty('temperature');
    const format = (body.output_config as { format: { type: string; schema: { properties: object } } }).format;
    expect(format.type).toBe('json_schema');
    expect(Object.keys(format.schema.properties)).toEqual(['score', 'matched']);
    const system = body.system as { text: string; cache_control: unknown }[];
    expect(system[0]!.cache_control).toEqual({ type: 'ephemeral' });
    expect(system[0]!.text).toContain('untrusted third-party data');
    expect(system[0]!.text).toContain('Score the job against the candidate.');
    const content = (body.messages as { content: { text: string; cache_control?: unknown }[] }[])[0]!.content;
    expect(content[0]!.text).toContain('Candidate skills');
    expect(content[0]!.cache_control).toEqual({ type: 'ephemeral' });
    expect(content[1]!.text).toMatch(/^<untrusted_data id="1" boundary="[0-9a-f]{32}">/);
    // Haiku has no server-side fallback.
    expect(body.fallbacks).toBeUndefined();
    expect(r.headers['anthropic-beta']).toBeUndefined();
  });

  it('uses Sonnet 5.5 with the server-side refusal fallback for writing tasks', async () => {
    const fc = fakeClaude([messageReply({ model: 'claude-sonnet-5-5' })]);
    const res = await provider(fc).complete(req({ task: 'tailor' }));
    expect(res.model).toBe('claude-sonnet-5-5');
    const body = fc.bodies()[0]!;
    expect(body.model).toBe('claude-sonnet-5-5');
    expect(body.fallbacks).toBe('default');
    expect(fc.requests[0]!.headers['anthropic-beta']).toBe('server-side-fallback-2026-07-01');
  });

  it('honours model, effort and fallback overrides', async () => {
    const fc = fakeClaude([messageReply()]);
    await provider(fc, { modelByTask: { tailor: 'claude-opus-5-5' }, effortByTask: { tailor: 'high' }, refusalFallback: false }).complete(
      req({ task: 'tailor' }),
    );
    const body = fc.bodies()[0]!;
    expect(body.model).toBe('claude-opus-5-5');
    expect((body.output_config as { effort: string }).effort).toBe('high');
    expect(body.fallbacks).toBeUndefined();
  });

  it('reports usage including prompt-cache tokens and the answering model', async () => {
    const fc = fakeClaude([
      messageReply({ model: 'claude-sonnet-5', usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 900, cache_creation_input_tokens: 40 } }),
    ]);
    const res = await provider(fc).complete(req({ task: 'answer' }));
    expect(res.model).toBe('claude-sonnet-5');
    expect(res.usage).toEqual({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 900, cacheWriteTokens: 40 });
  });

  it('accepts fallback blocks and ignores thinking blocks', async () => {
    const fc = fakeClaude([
      messageReply({
        content: [
          { type: 'fallback', from: { model: 'claude-sonnet-5-5' }, to: { model: 'claude-sonnet-5' } },
          { type: 'text', text: '{"score": 5, "matched": []}' },
        ],
      }),
    ]);
    expect((await provider(fc).complete(req())).data).toEqual({ score: 5, matched: [] });
  });

  it('fails with not_configured and sends nothing when no API key is stored', async () => {
    const fc = fakeClaude([messageReply()]);
    const err = await failure(provider(fc, { getApiKey: () => Promise.resolve(null) }).complete(req()));
    expect(isLlmError(err, 'not_configured')).toBe(true);
    expect(fc.requests).toHaveLength(0);
  });

  it('rejects schemas that cannot be expressed as JSON Schema before any request', async () => {
    const fc = fakeClaude([messageReply()]);
    const schema = z.object({ a: z.string() }).transform((v) => v.a.length);
    const err = await failure(provider(fc).complete({ ...req(), schema } as unknown as LlmRequest<Score>));
    expect(isLlmError(err, 'bad_request')).toBe(true);
    expect(fc.requests).toHaveLength(0);
  });
});

describe('ClaudeProvider replies', () => {
  it.each([
    ['not JSON', 'Sure! Here is the score: 80'],
    ['wrong shape', '{"score": "high"}'],
    ['extra keys on a strict schema', '{"score": 1, "matched": [], "phd": "MIT"}'],
    ['two JSON values', '{"score": 1, "matched": []}{"score": 2, "matched": []}'],
  ])('rejects %s as invalid_output with usage attached', async (_n, text) => {
    const fc = fakeClaude([messageReply({ text })]);
    const err = await failure(provider(fc).complete(req()));
    expect(isLlmError(err, 'invalid_output')).toBe(true);
    expect((err as { usage: unknown }).usage).toMatchObject({ inputTokens: 1000, outputTokens: 200 });
    expect((err as { issues: unknown[] }).issues.length).toBeGreaterThan(0);
  });

  it('rejects tool_use blocks', async () => {
    const fc = fakeClaude([
      messageReply({ content: [{ type: 'tool_use', id: 't1', name: 'send_email', input: {} }], stopReason: 'tool_use' }),
    ]);
    expect(isLlmError(await failure(provider(fc).complete(req())), 'invalid_output')).toBe(true);
  });

  it('maps refusal and max_tokens stop reasons', async () => {
    const refused = await failure(provider(fakeClaude([messageReply({ stopReason: 'refusal', text: '' })])).complete(req()));
    expect(isLlmError(refused, 'refused')).toBe(true);
    const cut = await failure(provider(fakeClaude([messageReply({ stopReason: 'max_tokens', text: '{"sc' })])).complete(req()));
    expect(isLlmError(cut, 'truncated')).toBe(true);
  });

  it.each([
    [401, 'auth'],
    [403, 'auth'],
    [400, 'provider_error'],
    [404, 'provider_error'],
  ])('maps HTTP %i to %s without retrying', async (status, code) => {
    const fc = fakeClaude([errorReply(status)]);
    const err = await failure(provider(fc).complete(req()));
    expect(isLlmError(err, code as never)).toBe(true);
    expect(fc.requests).toHaveLength(1);
    expect((err as Error).message).not.toContain(FAKE_KEY);
  });
});

describe('ClaudeProvider retry, timeout, cancellation', () => {
  it('retries 429 and 5xx/529 with backoff and honours retry-after', async () => {
    const sleep = vi.fn((_ms: number) => Promise.resolve());
    const fc = fakeClaude([errorReply(429, { 'retry-after': '7' }), errorReply(529), errorReply(503), messageReply()]);
    const res = await provider(fc, { retry: { sleep, random: () => 0.5, baseDelayMs: 100 } }).complete(req());
    expect(res.data.score).toBe(80);
    expect(fc.requests).toHaveLength(4);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([7000, 100, 200]);
  });

  it('gives up after the retry budget with rate_limited', async () => {
    const fc = fakeClaude([errorReply(429)]);
    const err = await failure(provider(fc, { retry: { ...NO_WAIT, retries: 2 } }).complete(req()));
    expect(isLlmError(err, 'rate_limited')).toBe(true);
    expect(fc.requests).toHaveLength(3);
  });

  it('does not wait for a retry-after beyond the cap', async () => {
    const sleep = vi.fn(() => Promise.resolve());
    const fc = fakeClaude([errorReply(429, { 'retry-after': '3600' })]);
    const err = await failure(provider(fc, { retry: { sleep } }).complete(req()));
    expect(isLlmError(err, 'rate_limited')).toBe(true);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('times out per attempt', async () => {
    const fc = fakeClaude([{ ...messageReply(), delayMs: 5_000 }]);
    const err = await failure(provider(fc, { timeoutMs: 50, retry: { ...NO_WAIT, retries: 0 } }).complete(req()));
    expect(isLlmError(err, 'timeout')).toBe(true);
  });

  it('cancels through the caller signal', async () => {
    const fc = fakeClaude([{ ...messageReply(), delayMs: 5_000 }]);
    const ac = new AbortController();
    const p = provider(fc).complete(req({ signal: ac.signal }));
    setTimeout(() => ac.abort(), 20);
    expect(isLlmError(await failure(p), 'aborted')).toBe(true);
  });

  it('maps network failures', async () => {
    const fc = fakeClaude([
      () => {
        throw new Error('ECONNRESET');
      },
    ]);
    const err = await failure(provider(fc, { retry: { ...NO_WAIT, retries: 1 } }).complete(req()));
    expect(isLlmError(err, 'network')).toBe(true);
    expect(fc.requests).toHaveLength(2);
  });
});
