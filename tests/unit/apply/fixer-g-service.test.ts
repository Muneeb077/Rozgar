/**
 * Fixer M2-G (round 3): the apply orchestrator around `fillApplicationForm`, with the form fill
 * itself mocked (its real-browser side is in tests/e2e/m2-fixerG-apply.spec.ts).
 * - B2-F09: a fill that wrote into the page and then threw has recorded the activity (`markFilled`),
 *   returns a user-facing error and leaves the page watched.
 * - Health-check note: a page watched after a failed structure check is reported (`onWatchUnfilled`).
 */
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FillInput, FillReport } from '../../../src/main/apply/fill';
import { IpcHandlerError } from '../../../src/main/ipc/router';
import { preparedContext } from '../../helpers/apply-fixtures';

const fillMock = vi.hoisted(() => ({ impl: null as null | ((input: FillInput) => Promise<FillReport>) }));
vi.mock('../../../src/main/apply/fill', async (orig) => {
  const real = await orig<Record<string, unknown>>();
  return { ...real, fillApplicationForm: (_p: unknown, _a: unknown, input: FillInput) => fillMock.impl!(input) };
});

const { createApplyService } = await import('../../../src/main/apply/service');

const URL_ = 'https://jobs.lever.co/a/ccdecc93-aef2-4b2b-a981-6843f3c16221';
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rozgar-fixer-g-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  fillMock.impl = null;
});

function fakePage(): Page & EventEmitter {
  const e = new EventEmitter() as Page & EventEmitter;
  Object.assign(e, { url: () => URL_, mainFrame: () => ({}), evaluate: () => Promise.resolve(null) });
  return e;
}

function rig() {
  const ctx = preparedContext(dir, URL_, { atsType: 'lever' });
  const page = fakePage();
  const calls: string[] = [];
  const service = createApplyService({
    loadForFill: () => ctx,
    markFilled: (id) => {
      calls.push(`markFilled ${id}`);
      return { ...ctx.application, status: 'filled' };
    },
    markApplied: (id) => calls.push(`markApplied ${id}`),
    onUnconfirmed: (id, reason) => calls.push(`unconfirmed ${id} ${reason}`),
    onWatchUnfilled: (id) => calls.push(`watchUnfilled ${id}`),
    openExternal: () => Promise.resolve({ opened: true }),
    browser: { openPage: () => Promise.resolve(page), close: () => Promise.resolve(), channel: () => 'chrome' },
    artifactsDir: join(dir, 'artifacts'),
    confirmation: { pollMs: 60_000, timeoutMs: 60_000 },
  });
  return { ctx, page, calls, service };
}

const report = (ok: boolean): FillReport => ({
  ats: 'lever',
  health: ok ? { ok: true, problems: [] } : { ok: false, problems: ['resume input missing'] },
  fields: [],
  resumeUploaded: ok,
  coverLetter: 'none',
  blockedSubmitAttempts: 0,
});

describe('B2-F09: a fill that throws after writing keeps its activity', () => {
  it('first write → markFilled before the later step throws; user-facing error; the page stays watched', async () => {
    const { ctx, page, calls, service } = rig();
    fillMock.impl = async (input) => {
      await input.onFirstWrite?.();
      await input.onFirstWrite?.();
      throw new Error('Target page, context or browser has been closed');
    };
    const err = await service.fill(ctx.application.jobId).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IpcHandlerError);
    expect((err as Error).message).toMatch(/stopped partway/);
    expect(calls).toEqual([`markFilled ${ctx.application.id}`]);
    page.emit('close');
    await new Promise((r) => setTimeout(r, 5));
    expect(calls).toEqual([`markFilled ${ctx.application.id}`, `unconfirmed ${ctx.application.id} page_closed`]);
    // Not busy afterwards.
    fillMock.impl = () => Promise.resolve(report(true));
    await expect(service.fill(ctx.application.jobId)).resolves.toMatchObject({ outcome: 'browser_filled' });
    await service.dispose();
  });

  it('a throw before any write marks nothing and is not reported as partial', async () => {
    const { ctx, calls, service } = rig();
    fillMock.impl = () => Promise.reject(new Error('boom'));
    await expect(service.fill(ctx.application.jobId)).rejects.toThrow('boom');
    expect(calls).toEqual([]);
    await service.dispose();
  });
});

describe('Health-check note: a watched structure-check failure is reported', () => {
  it('onWatchUnfilled is called; markFilled is not', async () => {
    const { ctx, page, calls, service } = rig();
    fillMock.impl = () => Promise.resolve(report(false));
    await expect(service.fill(ctx.application.jobId)).resolves.toMatchObject({ outcome: 'prepare_only' });
    expect(calls).toEqual([`watchUnfilled ${ctx.application.id}`]);
    page.emit('close');
    await new Promise((r) => setTimeout(r, 5));
    expect(calls).toEqual([`watchUnfilled ${ctx.application.id}`, `unconfirmed ${ctx.application.id} page_closed`]);
    await service.dispose();
  });
});
