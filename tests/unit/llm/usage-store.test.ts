import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initDatabase, type RozgarDb } from '../../../src/main/db/client';
import { createLlmGateway, type LlmUsageRecord } from '../../../src/main/llm/gateway';
import { registerLlmHandlers } from '../../../src/main/llm/handlers';
import { MockProvider } from '../../../src/main/llm/mock';
import { createLlmUsageStore, type LlmUsageStore } from '../../../src/main/llm/usage-store';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createAppPaths, preparePrivateDirs } from '../../../src/main/paths';
import { MIGRATIONS_FOLDER, fakeKeyWrapper, tempDir } from '../../helpers/security-core';
import { ScoreSchema, aiSettings } from './fake-anthropic';

let tmp: ReturnType<typeof tempDir>;
let db: RozgarDb;
let store: LlmUsageStore;
const event = {} as IpcSenderEvent;
/** Fixed UTC-5 so the test does not depend on the machine's time zone. */
const utcMinus5 = (d: Date) => new Date(d.getTime() - 5 * 3600_000).toISOString().slice(0, 10);

const row = (patch: Partial<LlmUsageRecord>): LlmUsageRecord => ({
  at: '2026-11-10T15:00:00.000Z',
  task: 'score',
  provider: 'claude',
  model: 'claude-haiku-5-5',
  inputTokens: 100,
  outputTokens: 10,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  estimatedCostUsd: 0.001,
  ...patch,
});

beforeEach(async () => {
  tmp = tempDir('rozgar-llm-');
  const paths = createAppPaths(tmp.dir);
  preparePrivateDirs(paths);
  db = await initDatabase({ paths, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER });
  store = createLlmUsageStore(db.orm, { localDay: utcMinus5 });
});
afterEach(() => {
  db.close();
  tmp.cleanup();
});

describe('llm usage store', () => {
  it('aggregates by local day, provider, model and task', () => {
    store.record(row({}));
    store.record(row({ inputTokens: 50, cacheReadTokens: 7, estimatedCostUsd: 0.002 }));
    store.record(row({ task: 'tailor', model: 'claude-sonnet-5-5', estimatedCostUsd: 0.01 }));
    // 02:00 UTC on the 11th is still the 10th at UTC-5.
    store.record(row({ at: '2026-11-11T02:00:00.000Z' }));
    // Outside the range at UTC-5.
    store.record(row({ at: '2026-11-10T04:00:00.000Z' }));
    store.record(row({ at: '2026-11-11T06:00:00.000Z' }));
    store.record(row({ provider: 'ollama', model: 'llama3.1:8b', estimatedCostUsd: 0 }));

    const report = store.report({ from: '2026-11-10', to: '2026-11-10' });
    expect(report.rows).toEqual([
      { day: '2026-11-10', provider: 'claude', model: 'claude-haiku-5-5', task: 'score', requests: 3, inputTokens: 250, outputTokens: 30, cacheReadTokens: 7, cacheWriteTokens: 0, estimatedCostUsd: 0.004 },
      { day: '2026-11-10', provider: 'claude', model: 'claude-sonnet-5-5', task: 'tailor', requests: 1, inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCostUsd: 0.01 },
      { day: '2026-11-10', provider: 'ollama', model: 'llama3.1:8b', task: 'score', requests: 1, inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCostUsd: 0 },
    ]);
    expect(report.totalEstimatedCostUsd).toBeCloseTo(0.014, 9);
    expect(store.report({ from: '2026-11-09', to: '2026-11-11' }).rows.map((r) => r.day)).toEqual([
      '2026-11-09',
      '2026-11-10',
      '2026-11-10',
      '2026-11-10',
      '2026-11-11',
    ]);
  });

  it('is fed by the gateway and served over ai.usage', async () => {
    const mock = new MockProvider({ score: { score: 1, matched: [] } });
    const gateway = createLlmGateway({
      getAiSettings: () => aiSettings({ providerByTask: { score: 'mock', tailor: 'mock', cover_letter: 'mock', answer: 'mock' } }),
      getSecretForUse: () => Promise.resolve(null),
      recordUsage: (r) => store.record(r),
      providers: { mock },
      now: () => new Date('2026-11-10T15:00:00.000Z'),
    });
    await gateway.complete({ task: 'score', system: 's', trusted: '', untrusted: ['j'], schema: ScoreSchema, maxTokens: 10 });

    const handlers: IpcHandlers = {};
    registerLlmHandlers(handlers, { gateway, usage: store });
    const router = createIpcRouter({ handlers, isTrustedSender: () => true });
    const res = await router.dispatch('ai.usage', event, { from: '2026-11-10', to: '2026-11-10' });
    expect(res).toMatchObject({ ok: true, data: { rows: [{ provider: 'mock', model: 'mock', task: 'score', requests: 1 }], totalEstimatedCostUsd: 0 } });
  });
});

describe('ai.previewRequest handler', () => {
  it('is unavailable until a request builder is wired (M2)', async () => {
    const handlers: IpcHandlers = {};
    registerLlmHandlers(handlers, { gateway: { previewRequest: () => Promise.reject(new Error('x')) }, usage: store });
    const router = createIpcRouter({ handlers, isTrustedSender: () => true });
    const res = await router.dispatch('ai.previewRequest', event, { applicationId: 1, task: 'tailor' });
    expect(res).toMatchObject({ ok: false, error: { code: 'FAILED', message: 'AI request previews are not available yet' } });
  });

  it('previews the built request', async () => {
    const mock = new MockProvider({});
    const gateway = createLlmGateway({
      getAiSettings: () => aiSettings({ providerByTask: { score: 'mock', tailor: 'mock', cover_letter: 'mock', answer: 'mock' } }),
      getSecretForUse: () => Promise.resolve(null),
      providers: { mock },
    });
    const handlers: IpcHandlers = {};
    registerLlmHandlers(handlers, {
      gateway,
      usage: store,
      buildRequest: (input) =>
        Promise.resolve({ task: input.task, system: 'S', trusted: 'T', untrusted: ['U'], schema: ScoreSchema, maxTokens: 64 }),
    });
    const router = createIpcRouter({ handlers, isTrustedSender: () => true });
    const res = await router.dispatch('ai.previewRequest', event, { applicationId: 3, task: 'answer' });
    expect(res).toMatchObject({ ok: true, data: { task: 'answer', provider: 'mock', leavesMachine: false, system: 'S', trusted: 'T', untrusted: ['U'] } });
  });

  it('surfaces gateway refusals as FAILED with the gateway message', async () => {
    const gateway = createLlmGateway({ getAiSettings: () => aiSettings({ localOnly: true }), getSecretForUse: () => Promise.resolve(null) });
    const handlers: IpcHandlers = {};
    registerLlmHandlers(handlers, {
      gateway,
      usage: store,
      buildRequest: () => Promise.resolve({ task: 'score', system: '', trusted: '', untrusted: [], schema: ScoreSchema, maxTokens: 1 }),
    });
    const router = createIpcRouter({ handlers, isTrustedSender: () => true });
    const res = await router.dispatch('ai.previewRequest', event, { applicationId: 1, task: 'score' });
    expect(res).toMatchObject({ ok: false, error: { code: 'FAILED', message: 'Local-only mode is on: cloud AI is disabled' } });
  });
});
