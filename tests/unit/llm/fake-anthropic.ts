/**
 * Offline stand-ins for the Claude API and Ollama: the real M1-1 HttpClient / loopback client over a
 * fake transport, so tests exercise the SDK, the restricted fetch and the network policy end to end.
 */
import { z } from 'zod';
import type { TransportRequest } from '../../../src/main/net/transport';
import { createHttpClient } from '../../../src/main/net/http';
import { createLoopbackHttpClient } from '../../../src/main/net/loopback';
import { PUBLIC_IP, fakeResolver, fakeTransport, type FakeReply, type FakeRoute } from '../../helpers/fake-transport';
import type { AiSettings } from '../../../src/main/llm/gateway';
import { defaultSettings } from '../../../src/shared/contracts/settings';

export const ScoreSchema = z.object({ score: z.number().int().min(0).max(100), matched: z.array(z.string()) }).strict();
export type Score = z.infer<typeof ScoreSchema>;

export interface MessageReplyOptions {
  model?: string;
  text?: string;
  stopReason?: string;
  content?: unknown[];
  usage?: Partial<Record<'input_tokens' | 'output_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens', number>>;
}

export function messageReply(opts: MessageReplyOptions = {}): FakeReply {
  return {
    status: 200,
    headers: { 'content-type': 'application/json', 'request-id': 'req_test' },
    body: JSON.stringify({
      id: 'msg_test',
      type: 'message',
      role: 'assistant',
      model: opts.model ?? 'claude-haiku-5-5',
      content: opts.content ?? [
        { type: 'thinking', thinking: '', signature: 'sig' },
        { type: 'text', text: opts.text ?? JSON.stringify({ score: 80, matched: ['TypeScript'] }) },
      ],
      stop_reason: opts.stopReason ?? 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...opts.usage },
    }),
  };
}

export function errorReply(status: number, headers: Record<string, string> = {}): FakeReply {
  return {
    status,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ type: 'error', error: { type: 'some_error', message: 'nope' } }),
  };
}

export interface FakeClaude {
  http: ReturnType<typeof createHttpClient>;
  requests: TransportRequest[];
  /** Parsed JSON bodies of every request that reached the transport. */
  bodies(): Record<string, unknown>[];
  /** Raw wire text of every request (headers + body), for canary scans. */
  wire(): string;
}

/** `replies` are served in order for POST api.anthropic.com/v1/messages; the last one repeats. */
export function fakeClaude(replies: (FakeReply | FakeRoute)[], extraRoutes: Record<string, FakeReply | FakeRoute> = {}): FakeClaude {
  let i = 0;
  const route: FakeRoute = (req) => {
    const r = replies[Math.min(i, replies.length - 1)]!;
    i += 1;
    return typeof r === 'function' ? r(req) : r;
  };
  const ft = fakeTransport({ 'api.anthropic.com/v1/messages': route, ...extraRoutes });
  const http = createHttpClient({
    version: '0.1.0-test',
    transport: ft.transport,
    resolver: fakeResolver({ 'api.anthropic.com': PUBLIC_IP, 'evil.example.com': PUBLIC_IP }),
  });
  return {
    http,
    requests: ft.requests,
    bodies: () => ft.requests.map((r) => JSON.parse(r.body?.toString('utf8') ?? 'null') as Record<string, unknown>),
    wire: () => ft.requests.map((r) => `${r.url.href}\n${JSON.stringify(r.headers)}\n${r.body?.toString('utf8') ?? ''}`).join('\n'),
  };
}

export const OLLAMA_BASE = 'http://127.0.0.1:11434';

export function ollamaReply(content: unknown, extra: Record<string, unknown> = {}): FakeReply {
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'llama3.1:8b',
      message: { role: 'assistant', content: typeof content === 'string' ? content : JSON.stringify(content) },
      done: true,
      done_reason: 'stop',
      prompt_eval_count: 321,
      eval_count: 45,
      ...extra,
    }),
  };
}

export function fakeOllama(replies: FakeReply[]) {
  let i = 0;
  const ft = fakeTransport({
    '127.0.0.1/api/chat': () => {
      const r = replies[Math.min(i, replies.length - 1)]!;
      i += 1;
      return r;
    },
  });
  const http = createLoopbackHttpClient({ baseUrl: OLLAMA_BASE, version: '0.1.0-test', transport: ft.transport });
  return {
    http,
    requests: ft.requests,
    bodies: () => ft.requests.map((r) => JSON.parse(r.body?.toString('utf8') ?? 'null') as Record<string, unknown>),
  };
}

export const NO_WAIT = { sleep: () => Promise.resolve(), random: () => 0 };

export function aiSettings(patch: Partial<AiSettings> = {}): AiSettings {
  const base = defaultSettings().ai;
  return { ...base, ...patch, ollama: { ...base.ollama, ...patch.ollama } };
}

export const FAKE_KEY = 'sk-ant-api03-TESTKEY-not-real-0000000000';
