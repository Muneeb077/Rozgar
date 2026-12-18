/**
 * M5 Fixer S — B5-B07: each watcher run first deletes `robots_cache` rows older than 30 days.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pruneRobotsCache, ROBOTS_CACHE_PRUNE_MS } from '../../../src/main/watcher/fetch';
import { careersHtml, watcherEnv, type WatcherEnv } from '../../unit/m5-3/watcher-env';

let env: WatcherEnv;
beforeEach(async () => {
  env = await watcherEnv();
});
afterEach(() => env.cleanup());

const DAY = 86_400_000;
const put = (host: string, ageMs: number) =>
  env.watch.robots.put({ host, fetchedAt: new Date(env.now().getTime() - ageMs).toISOString(), rules: { v: 1, rules: [] } });

describe('B5-B07: robots_cache pruning', () => {
  it('keeps rows up to 30 days old and deletes older ones', () => {
    expect(ROBOTS_CACHE_PRUNE_MS).toBe(30 * DAY);
    put('fresh.example.com', 1 * DAY);
    put('stale-but-kept.example.com', 29 * DAY);
    put('old.example.com', 31 * DAY);
    put('ancient.example.com', 400 * DAY);
    expect(pruneRobotsCache(env.watch.robots, env.now())).toBe(2);
    expect(env.watch.robots.get('fresh.example.com')).not.toBeNull();
    expect(env.watch.robots.get('stale-but-kept.example.com')).not.toBeNull();
    expect(env.watch.robots.get('old.example.com')).toBeNull();
    expect(env.watch.robots.get('ancient.example.com')).toBeNull();
  });

  it('a watcher run prunes old rows and keeps the robots rules it just used', async () => {
    put('old.example.com', 45 * DAY);
    env.addPage('Live', 'https://live.example.com/careers');
    env.pages.html('https://live.example.com/careers', careersHtml(['Developer']));
    await env.watcher().run('manual');
    expect(env.watch.robots.get('old.example.com')).toBeNull();
    expect(env.watch.robots.get('live.example.com')).not.toBeNull();
  });
});
