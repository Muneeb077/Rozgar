/**
 * M4-4 (B2-FA04): tries to reproduce the rare "no window, no quit" start-up hang on purpose.
 *
 * Opt-in (it takes minutes and loads the machine): `ROZGAR_E2E_STARTUP_STRESS=<rounds>`, e.g.
 *
 *   npm run build && ROZGAR_E2E_STARTUP_STRESS=5 npx playwright test m4-4-startup-stress --workers=1
 *
 * Each round, with every CPU core kept busy by a spinning child process and a disk writer churning
 * 64 MB files in the temp dir (fsync each time):
 * 1. three unpackaged apps start at the same time (three throwaway profiles);
 * 2. one app is killed with SIGKILL after its window loaded (an abnormal exit, as when the e2e watchdog
 *    or the OS kills it), then started again on the same profile: the M4-2 finding was that macOS's
 *    "reopen windows?" alert after an abnormal exit froze start-up before `ready`; Rozgar now never
 *    restores windows (`ApplePersistenceIgnoreState`), so no saved state may be written for it.
 * Every launch goes through the net guard and its B2-FA04 watchdog (a hang fails fast with
 * diagnostics in `test-results/startup-hang-*`). Timings go to `test-results/m4-4-startup-stress.json`
 * and the findings to `docs/loop/M4/NOTES-startup.md`.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, homedir, loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, test, type ElectronApplication } from './net-guard';
import { MOCK_KEYCHAIN } from './launch-args';
import { readAppLog, waitFor } from './helpers/packaged';

const rounds = Number(process.env['ROZGAR_E2E_STARTUP_STRESS'] ?? 0);
const appRoot = join(import.meta.dirname, '..', '..');
const SAVED_STATE = join(homedir(), 'Library', 'Saved Application State');

interface Timing {
  round: number;
  kind: 'parallel' | 'after-sigkill';
  ms: number;
  rendererLoadedMs: number | null;
  load: number;
}

/** Busy-loop children (one per core) and a disk writer; returns a stopper. */
function loadMachine(dir: string): () => void {
  const kids: ChildProcess[] = [];
  for (let i = 0; i < cpus().length; i++) kids.push(spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }));
  const disk = join(dir, 'disk-churn');
  mkdirSync(disk, { recursive: true });
  const writer = [
    "const fs = require('node:fs'); const path = require('node:path');",
    'const dir = process.argv[1]; const buf = Buffer.alloc(64 * 1024 * 1024, 7); let i = 0;',
    'for (;;) { const f = path.join(dir, `f${i++ % 4}`); const fd = fs.openSync(f, "w"); fs.writeSync(fd, buf); fs.fsyncSync(fd); fs.closeSync(fd); }',
  ].join('\n');
  kids.push(spawn(process.execPath, ['-e', writer, disk], { stdio: 'ignore' }));
  return () => {
    for (const k of kids) k.kill('SIGKILL');
  };
}

const env = (): Record<string, string> => {
  const e = { ...process.env } as Record<string, string>;
  delete e['ELECTRON_RENDERER_URL'];
  return e;
};

async function start(userData: string): Promise<{ app: ElectronApplication; ms: number }> {
  const t0 = Date.now();
  const app = await electron.launch({ args: [appRoot, `--user-data-dir=${userData}`, MOCK_KEYCHAIN], cwd: appRoot, env: env() });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, ms: Date.now() - t0 };
}

const savedStateFor = () => (existsSync(SAVED_STATE) ? readdirSync(SAVED_STATE).filter((n) => /electron|rozgar/i.test(n)) : []);

test.describe('B2-FA04: start-up under load (opt-in)', () => {
  test.skip(!rounds, 'set ROZGAR_E2E_STARTUP_STRESS=<rounds>');

  test('parallel launches and a restart after SIGKILL, with every core busy and the disk churning', async () => {
    test.setTimeout(rounds * 180_000 + 60_000);
    const dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-stress-'));
    const timings: Timing[] = [];
    const before = savedStateFor();
    const stop = loadMachine(dir);
    try {
      await new Promise((r) => setTimeout(r, 3_000));
      for (let round = 1; round <= rounds; round++) {
        // 1. Three at once.
        const profiles = [0, 1, 2].map((i) => join(dir, `r${round}-p${i}`));
        const t0 = Date.now();
        const started = await Promise.all(profiles.map((p) => start(p)));
        for (const [i, s] of started.entries()) {
          const loaded = await waitFor(() => readAppLog(profiles[i]!).includes('"msg":"renderer loaded"'), 20_000);
          timings.push({ round, kind: 'parallel', ms: s.ms, rendererLoadedMs: loaded ? Date.now() - t0 : null, load: loadavg()[0]! });
        }
        await Promise.all(started.map((s) => s.app.close()));

        // 2. Abnormal exit, then a restart on the same profile.
        const ud = join(dir, `r${round}-kill`);
        const first = await start(ud);
        expect(await waitFor(() => readAppLog(ud).includes('"msg":"renderer loaded"'), 20_000)).toBe(true);
        const pid = first.app.process().pid!;
        const gone = new Promise((r) => first.app.process().once('exit', r));
        process.kill(pid, 'SIGKILL');
        await gone;
        await first.app.close().catch(() => undefined);
        const again = await start(ud);
        timings.push({ round, kind: 'after-sigkill', ms: again.ms, rendererLoadedMs: null, load: loadavg()[0]! });
        await again.app.close();
      }
    } finally {
      stop();
      mkdirSync(join(appRoot, 'test-results'), { recursive: true });
      writeFileSync(join(appRoot, 'test-results', 'm4-4-startup-stress.json'), `${JSON.stringify({ cores: cpus().length, timings }, null, 2)}\n`);
      rmSync(dir, { recursive: true, force: true });
    }
    // Every launch opened its window (the watchdog would have thrown otherwise).
    expect(timings.length).toBe(rounds * 4);
    // No saved window state for the app appeared, so no "reopen windows?" alert can follow.
    expect(savedStateFor()).toEqual(before);
  });
});
