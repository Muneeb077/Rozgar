/** tests/helpers/perf.ts: the load-tolerant budget helper still catches real slowness. */
import { describe, expect, it } from 'vitest';
import { expectDurationWithin, expectWithinBudget, loadAdjustedMs, loadFactor, LOAD_FLOOR, MAX_LOAD_FACTOR } from '../helpers/perf';

const busy = (ms: number) => {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // spin
  }
};

describe('perf helper', () => {
  it('load factor is clamped to [FLOOR, MAX]', () => {
    const f = loadFactor();
    expect(f).toBeGreaterThanOrEqual(LOAD_FLOOR);
    expect(f).toBeLessThanOrEqual(MAX_LOAD_FACTOR);
  });
  it('fast work is measured once and passes', () => {
    let runs = 0;
    expect(loadAdjustedMs(() => (runs += 1))).toBeLessThan(50);
    expect(runs).toBe(1);
    expectWithinBudget(() => undefined, 200);
  });
  it('slow work is re-run (median of 3) and fails far beyond budget x MAX', () => {
    let runs = 0;
    expect(() =>
      expectWithinBudget(() => {
        runs += 1;
        busy(60);
      }, 5),
    ).toThrow(/median of \[/);
    expect(runs).toBe(3);
    expect(() => expectDurationWithin(10_000, 100)).toThrow(/over budget 100 ms/);
  });
});
