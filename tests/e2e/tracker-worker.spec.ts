/**
 * B1-B06 layer 2 in the built app: `npm run build` emits the ExcelJS worker as its own file,
 * `out/main/tracker-worker.js` (ExcelJS bundled into it), the runtime resolver finds it from the main
 * bundle and from a chunk, and under Electron's own runtime the TrackerService works through it while
 * zip bombs past the guard end in `too_large` with the process alive.
 */
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveTrackerWorker, TRACKER_WORKER_FILE } from '../../src/main/tracker/excel-host';

const appRoot = join(import.meta.dirname, '..', '..');
const outMain = join(appRoot, 'out', 'main');
const workerFile = join(outMain, TRACKER_WORKER_FILE);

test('the build emits out/main/tracker-worker.js with ExcelJS bundled in', () => {
  expect(existsSync(workerFile)).toBe(true);
  const code = readFileSync(workerFile, 'utf8');
  // exceljs is a devDependency: it must be inside the worker, not imported from node_modules.
  expect(code).not.toMatch(/from\s*["']exceljs["']|require\(["']exceljs["']\)/);
  expect(code).toContain('parentPort');
});

test('the runtime resolver finds the built worker from the main bundle and from a chunk', () => {
  for (const from of [join(outMain, 'index.js'), join(outMain, 'chunks', 'any-chunk.js')]) {
    const entry = resolveTrackerWorker(pathToFileURL(from).href);
    expect(entry).not.toBeNull();
    expect(entry!.source).toBe(false);
    expect(fileURLToPath(entry!.url)).toBe(workerFile);
  }
  expect(resolveTrackerWorker(pathToFileURL(join(tmpdir(), 'nowhere', 'index.js')).href)).toBeNull();
});

test('under Electron, the tracker runs through the built worker and survives bombs past the guard', () => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-tracker-'));
  try {
    const electron = createRequire(import.meta.url)('electron') as unknown as string;
    const stdout = execFileSync(electron, ['--import', 'tsx', join(import.meta.dirname, 'tracker-worker-probe.ts'), workerFile, dir], {
      cwd: appRoot,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
      timeout: 170_000,
    });
    const result = JSON.parse(stdout.trim().split('\n').pop()!) as Record<string, unknown>;
    expect(result['electron']).toBeTruthy();
    expect(result['ensure']).toMatchObject({ ok: true, value: { created: true } });
    expect(result['append']).toMatchObject({ ok: true, value: { appended: true } });
    expect(result['read']).toEqual({ 'RZ-1': 'Applied' });
    expect(result['bomb_merge']).toBe('too_large');
    expect(result['bomb_strings']).toBe('too_large');
    expect(result['afterBombs']).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
