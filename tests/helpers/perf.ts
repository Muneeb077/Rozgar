/**
 * Load-tolerant wall-clock budgets for CPU-bound work (B1-05, RB01 timing flake).
 *
 * Linear-time and "refused promptly" tests compare work against a fixed budget. A bare
 * `performance.now()` check flakes when every suite runs in parallel on a loaded machine. Here:
 *
 * 1. The work runs once; under the budget, done (the normal case costs nothing extra).
 * 2. Otherwise it runs twice more and the **median of the 3** is compared against the budget scaled
 *    by a **load factor**: the median time of a fixed calibration loop now, divided by its time on
 *    an idle machine ({@link CALIBRATION_REFERENCE_MS}), clamped to [{@link LOAD_FLOOR},
 *    {@link MAX_LOAD_FACTOR}]. The floor exists because a slow first run already shows the machine
 *    is loaded, and short calibration samples under-read bursty load (GC, memory bandwidth, other
 *    Vitest workers): seen in practice as 5x slower work with a calibration factor of ~1.1.
 *
 * A real super-linear regression (seconds to minutes on the hostile inputs) still fails: the
 * budgets are 10-100x the idle times and the factor is capped. For waits that cannot be repeated
 * (a TeX timeout, a slow handler) use {@link expectElapsedWithin}, which only applies the factor.
 */
import { expect } from 'vitest';

/** Idle time of {@link calibrationLoop} on the reference machine (Apple silicon laptop), ms. */
export const CALIBRATION_REFERENCE_MS = 6;
/** Upper bound on the load factor, so a pathological slowdown can never hide behind load. */
export const MAX_LOAD_FACTOR = 8;
/** Lower bound on the load factor once a run was over budget (see the file header). */
export const LOAD_FLOOR = 2;

let sink = 0;
const CAL_TEXT = Array.from({ length: 12_000 }, (_, i) => `w${i % 97} ${i % 10}${i % 7} `).join('');

/**
 * A fixed workload shaped like the code under test (long-string regex scans with replacement
 * allocation, plus a numeric sort), long enough (~10 ms idle) to be preempted like the real work.
 */
export function calibrationLoop(): void {
  const out = CAL_TEXT.replace(/\d+\s/g, (m) => `[${m.length}]`).replace(/w(\d)/g, 'v$1');
  const nums = Array.from({ length: 30_000 }, (_, i) => (i * 7919) % 10_007);
  nums.sort((a, b) => a - b);
  sink = (sink + out.length + (nums[100] ?? 0)) % 1_000_003;
}

function timeOnce(fn: () => unknown): number {
  const t = performance.now();
  fn();
  return performance.now() - t;
}

async function timeOnceAsync(fn: () => unknown): Promise<number> {
  const t = performance.now();
  await fn();
  return performance.now() - t;
}

const median3 = (xs: readonly number[]) => [...xs].sort((a, b) => a - b)[1]!;

/** How much slower than idle this machine is right now (median of 3 calibration runs), in [FLOOR, MAX]. */
export function loadFactor(): number {
  calibrationLoop(); // warm-up (JIT)
  const ms = median3([timeOnce(calibrationLoop), timeOnce(calibrationLoop), timeOnce(calibrationLoop)]);
  return Math.min(MAX_LOAD_FACTOR, Math.max(LOAD_FLOOR, ms / CALIBRATION_REFERENCE_MS));
}

function fail(label: string, runs: readonly number[], budgetMs: number, factor: number): string {
  const r = runs.map((x) => x.toFixed(1)).join(', ');
  return `${label || 'work'}: median of [${r}] ms over budget ${budgetMs} ms x load ${factor.toFixed(2)}`;
}

/** Asserts that synchronous `fn` stays within `budgetMs` (see the file header). Returns the first time. */
export function expectWithinBudget(fn: () => unknown, budgetMs: number, label = ''): number {
  const first = timeOnce(fn);
  if (first < budgetMs) return first;
  const runs = [first, timeOnce(fn), timeOnce(fn)];
  const factor = loadFactor();
  expect(median3(runs), fail(label, runs, budgetMs, factor)).toBeLessThan(budgetMs * factor);
  return first;
}

/** {@link expectWithinBudget} for async work. Resolves with the first run's result. */
export async function expectWithinBudgetAsync<T>(fn: () => Promise<T>, budgetMs: number, label = ''): Promise<T> {
  const t = performance.now();
  const value = await fn();
  const first = performance.now() - t;
  if (first < budgetMs) return value;
  const runs = [first, await timeOnceAsync(fn), await timeOnceAsync(fn)];
  const factor = loadFactor();
  expect(median3(runs), fail(label, runs, budgetMs, factor)).toBeLessThan(budgetMs * factor);
  return value;
}

/**
 * For waits that are not repeatable (a timeout firing, a child being killed): `performance.now() -
 * startedMs` must stay within `budgetMs`, scaled by the current load factor.
 */
export function expectElapsedWithin(startedMs: number, budgetMs: number, label = ''): void {
  expectDurationWithin(performance.now() - startedMs, budgetMs, label);
}

/** An already measured, non-repeatable duration must stay within `budgetMs` x the load factor. */
export function expectDurationWithin(elapsedMs: number, budgetMs: number, label = ''): void {
  if (elapsedMs < budgetMs) return;
  const factor = loadFactor();
  expect(elapsedMs, fail(label, [elapsedMs], budgetMs, factor)).toBeLessThan(budgetMs * factor);
}

/** The time to pass as `startedMs` to {@link expectElapsedWithin}. */
export const now = (): number => performance.now();

/** Below this a single run is never over any budget in the suite (all budgets are >= 200 ms). */
const FAST_MS = 50;

/**
 * Drop-in replacement for a `timed(fn)` measurement that is compared against a fixed budget: one run
 * when it is fast, else the median of 3 runs divided by the current load factor.
 */
export function loadAdjustedMs(fn: () => unknown): number {
  const first = timeOnce(fn);
  if (first < FAST_MS) return first;
  // Calibration samples interleaved with the re-runs, so they see the same load.
  const cal = [timeOnce(calibrationLoop)];
  const runs = [first];
  for (let i = 0; i < 2; i += 1) {
    runs.push(timeOnce(fn));
    cal.push(timeOnce(calibrationLoop));
  }
  return median3(runs) / factorOf(cal);
}

/** {@link loadAdjustedMs} for async work. */
export async function loadAdjustedMsAsync(fn: () => Promise<unknown>): Promise<number> {
  const first = await timeOnceAsync(fn);
  if (first < FAST_MS) return first;
  const cal = [timeOnce(calibrationLoop)];
  const runs = [first];
  for (let i = 0; i < 2; i += 1) {
    runs.push(await timeOnceAsync(fn));
    cal.push(timeOnce(calibrationLoop));
  }
  return median3(runs) / factorOf(cal);
}

function factorOf(cal: readonly number[]): number {
  return Math.min(MAX_LOAD_FACTOR, Math.max(LOAD_FLOOR, median3(cal) / CALIBRATION_REFERENCE_MS));
}
