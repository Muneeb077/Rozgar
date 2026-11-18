/**
 * Renderer test helpers (jsdom): a fake `window.rozgar` built from per-channel handlers, fixture
 * builders, and an axe check for labels/roles (colour contrast is checked in the e2e run, where a
 * real engine computes styles).
 */
import axe from 'axe-core';
import { cleanup } from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
import type { IpcChannelName, IpcInput, IpcOutput } from '../../../src/shared/contracts/ipc';
import { formatIpcErrorMessage, IPC_CHANNEL_NAMES, type IpcErrorCode } from '../../../src/shared/contracts/ipc-channels';
import type { ApplicationListItem, JobRecord, ReviewItem } from '../../../src/shared/contracts';

export type Handlers = { [K in IpcChannelName]?: (input: IpcInput<K>) => IpcOutput<K> | Promise<IpcOutput<K>> };

/** Error as the preload throws it. */
export function ipcError(code: IpcErrorCode, message = '') {
  return new Error(formatIpcErrorMessage({ code, message }));
}

/**
 * Installs a frozen fake bridge. Channels without a handler reject with NOT_IMPLEMENTED (like main
 * before a module registers). Returns a spy per channel.
 */
export function installBridge(handlers: Handlers) {
  const calls = vi.fn<(channel: IpcChannelName, input: unknown) => void>();
  const api: Record<string, Record<string, (input?: unknown) => Promise<unknown>>> = {};
  for (const channel of IPC_CHANNEL_NAMES) {
    const [ns, method] = channel.split('.') as [string, string];
    (api[ns] ??= {})[method] = async (input?: unknown) => {
      calls(channel, input);
      const h = handlers[channel] as ((i: unknown) => unknown) | undefined;
      if (!h) throw ipcError('NOT_IMPLEMENTED', `${channel} is not implemented`);
      return await h(input);
    };
  }
  Object.defineProperty(globalThis, 'rozgar', { value: Object.freeze(api), configurable: true, writable: false });
  return {
    calls,
    callsOf: (channel: IpcChannelName) => calls.mock.calls.filter(([c]) => c === channel).map(([, i]) => i),
  };
}

afterEach(() => {
  cleanup();
  delete (globalThis as { rozgar?: unknown }).rozgar;
});

let jobSeq = 0;
export function job(over: Partial<JobRecord> = {}): JobRecord {
  const id = over.id ?? ++jobSeq + 100;
  return {
    id,
    companyId: 1,
    source: 'greenhouse',
    externalId: `ext-${id}`,
    url: `https://job-boards.greenhouse.io/acme/jobs/${id}`,
    applyUrl: `https://job-boards.greenhouse.io/acme/jobs/${id}`,
    applyEmail: null,
    atsType: 'greenhouse',
    companyName: 'Acme Robotics',
    boardSlug: 'acme',
    title: `Developer ${id}`,
    location: 'Toronto, ON',
    city: 'Toronto',
    province: 'ON',
    remote: 'hybrid',
    level: 'junior',
    roleFamily: 'tech',
    lang: 'en',
    description: '<p>Build things.</p>',
    postedAt: '2026-11-10T12:00:00.000Z',
    dedupeHash: `h-${id}`,
    reviewState: 'queued',
    discoveredAt: '2026-11-11T12:00:00.000Z',
    ...over,
  };
}

export function item(over: Partial<JobRecord> = {}, score: number | null = 80): ReviewItem {
  const j = job(over);
  return {
    job: j,
    match: score === null ? null : { jobId: j.id, score, matchedSkills: ['TypeScript', 'React'], missingSkills: ['Kubernetes'], model: 'mock' },
  };
}

export function appItem(id: number, over: Partial<ApplicationListItem['application']> = {}, title = `Role ${id}`, company = 'Contoso'): ApplicationListItem {
  return {
    application: {
      id,
      jobId: id + 1000,
      channel: 'ats_form',
      status: 'prepared',
      preparedAt: '2026-11-12T10:00:00.000Z',
      appliedAt: null,
      trackerRowId: null,
      revision: 1,
      approvedRevision: null,
      ...over,
    },
    jobTitle: title,
    companyName: company,
    jobUrl: `https://job-boards.greenhouse.io/contoso/jobs/${id}`,
  };
}

export const IDLE_STATUS: IpcOutput<'discovery.status'> = {
  state: 'idle',
  runId: null,
  startedAt: null,
  finishedAt: null,
  progress: { sourcesDone: 0, sourcesTotal: 0, jobsFound: 0, jobsNew: 0 },
  errors: [],
  nextRunAt: null,
};

/** Handlers every shell render needs (notices, pending confirmations, discovery). */
export function baseHandlers(): Handlers {
  return {
    'app.notices': () => [],
    'app.dismissNotice': () => ({ ok: true }),
    'applications.pendingConfirmations': () => [],
    'discovery.status': () => IDLE_STATUS,
    'discovery.history': () => [],
    'jobs.list': () => ({ items: [], total: 0 }),
    'applications.list': () => [],
  };
}

/** axe on `root`: labels, names, roles, ARIA validity. Fails with the rule ids and targets. */
export async function expectNoAxeViolations(root: Element = document.body) {
  const result = await axe.run(root, {
    rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    resultTypes: ['violations'],
  });
  const problems = result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect(problems).toEqual([]);
}
