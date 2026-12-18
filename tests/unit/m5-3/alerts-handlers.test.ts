/**
 * M5-3 IPC handlers: alertsList paging (opaque cursor), alertsDismiss (ids / all), checkNow,
 * openPage (stored URL only, http upgraded, through the external-link opener). `watchlist.summary` is
 * M5-1's handler only (B5-A01); dismissing the last unread alert resolves the watcher notice (B5-A12).
 * Inputs go through the real contract schemas, as the router would parse them.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { channels as IpcContract } from '../../../src/shared/contracts';
import type { HandlerContext, IpcHandlers } from '../../../src/main/ipc/router';
import { registerWatchlistAlertHandlers } from '../../../src/main/watchlist/alerts-handlers';
import { watcherEnv, type WatcherEnv } from './watcher-env';

let env: WatcherEnv;
let handlers: IpcHandlers;
let opened: string[];
let starts: Array<{ trigger: string; companyId?: number }>;
let resolved: string[];
const ctx = { event: { sender: { id: 7 } } } as unknown as HandlerContext;

function call<K extends 'watchlist.alertsList' | 'watchlist.alertsDismiss' | 'watchlist.checkNow' | 'watchlist.openPage'>(channel: K, input: unknown): Promise<z.output<(typeof IpcContract)[K]['output']>> {
  const h = handlers[channel] as (i: unknown, c: HandlerContext) => unknown;
  return Promise.resolve()
    .then(() => h(IpcContract[channel].input.parse(input), ctx))
    .then((out) => IpcContract[channel].output.parse(out) as z.output<(typeof IpcContract)[K]['output']>);
}

beforeEach(async () => {
  env = await watcherEnv();
  handlers = {};
  opened = [];
  starts = [];
  resolved = [];
  registerWatchlistAlertHandlers(handlers, {
    alerts: env.watch.alerts,
    store: env.store,
    watcher: {
      start: (trigger, options) => {
        starts.push({ trigger, ...options });
        return { started: true };
      },
    },
    notices: { resolve: (id) => resolved.push(id) },
    openExternal: (url) => {
      opened.push(url);
      return Promise.resolve({ opened: true });
    },
    now: () => env.now(),
  });
});
afterEach(() => env.cleanup());

function seedAlerts(n: number): number {
  const id = env.addPage('Acme', 'http://acme.example.com/careers');
  for (let i = 0; i < n; i++) env.watch.alerts.insert({ companyId: id, url: 'http://acme.example.com/careers', detectedAt: env.now().toISOString(), lines: [`Developer ${i}`] });
  return id;
}

describe('watchlist alert handlers', () => {
  it('pages alerts newest first with an opaque cursor', async () => {
    seedAlerts(5);
    const first = await call('watchlist.alertsList', { limit: 2 });
    expect(first.alerts.map((a) => a.lines[0])).toEqual(['Developer 4', 'Developer 3']);
    expect(first.nextCursor).toMatch(/^a\d+$/);
    const second = await call('watchlist.alertsList', { limit: 2, cursor: first.nextCursor! });
    expect(second.alerts.map((a) => a.lines[0])).toEqual(['Developer 2', 'Developer 1']);
    const third = await call('watchlist.alertsList', { limit: 2, cursor: second.nextCursor! });
    expect(third.alerts.map((a) => a.lines[0])).toEqual(['Developer 0']);
    expect(third.nextCursor).toBeNull();
    await expect(call('watchlist.alertsList', { cursor: 'a0' })).rejects.toThrow(/no longer valid/);
    await expect(call('watchlist.alertsList', { cursor: "1' OR 1=1" })).rejects.toThrow(/no longer valid/);
  });

  it('dismisses by id or all; dismissed alerts show only on request', async () => {
    seedAlerts(3);
    const [a] = (await call('watchlist.alertsList', {})).alerts;
    expect(await call('watchlist.alertsDismiss', { ids: [a!.id] })).toEqual({ dismissed: 1 });
    expect(await call('watchlist.alertsDismiss', { ids: [a!.id] })).toEqual({ dismissed: 0 });
    expect(env.watch.alerts.unreadCount()).toBe(2);
    expect(await call('watchlist.alertsDismiss', { all: true })).toEqual({ dismissed: 2 });
    expect((await call('watchlist.alertsList', {})).alerts).toEqual([]);
    expect((await call('watchlist.alertsList', { includeDismissed: true })).alerts).toHaveLength(3);
  });

  it('checkNow starts a manual run (all, or one company)', async () => {
    expect(await call('watchlist.checkNow', {})).toEqual({ started: true });
    expect(await call('watchlist.checkNow', { companyId: 3 })).toEqual({ started: true });
    expect(starts).toEqual([{ trigger: 'manual' }, { trigger: 'manual', companyId: 3 }]);
  });

  it('openPage opens the stored careers URL (http upgraded to https), never a renderer URL', async () => {
    const id = seedAlerts(0);
    expect(await call('watchlist.openPage', { companyId: id })).toEqual({ opened: true });
    expect(opened).toEqual(['https://acme.example.com/careers']);
    expect(() => IpcContract['watchlist.openPage'].input.parse({ companyId: id, url: 'https://evil.example' })).toThrow();
    await expect(call('watchlist.openPage', { companyId: 9999 })).rejects.toThrow(/no careers page/);
  });

  it('B5-A01: registers no watchlist.summary (M5-1\'s handler is the only one)', () => {
    expect(handlers['watchlist.summary']).toBeUndefined();
  });

  it('B5-A12: dismissing the last unread alert (one by one or all) resolves the watcher notice', async () => {
    seedAlerts(2);
    const [a, b] = (await call('watchlist.alertsList', {})).alerts;
    await call('watchlist.alertsDismiss', { ids: [a!.id] });
    expect(resolved).toEqual([]);
    await call('watchlist.alertsDismiss', { ids: [b!.id] });
    expect(resolved).toEqual(['watchlist_alerts:*']);
    env.watch.alerts.insert({ companyId: env.addPage('Beta', 'https://beta.example.com/careers'), url: 'https://beta.example.com/careers', detectedAt: env.now().toISOString(), lines: ['Data Engineer'] });
    await call('watchlist.alertsDismiss', { all: true });
    expect(resolved).toEqual(['watchlist_alerts:*', 'watchlist_alerts:*']);
  });
});
