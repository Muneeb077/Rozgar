/**
 * B2-02: the tracker host over Electron's `utilityProcess` (`electronUtilityForker`). Electron is not
 * available under Vitest, so a fake `utilityProcess` backed by `child_process.fork` stands in (same
 * spawn / message / exit / stderr surface). The real utility process is exercised by the e2e flow
 * spec and the packaged check.
 */
import { fork } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createExcelHost,
  electronUtilityForker,
  ExcelWorkerError,
  RSS_LIMIT_ARG,
  type ElectronUtilitySurface,
  type UtilityChildLike,
} from '../../../src/main/tracker/excel-host';

const SHIM = new URL('./fixtures/worker-shim.mjs', import.meta.url);
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

interface Spawned {
  args: string[];
  execArgv: string[];
  pid: number | undefined;
}

function fakeElectron(opts: { rssBytes?: () => number } = {}): ElectronUtilitySurface & { spawned: Spawned[] } {
  const spawned: Spawned[] = [];
  return {
    spawned,
    utilityProcess: {
      fork(modulePath, args, options) {
        const child = fork(modulePath, args, { execArgv: ['--import', tsx, ...options.execArgv], serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
        const ev = new EventEmitter();
        child.on('spawn', () => ev.emit('spawn'));
        child.on('message', (m) => ev.emit('message', m));
        child.on('exit', (code) => ev.emit('exit', code ?? 1));
        spawned.push({ args, execArgv: options.execArgv, pid: child.pid });
        const like: UtilityChildLike = {
          get pid() {
            return child.pid;
          },
          stderr: child.stderr,
          postMessage: (m: unknown) => void child.send(m as never),
          kill: () => child.kill('SIGKILL'),
          on: (event: string, listener: (...a: unknown[]) => void) => ev.on(event, listener),
        } as unknown as UtilityChildLike;
        return like;
      },
    },
    getAppMetrics: () => spawned.map((s) => ({ pid: s.pid ?? -1, memory: { workingSetSize: (opts.rssBytes?.() ?? 50e6) / 1024 } })),
  };
}

const ensure = { op: 'modify', data: null, nowMs: Date.UTC(2026, 10, 16), mutation: { kind: 'ensure' } } as const;

describe('electronUtilityForker', () => {
  it('runs requests in a utility process with the heap cap and the RSS limit argument', async () => {
    const e = fakeElectron();
    const host = createExcelHost({ entry: SHIM, memoryMb: 200, fork: electronUtilityForker(e) });
    try {
      const made = await host.run(ensure);
      expect(made.status).toBe('ok');
      const buffer = made.status === 'ok' && 'buffer' in made ? made.buffer : null;
      expect(buffer).toBeInstanceOf(Uint8Array);
      const read = await host.run({ op: 'read', data: buffer! });
      expect(read.status).toBe('ok');
      expect(e.spawned).toHaveLength(1); // reused
      expect(e.spawned[0]!.execArgv).toEqual(['--max-old-space-size=400']);
      expect(e.spawned[0]!.args).toEqual([`${RSS_LIMIT_ARG}296`]);
    } finally {
      await host.close();
    }
  }, 60_000);

  it('a child over its memory budget (sampled from app metrics) is killed: out_of_memory, then a fresh child', async () => {
    let rss = 50e6;
    const e = fakeElectron({ rssBytes: () => rss });
    const host = createExcelHost({ entry: SHIM, memoryMb: 100, timeoutMs: 20_000, fork: electronUtilityForker(e) });
    try {
      rss = 10e9;
      const err = await host.run(ensure).then(
        () => null,
        (x: unknown) => x,
      );
      expect(err).toBeInstanceOf(ExcelWorkerError);
      expect((err as ExcelWorkerError).kind).toBe('out_of_memory');
      rss = 50e6;
      expect((await host.run(ensure)).status).toBe('ok');
      expect(e.spawned).toHaveLength(2);
    } finally {
      await host.close();
    }
  }, 60_000);

  it('timeout kills the child; source entries are refused (utility processes run built code only)', async () => {
    const host = createExcelHost({ entry: SHIM, timeoutMs: 1, fork: electronUtilityForker(fakeElectron()) });
    try {
      await expect(host.run(ensure)).rejects.toMatchObject({ kind: 'timeout' });
    } finally {
      await host.close();
    }
    const src = createExcelHost({ entry: new URL('../../../src/main/tracker/worker.ts', import.meta.url), fork: electronUtilityForker(fakeElectron()) });
    await expect(src.run(ensure)).rejects.toMatchObject({ kind: 'unavailable' });
  }, 60_000);

  it('the child crashing mid-request fails only that request', async () => {
    const e = fakeElectron();
    const host = createExcelHost({ entry: SHIM, fork: electronUtilityForker(e) });
    try {
      await host.run(ensure);
      const pid = e.spawned[0]!.pid!;
      const pending = host.run(ensure);
      process.kill(pid, 'SIGKILL');
      const err = await pending.then(
        () => null,
        (x: unknown) => x,
      );
      // Killed before or after replying: either the request finished or it failed as a crash.
      if (err) expect((err as ExcelWorkerError).kind).toBe('crashed');
      expect((await host.run(ensure)).status).toBe('ok');
    } finally {
      await host.close();
    }
  }, 60_000);
});
