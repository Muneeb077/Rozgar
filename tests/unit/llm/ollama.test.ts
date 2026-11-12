import { describe, expect, it } from 'vitest';
import { isLlmError } from '../../../src/main/llm/errors';
import { OllamaProvider } from '../../../src/main/llm/ollama';
import { createLoopbackHttpClient } from '../../../src/main/net/loopback';
import type { LlmRequest } from '../../../src/shared/contracts/llm';
import { fakeTransport } from '../../helpers/fake-transport';
import { NO_WAIT, OLLAMA_BASE, ScoreSchema, fakeOllama, ollamaReply, type Score } from './fake-anthropic';

const req: LlmRequest<Score> = {
  task: 'score',
  system: 'Score it.',
  trusted: 'Pool',
  untrusted: ['Job text'],
  schema: ScoreSchema,
  maxTokens: 500,
};

async function failure(p: Promise<unknown>) {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error('expected a failure');
}

const make = (fo: ReturnType<typeof fakeOllama>, model = 'llama3.1:8b') =>
  new OllamaProvider({ http: fo.http, baseUrl: OLLAMA_BASE, model, retry: NO_WAIT });

describe('OllamaProvider', () => {
  it('posts a non-streaming /api/chat request with a JSON schema format to 127.0.0.1', async () => {
    const fo = fakeOllama([ollamaReply({ score: 42, matched: ['SQL'] })]);
    const res = await make(fo).complete(req);
    expect(res).toEqual({ data: { score: 42, matched: ['SQL'] }, model: 'llama3.1:8b', usage: { inputTokens: 321, outputTokens: 45 } });
    const r = fo.requests[0]!;
    expect(r.url.href).toBe('http://127.0.0.1:11434/api/chat');
    expect(r.address).toBe('127.0.0.1');
    const body = fo.bodies()[0]!;
    expect(body.stream).toBe(false);
    expect(body.model).toBe('llama3.1:8b');
    expect((body.format as { type: string }).type).toBe('object');
    expect(body.options).toEqual({ num_predict: 500, temperature: 0 });
    const messages = body.messages as { role: string; content: string }[];
    expect(messages[0]!.role).toBe('system');
    expect(messages[0]!.content).toContain('untrusted third-party data');
    expect(messages[1]!.content).toMatch(/<untrusted_data id="1" boundary="[0-9a-f]{32}">\nJob text\n/);
    expect(body).not.toHaveProperty('tools');
  });

  it('tolerates one Markdown code fence around the JSON', async () => {
    const fo = fakeOllama([ollamaReply('```json\n{"score": 1, "matched": []}\n```')]);
    expect((await make(fo).complete(req)).data).toEqual({ score: 1, matched: [] });
  });

  it('rejects schema-invalid output', async () => {
    const fo = fakeOllama([ollamaReply({ score: 101, matched: [] })]);
    const err = await failure(make(fo).complete(req));
    expect(isLlmError(err, 'invalid_output')).toBe(true);
    expect((err as { usage: unknown }).usage).toEqual({ inputTokens: 321, outputTokens: 45 });
  });

  it('maps length stops, 404 and 5xx', async () => {
    expect(isLlmError(await failure(make(fakeOllama([ollamaReply('{"sc', { done_reason: 'length' })])).complete(req)), 'truncated')).toBe(true);
    expect(isLlmError(await failure(make(fakeOllama([{ status: 404, body: '{"error":"model not found"}' }])).complete(req)), 'not_configured')).toBe(true);
    const fo = fakeOllama([{ status: 500, body: '{}' }]);
    expect(isLlmError(await failure(make(fo).complete(req)), 'provider_error')).toBe(true);
    expect(fo.requests).toHaveLength(3); // 2 retries
  });

  it('rejects malformed server replies', async () => {
    const fo = fakeOllama([{ status: 200, body: '{"nope": true}' }]);
    expect(isLlmError(await failure(make(fo).complete(req)), 'provider_error')).toBe(true);
  });

  it('is not_configured without a model and sends nothing', async () => {
    const fo = fakeOllama([ollamaReply({})]);
    expect(isLlmError(await failure(make(fo, ' ').complete(req)), 'not_configured')).toBe(true);
    expect(fo.requests).toHaveLength(0);
  });

  it('reports an unreachable server as network', async () => {
    const ft = fakeTransport({
      '127.0.0.1/api/chat': () => {
        throw new Error('ECONNREFUSED');
      },
    });
    const http = createLoopbackHttpClient({ baseUrl: OLLAMA_BASE, version: 't', transport: ft.transport });
    const p = new OllamaProvider({ http, baseUrl: OLLAMA_BASE, model: 'm', retry: NO_WAIT });
    expect(isLlmError(await failure(p.complete(req)), 'network')).toBe(true);
  });

  it('cancels through the caller signal', async () => {
    const fo = fakeOllama([{ ...ollamaReply({ score: 1, matched: [] }), delayMs: 5_000 }]);
    const ac = new AbortController();
    const p = make(fo).complete({ ...req, signal: ac.signal });
    setTimeout(() => ac.abort(), 20);
    expect(isLlmError(await failure(p), 'aborted')).toBe(true);
  });

  it('refuses a non-loopback base URL at the client level', () => {
    expect(() => createLoopbackHttpClient({ baseUrl: 'http://192.168.1.5:11434', version: 't' })).toThrow();
  });
});
