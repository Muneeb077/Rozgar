/**
 * M2-1 perf acceptance: a registry of 3,000 boards (1,000 per ATS), each answering with a recorded
 * fixture made unique per board (ids, URLs, company), goes through a full run (fetch, normalize,
 * dedupe, filter, upsert, queue) within budget; the second run (all 304) is cheaper still.
 * Budgets go through tests/helpers/perf.ts (load-adjusted, non-repeatable runs).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HttpClient, HttpResponse, JobRecord } from '../../../src/shared/contracts';
import { createDiscoveryService } from '../../../src/main/discovery';
import { createDiscoveryRepos, type BoardAtsType, type DiscoveryRepos } from '../../../src/main/repos';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { discoverySettings } from '../../helpers/discovery-fixtures';
import { expectDurationWithin, now as perfNow } from '../../helpers/perf';
import { fixtureJson } from '../../unit/sources/helpers';

const PER_ATS = 1000;
/** Idle ≈ 4.2 s on the reference laptop (≈ 7.7k stored postings through the whole pipeline). */
const FIRST_RUN_BUDGET_MS = 20_000;
/** Idle ≈ 0.7 s: 3,000 304s, no parsing, one indexed "still live" update per board. */
const SECOND_RUN_BUDGET_MS = 5_000;

const FIXTURES: Record<BoardAtsType, Array<{ slug: string; body: unknown }>> = {
  greenhouse: ['ada18', 'geotab', 'hootsuite'].map((s) => ({ slug: s, body: fixtureJson(`recorded/greenhouse-${s}.json`) })),
  lever: ['fullscript', 'pointclickcare', 'waveapps', 'd2l'].map((s) => ({ slug: s, body: fixtureJson(`recorded/lever-${s}.json`) })),
  ashby: ['cohere', '1password', 'wealthsimple'].map((s) => ({ slug: s, body: fixtureJson(`recorded/ashby-${s}.json`) })),
};

/** The fixture of board `n`, rewritten so its postings are distinct from every other board's. */
function boardBody(ats: BoardAtsType, slug: string, n: number): unknown {
  const pool = FIXTURES[ats];
  const f = pool[n % pool.length]!;
  const text = JSON.stringify(f.body).split(`/${f.slug}/`).join(`/${slug}/`);
  const body = JSON.parse(text) as unknown;
  const relabel = (p: Record<string, unknown>) => {
    p['id'] = typeof p['id'] === 'number' ? Number(`${n + 1}${p['id']}`.slice(0, 15)) : `${slug}-${String(p['id'])}`;
    if ('company_name' in p) p['company_name'] = `Company ${slug}`;
    for (const k of ['absolute_url', 'hostedUrl', 'applyUrl', 'jobUrl']) {
      if (typeof p[k] === 'string') p[k] = `${p[k]}-${slug}`;
    }
  };
  if (Array.isArray(body)) body.forEach((p) => relabel(p as Record<string, unknown>));
  else for (const p of (body as { jobs: Array<Record<string, unknown>> }).jobs) relabel(p);
  return body;
}

let t: TestDb;
let repos: DiscoveryRepos;
beforeEach(async () => {
  t = await openTestDb('rozgar-disc-perf-');
  repos = createDiscoveryRepos(t.db.orm);
});
afterEach(() => t.cleanup());

describe('discovery performance', () => {
  it(`processes ${PER_ATS * 3} boards within budget, and a 304 re-run faster`, { timeout: 120_000 }, async () => {
    const bodies = new Map<string, unknown>();
    for (const ats of ['greenhouse', 'lever', 'ashby'] as const) {
      const boards = Array.from({ length: PER_ATS }, (_, i) => ({ name: `Company ${ats}${i}`, atsType: ats, boardSlug: `${ats}${i}`, discoveredVia: 'seed' as const }));
      repos.companies.upsertBoards(boards);
      boards.forEach((b, i) => bodies.set(`${ats}:${b.boardSlug}`, boardBody(ats, b.boardSlug, i)));
    }
    let requests = 0;
    const reply = (url: string, headers: Record<string, string> | undefined): HttpResponse<unknown> => {
      requests++;
      const m = /greenhouse\.io\/v1\/boards\/([^/]+)\/|lever\.co\/v0\/postings\/([^?]+)|job-board\/([^?]+)/.exec(url);
      const ats: BoardAtsType = url.includes('greenhouse') ? 'greenhouse' : url.includes('lever') ? 'lever' : 'ashby';
      const slug = decodeURIComponent(m?.[1] ?? m?.[2] ?? m?.[3] ?? '');
      const etag = `"${slug}-1"`;
      if (headers?.['if-none-match'] === etag) return { status: 304, headers: { etag }, body: null };
      const body = bodies.get(`${ats}:${slug}`);
      return body === undefined ? { status: 404, headers: {}, body: null } : { status: 200, headers: { etag }, body };
    };
    const http: HttpClient = {
      getJson: (url, o) => Promise.resolve(reply(url, o?.headers)),
      postJson: () => Promise.reject(new Error('no aggregators in this test')),
      getText: () => Promise.reject(new Error('no Job Bank in this test')),
      postForm: () => Promise.reject(new Error('no form posts in this test')),
    };
    const settings = discoverySettings({
      sources: { greenhouse: { enabled: true }, lever: { enabled: true }, ashby: { enabled: true }, adzuna: { enabled: false }, jooble: { enabled: false }, jobbank: { enabled: false }, smartrecruiters: { enabled: false }, workable: { enabled: false }, recruitee: { enabled: false }, workday: { enabled: false } },
    });
    const service = createDiscoveryService({
      repos,
      settings: { get: () => settings },
      secrets: { getForUse: () => Promise.resolve(null) },
      http,
      scoreJobs: (jobs: readonly JobRecord[]) => Promise.resolve(jobs.map((j) => ({ jobId: j.id, score: 50 + (j.id % 50), matchedSkills: [], missingSkills: [], model: 'stub' }))),
      seed: [],
      now: () => new Date('2026-11-12T15:00:00.000Z'),
    });

    const t1 = perfNow();
    const first = (await service.start('manual').done)!;
    const firstMs = perfNow() - t1;
    expect(first.state).toBe('succeeded');
    expect(requests).toBe(PER_ATS * 3);
    expect(first.jobsNew).toBeGreaterThan(PER_ATS * 3);
    expect(repos.jobs.count()).toBe(first.jobsNew);
    expectDurationWithin(firstMs, FIRST_RUN_BUDGET_MS, 'first discovery run, 3,000 boards');

    requests = 0;
    const t2 = perfNow();
    const second = (await service.start('schedule').done)!;
    const secondMs = perfNow() - t2;
    expect(second.state).toBe('succeeded');
    expect(requests).toBe(PER_ATS * 3);
    expect(second.jobsNew).toBe(0);
    expect(repos.jobs.count()).toBe(first.jobsNew);
    expectDurationWithin(secondMs, SECOND_RUN_BUDGET_MS, 'second discovery run, all 304');
    // Visible when run with --reporter=verbose; handy for re-tuning the budgets.
    console.info(`discovery perf: first ${firstMs.toFixed(0)} ms (${first.jobsNew} jobs), second ${secondMs.toFixed(0)} ms`);
  });
});
