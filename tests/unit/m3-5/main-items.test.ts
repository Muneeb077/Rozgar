/**
 * M3-5 main-side items: `ai.ollamaStatus` (provider `listModels`, gateway, IPC handler; loopback
 * only, short timeout, never throws), `gmail.disconnect` with `revoked: false` raising the
 * `gmail_not_revoked` notice, and the start-up readiness notices (TeX engine, Chrome / Edge).
 */
import { describe, expect, it, vi } from 'vitest';
import { createNoticeService, NOTICE_MESSAGES } from '../../../src/main/app-notices/service';
import type { NoticeStore } from '../../../src/main/app-notices/store';
import { registerGmailHandlers } from '../../../src/main/gmail/handlers';
import type { GmailService } from '../../../src/main/gmail/service';
import type { IpcHandlers } from '../../../src/main/ipc/router';
import { createLlmGateway, OLLAMA_STATUS_TIMEOUT_MS } from '../../../src/main/llm/gateway';
import { registerLlmHandlers } from '../../../src/main/llm/handlers';
import { OllamaProvider } from '../../../src/main/llm/ollama';
import { createLoopbackHttpClient } from '../../../src/main/net/loopback';
import { NO_ENGINE_MESSAGE } from '../../../src/main/resume/index';
import { browserCandidates, checkReadiness, findInstalledBrowser, READINESS_MESSAGES, READINESS_NOTICE_IDS } from '../../../src/main/readiness';
import { channels, defaultSettings, type AppNotice } from '../../../src/shared/contracts';
import { fakeTransport, type FakeReply } from '../../helpers/fake-transport';


const BASE = 'http://127.0.0.1:11434';
const json = (body: unknown, status = 200): FakeReply => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

function ollamaHttp(reply: FakeReply | (() => FakeReply), base = BASE) {
  const ft = fakeTransport({ '127.0.0.1/api/tags': typeof reply === 'function' ? reply : () => reply });
  return { http: createLoopbackHttpClient({ baseUrl: base, version: '0.0.0-test', transport: ft.transport }), requests: ft.requests };
}

describe('ai.ollamaStatus', () => {
  it('lists installed models from GET /api/tags on the loopback address', async () => {
    const f = ollamaHttp(json({ models: [{ name: 'llama3.1:8b', size: 1 }, { model: 'qwen2.5:14b' }, { name: 'llama3.1:8b' }, { name: '' }] }));
    const p = new OllamaProvider({ http: f.http, baseUrl: BASE, model: '' });
    expect(await p.listModels()).toEqual(['llama3.1:8b', 'qwen2.5:14b']);
    expect(f.requests).toHaveLength(1);
    expect(f.requests[0]!.method).toBe('GET');
    expect(f.requests[0]!.url.href).toBe(`${BASE}/api/tags`);
    expect(f.requests[0]!.address).toBe('127.0.0.1');
  });

  it('is null (never a throw) for an error status, a bad body, a timeout or a refused connection', async () => {
    for (const reply of [json({ error: 'x' }, 500), json({ nope: true }), { status: 200, body: 'not json' }, { status: 200, body: '{}', delayMs: 500 }]) {
      const f = ollamaHttp(reply);
      expect(await new OllamaProvider({ http: f.http, baseUrl: BASE, model: '' }).listModels({ timeoutMs: 50 })).toBeNull();
    }
    const refused = createLoopbackHttpClient({ baseUrl: BASE, version: '0', transport: () => Promise.reject(Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' })) });
    expect(await new OllamaProvider({ http: refused, baseUrl: BASE, model: '' }).listModels()).toBeNull();
  });

  it('gateway: uses settings.ai.ollama.baseUrl, a short timeout, and maps to { reachable, models }', async () => {
    const settings = defaultSettings();
    settings.ai.ollama.baseUrl = 'http://127.0.0.1:5555';
    const f = ollamaHttp(json({ models: [{ name: 'phi4' }] }), 'http://127.0.0.1:5555');
    const created: string[] = [];
    const gw = createLlmGateway({
      getAiSettings: () => settings.ai,
      getSecretForUse: () => Promise.resolve(null),
      createOllamaHttp: (base) => {
        created.push(base);
        return f.http;
      },
    });
    expect(await gw.ollamaStatus()).toEqual({ reachable: true, models: ['phi4'] });
    expect(created).toEqual(['http://127.0.0.1:5555']);
    expect(OLLAMA_STATUS_TIMEOUT_MS).toBeLessThanOrEqual(3000);
    expect(f.requests[0]!.url.host).toBe('127.0.0.1:5555');

    const down = createLlmGateway({ getAiSettings: () => defaultSettings().ai, getSecretForUse: () => Promise.resolve(null), createOllamaHttp: () => ollamaHttp(json({}, 404)).http });
    expect(await down.ollamaStatus()).toEqual({ reachable: false, models: [] });
    // A factory that throws (e.g. a non-loopback address refused by the loopback client).
    const bad = createLlmGateway({
      getAiSettings: () => defaultSettings().ai,
      getSecretForUse: () => Promise.resolve(null),
      createOllamaHttp: () => {
        throw new Error('BLOCKED_URL');
      },
    });
    expect(await bad.ollamaStatus()).toEqual({ reachable: false, models: [] });
  });

  it('the real loopback client refuses anything but http://127.0.0.1:<port>', () => {
    expect(() => createLoopbackHttpClient({ baseUrl: 'http://localhost:11434', version: '0' })).toThrow();
    expect(() => createLoopbackHttpClient({ baseUrl: 'http://10.0.0.5:11434', version: '0' })).toThrow();
  });

  it('IPC handler: output passes the contract; a failing gateway still answers not reachable', async () => {
    const handlers: IpcHandlers = {};
    registerLlmHandlers(handlers, {
      gateway: { previewRequest: vi.fn(), ollamaStatus: () => Promise.resolve({ reachable: true, models: ['a'] }) },
      usage: { report: vi.fn() },
    });
    const out = await handlers['ai.ollamaStatus']!(undefined, {} as never);
    expect(channels['ai.ollamaStatus'].output.parse(out)).toEqual({ reachable: true, models: ['a'] });

    const failing: IpcHandlers = {};
    registerLlmHandlers(failing, { gateway: { previewRequest: vi.fn(), ollamaStatus: () => Promise.reject(new Error('boom')) }, usage: { report: vi.fn() } });
    expect(await failing['ai.ollamaStatus']!(undefined, {} as never)).toEqual({ reachable: false, models: [] });
    expect(channels['ai.ollamaStatus'].input.safeParse({ baseUrl: 'http://evil.example' }).success).toBe(false);
  });
});

// -------------------------------------------------------------------------------------------------

function memoryStore(): NoticeStore & { rows: Map<string, AppNotice & { dismissed?: boolean }> } {
  const rows = new Map<string, AppNotice & { dismissed?: boolean }>();
  return {
    rows,
    list: () => [...rows.values()].filter((r) => !r.dismissed),
    raise: (id, kind, message) => {
      if (!rows.has(id)) rows.set(id, { id, kind, message, at: '2026-11-17T00:00:00.000Z' });
    },
    resolve: (id) => void rows.delete(id),
    dismiss: (id) => {
      const r = rows.get(id);
      if (r) r.dismissed = true;
    },
    importPending: () => 0,
  };
}

describe('gmail.disconnect with revoked: false raises the gmail_not_revoked notice', () => {
  const gmailWith = (revoked: boolean) => ({ disconnect: () => Promise.resolve({ revoked }) }) as unknown as GmailService;

  it('raises once (dismissed stays dismissed); revoked: true raises nothing', async () => {
    const store = memoryStore();
    const notices = createNoticeService({ store });
    const handlers: IpcHandlers = {};
    registerGmailHandlers(handlers, { gmail: gmailWith(true), onNotRevoked: () => notices.gmailNotRevoked() });
    expect(await handlers['gmail.disconnect']!(undefined, {} as never)).toEqual({ connected: false, revoked: true });
    expect(notices.list()).toEqual([]);

    const h2: IpcHandlers = {};
    registerGmailHandlers(h2, { gmail: gmailWith(false), onNotRevoked: () => notices.gmailNotRevoked() });
    expect(await h2['gmail.disconnect']!(undefined, {} as never)).toEqual({ connected: false, revoked: false });
    expect(notices.list()).toEqual([expect.objectContaining({ id: 'gmail_not_revoked', kind: 'gmail_not_revoked', message: NOTICE_MESSAGES.gmailNotRevoked })]);
    await h2['gmail.disconnect']!(undefined, {} as never);
    expect(notices.list()).toHaveLength(1);
  });

  it('a notice that cannot be raised does not fail the disconnect', async () => {
    const handlers: IpcHandlers = {};
    registerGmailHandlers(handlers, {
      gmail: gmailWith(false),
      onNotRevoked: () => {
        throw new Error('db closed');
      },
    });
    expect(await handlers['gmail.disconnect']!(undefined, {} as never)).toEqual({ connected: false, revoked: false });
  });
});

// -------------------------------------------------------------------------------------------------

describe('start-up readiness notices', () => {
  it('raises an actionable notice per missing program and removes it once found', async () => {
    const store = memoryStore();
    expect(await checkReadiness({ hasTex: () => Promise.resolve(false), hasBrowser: () => false, notices: store })).toEqual({ tex: false, browser: false });
    expect(store.list().map((n) => [n.id, n.kind])).toEqual([
      [READINESS_NOTICE_IDS.tex, 'info'],
      [READINESS_NOTICE_IDS.browser, 'info'],
    ]);
    expect(READINESS_MESSAGES.tex).toMatch(/MacTeX.*MiKTeX.*Tectonic/);
    expect(READINESS_MESSAGES.browser).toMatch(/Chrome or Edge/);
    store.dismiss(READINESS_NOTICE_IDS.tex);
    await checkReadiness({ hasTex: () => Promise.resolve(false), hasBrowser: () => true, notices: store });
    expect(store.list()).toEqual([]);
    expect(store.rows.get(READINESS_NOTICE_IDS.tex)?.dismissed).toBe(true);
    await checkReadiness({ hasTex: () => Promise.resolve(true), hasBrowser: () => true, notices: store });
    expect(store.rows.size).toBe(0);
  });

  it('the ATS check of an unbuilt resume says what to install', () => {
    expect(NO_ENGINE_MESSAGE).toMatch(/MacTeX.*MiKTeX.*Tectonic.*prepare again/);
  });

  it('a failing probe counts as missing and never throws', async () => {
    const store = memoryStore();
    const r = await checkReadiness({ hasTex: () => Promise.reject(new Error('spawn')), hasBrowser: () => { throw new Error('fs'); }, notices: store });
    expect(r).toEqual({ tex: false, browser: false });
  });

  it('knows where Chrome and Edge install on macOS, Windows and Linux', () => {
    expect(browserCandidates('darwin', {}, '/Users/me')).toContain('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    expect(browserCandidates('darwin', {}, '/Users/me')).toContain('/Users/me/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
    const win = browserCandidates('win32', { PROGRAMFILES: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }, 'C:\\Users\\me');
    expect(win).toContain('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
    expect(win).toContain('C:\\Users\\me\\AppData\\Local\\Microsoft\\Edge\\Application\\msedge.exe');
    expect(browserCandidates('linux', {}, '/home/me')).toContain('/usr/bin/google-chrome');
    expect(findInstalledBrowser('darwin', {}, '/Users/me', (f) => f.includes('Microsoft Edge'))).toContain('Microsoft Edge');
    expect(findInstalledBrowser('darwin', {}, '/Users/me', () => false)).toBeNull();
  });
});
