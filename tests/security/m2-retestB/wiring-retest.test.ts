/**
 * M2 retest, Tester B: round-1 fixes in reauth (B2-B06 + Notes), Gmail (B2-B07/B08) and discovery
 * (B2-B11) with fresh variants, plus the M2-5 wiring surface: soft cap / cooldown under concurrency
 * and the email channel, Tracker.xlsx cell values, the wipe's revoke result. Open findings are
 * `it.fails` with their id. Synthetic data only; no network (fakes everywhere).
 */
import ExcelJS from 'exceljs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { channels } from '../../../src/shared/contracts/ipc';
import { createWipeGate, gateHandlers } from '../../../src/main/db/wipe';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createReauthGate, REAUTH_REASONS } from '../../../src/main/reauth/gate';
import { reauthHandlers } from '../../../src/main/reauth/handlers';
import { createOsReauthPrompter } from '../../../src/main/reauth/prompts';
import { patchEnablesCloudAi } from '../../../src/main/settings/sensitive';
import { defaultSettings, type SecretName } from '../../../src/shared/contracts/settings';
import { startLoopbackReceiver } from '../../../src/main/gmail/loopback-server';
import { addBoardsWithinBudget, createGrowthBudget, MAX_NEW_BOARDS_PER_RUN, probeJobBankEmployers } from '../../../src/main/discovery';
import { createDiscoveryRepos } from '../../../src/main/repos';
import { registerApplicationHandlers } from '../../../src/main/applications';
import { createApplyService } from '../../../src/main/apply';
import { addTrackerSheet, buildTrackerCells, newWorkbook, writeRow } from '../../../src/main/tracker/workbook';
import { openTestDb } from '../../helpers/discovery-db';
import { hitLoopback } from '../../helpers/fake-google';
import { FakeHttpClient, makeCtx, respond } from '../../unit/sources/helpers';
import { setup as appSetup, type Ctx } from '../../integration/m2/helpers';

const ev = (id: number) => ({ senderFrame: { url: 'app://rozgar/index.html' }, sender: { id } }) as unknown as IpcSenderEvent;
const tick = () => new Promise((r) => setTimeout(r, 5));

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

describe('B2-B06 retest: re-auth across action kinds and closed windows (holds)', () => {
  function rig() {
    const stored = new Set<SecretName>(['anthropic_api_key', 'github_token']);
    const calls: string[] = [];
    const reasons: string[] = [];
    const alive = new Map<number, boolean>();
    let pending = deferred<void>();
    const handlers: IpcHandlers = {
      'secrets.set': ({ name }) => (calls.push(`set:${name}`), { name, configured: true }),
      'secrets.clear': ({ name }) => (calls.push(`clear:${name}`), stored.delete(name), { name, configured: false }),
      'gmail.disconnect': () => (calls.push('disconnect'), { connected: false as const, revoked: true }),
      'data.wipe': () => (calls.push('wipe'), { ok: true as const, gmailRevoked: true }),
      'settings.set': () => (calls.push('settings.set'), undefined as never),
    };
    let settings = defaultSettings();
    const prompter = createOsReauthPrompter<{ id: number }>({
      platform: 'darwin',
      hasWindow: (s) => alive.get(s.id) !== false,
      touchId: {
        canPrompt: () => true,
        prompt: (reason: string) => {
          reasons.push(reason);
          return pending.promise;
        },
      },
      confirm: () => Promise.resolve(false),
    });
    const gate = createReauthGate({ prompt: prompter, senderAlive: (s: { id: number }) => alive.get(s.id) !== false });
    const router = createIpcRouter({
      isTrustedSender: () => true,
      handlers: gateHandlers(reauthHandlers(handlers, gate, { secretConfigured: (n) => stored.has(n), currentSettings: () => settings }), createWipeGate()),
    });
    return {
      router,
      calls,
      reasons,
      alive,
      setSettings: (s: typeof settings) => (settings = s),
      approve() {
        pending.resolve();
        pending = deferred<void>();
      },
      deny() {
        pending.reject(new Error('cancel'));
        pending = deferred<void>();
      },
    };
  }

  it('a queued request whose window closes before its turn never shows its prompt and never runs', async () => {
    const r = rig();
    const clear = r.router.dispatch('secrets.clear', ev(1), { name: 'anthropic_api_key' });
    await tick();
    const wipe = r.router.dispatch('data.wipe', ev(2), { confirm: 'WIPE' });
    await tick();
    r.alive.set(2, false);
    r.approve();
    expect((await clear).ok).toBe(true);
    expect((await wipe).ok).toBe(false);
    expect(r.reasons).toEqual([REAUTH_REASONS['secrets.clear']]);
    expect(r.calls).toEqual(['clear:anthropic_api_key']);
  });

  it('three different kinds asked at once get three prompts, one per kind, each with its own reason', async () => {
    const r = rig();
    r.setSettings({ ...defaultSettings(), ai: { ...defaultSettings().ai, localOnly: true, providerByTask: { score: 'ollama', tailor: 'ollama', cover_letter: 'ollama', answer: 'ollama' } as never } });
    const a = r.router.dispatch('gmail.disconnect', ev(1), undefined);
    const b = r.router.dispatch('secrets.set', ev(1), { name: 'github_token', value: 'x' });
    const c = r.router.dispatch('settings.set', ev(1), { ai: { ...defaultSettings().ai, localOnly: false } });
    for (let i = 0; i < 3; i++) {
      await tick();
      r.approve();
    }
    await Promise.all([a, b, c]);
    expect([...r.reasons].sort()).toEqual([REAUTH_REASONS['gmail.disconnect'], REAUTH_REASONS['secrets.replace'], REAUTH_REASONS['settings.cloudAi']].sort());
  });

  it('a denied cloud-AI prompt does not open grace for it, and other kinds still prompt after an approval', async () => {
    const r = rig();
    r.setSettings({ ...defaultSettings(), ai: { ...defaultSettings().ai, localOnly: true, providerByTask: { score: 'ollama', tailor: 'ollama', cover_letter: 'ollama', answer: 'ollama' } as never } });
    const p = r.router.dispatch('settings.set', ev(1), { ai: { ...defaultSettings().ai, localOnly: false } });
    await tick();
    r.deny();
    expect((await p).ok).toBe(false);
    const q = r.router.dispatch('settings.set', ev(1), { ai: { ...defaultSettings().ai, localOnly: false } });
    await tick();
    expect(r.reasons).toHaveLength(2);
    r.approve();
    await q;
    expect(r.calls).toEqual(['settings.set']);
    const w = await Promise.race([r.router.dispatch('data.wipe', ev(1), { confirm: 'WIPE' }), tick().then(() => 'prompted' as const)]);
    expect(w).toBe('prompted');
  });

  it('cloud-AI detection: every way of letting text leave asks; going more private never does', () => {
    const local = { ...defaultSettings().ai, localOnly: true, providerByTask: { score: 'ollama', tailor: 'ollama', cover_letter: 'ollama', answer: 'ollama' } } as never;
    const offButLocal = { ...defaultSettings().ai, localOnly: false, providerByTask: { score: 'ollama', tailor: 'ollama', cover_letter: 'ollama', answer: 'ollama' } } as never;
    expect(patchEnablesCloudAi(local, { ai: { ...defaultSettings().ai, localOnly: false } })).toBe(true);
    expect(patchEnablesCloudAi(offButLocal, { ai: { ...(offButLocal as object), providerByTask: { score: 'claude', tailor: 'ollama', cover_letter: 'ollama', answer: 'ollama' } } } as never)).toBe(true);
    expect(patchEnablesCloudAi(null, { ai: offButLocal })).toBe(true);
    expect(patchEnablesCloudAi(offButLocal, { ai: local })).toBe(false);
    expect(patchEnablesCloudAi(local, { discovery: defaultSettings().discovery })).toBe(false);
  });
});

describe('B2-B08 retest: loopback flood variants (holds)', () => {
  it('200 concurrent junk requests (no state, wrong state, bad paths, bad Host) do not end the sign-in', async () => {
    const state = 'q'.repeat(43);
    const r = await startLoopbackReceiver({ state, timeoutMs: 15_000 });
    try {
      const junk = Array.from({ length: 200 }, (_, i) => {
        const v = [`?i=${i}`, `?state=${'q'.repeat(42)}x&code=c`, `?state=${state}&state=${state}&code=c`, `p${i}?state=${state}&code=c`][i % 4];
        return hitLoopback(`${r.redirectUri}${v}`, i % 7 === 0 ? { host: `127.0.0.1:${r.port + 1}` } : {}).then((h) => h.status, () => -1);
      });
      const statuses = await Promise.all(junk);
      // Each junk request is refused (4xx) or its connection reset by the OS under the burst; none succeeds.
      expect(statuses.every((s) => s >= 400 || s === -1)).toBe(true);
      expect(statuses.filter((s) => s >= 400).length).toBeGreaterThan(100);
      expect((await hitLoopback(`${r.redirectUri}?state=${state}&code=real`)).status).toBe(200);
      await expect(r.result).resolves.toEqual({ code: 'real' });
    } finally {
      r.close();
    }
  });
});

describe('B2-B11 retest: registry growth via every path', () => {
  // B2-R07 (fixed): Job Bank probe finds went straight to `upsertBoards`, outside the run's growth
  // budget, so a run added up to MAX_NEW_BOARDS_PER_RUN + maxProbesPerRun (100 + 25) boards. The probe
  // now takes the run's budget (as the service passes it).
  it('B2-R07: a run that used its growth budget adds no more boards through Job Bank probes', async () => {
    const t = await openTestDb('rozgar-rb-probe-');
    try {
      const repos = createDiscoveryRepos(t.db.orm);
      const budget = createGrowthBudget();
      const r = addBoardsWithinBudget(
        repos.companies,
        Array.from({ length: MAX_NEW_BOARDS_PER_RUN }, (_, i) => ({ name: `Agg ${i}`, atsType: 'greenhouse' as const, boardSlug: `agg-${i}`, discoveredVia: 'adzuna' as const })),
        { budget, backlog: repos.backlog },
      );
      expect(r.created).toBe(MAX_NEW_BOARDS_PER_RUN);
      repos.companies.upsertEmployers(Array.from({ length: 25 }, (_, i) => ({ name: `Probe Employer ${String.fromCharCode(97 + i)}x`, discoveredVia: 'jobbank' as const })));
      const http = new FakeHttpClient((req) =>
        req.url.includes('boards-api.greenhouse.io')
          ? respond({ jobs: [{ id: 1, title: 'Engineer', absolute_url: 'https://job-boards.greenhouse.io/x/jobs/1', location: { name: 'Toronto, ON' }, updated_at: '2026-11-01T00:00:00Z' }], meta: { total: 1 } })
          : respond({}, 404),
      );
      const before = repos.companies.count().boards;
      await probeJobBankEmployers(repos, makeCtx(http), { maxProbesPerRun: 25, probeTtlDays: 90, budget, backlog: repos.backlog });
      const added = repos.companies.count().boards - before;
      expect(budget.remaining).toBe(0);
      expect(added).toBe(0);
    } finally {
      t.cleanup();
    }
  });
});

describe('SECURITY §4.6 limits in the wired handlers (M2-5)', () => {
  let c: Ctx | null = null;
  afterEach(() => {
    c?.cleanup();
    c = null;
  });

  async function emailRig(companies: string[], cap: number) {
    const ctx = await appSetup();
    c = ctx;
    ctx.settings.discovery.dailySoftCap = cap;
    const release = deferred<void>();
    const drafts: string[] = [];
    // Gmail answers only when released, as a slow network would.
    const gmail = { createDraft: async (i: { to: string }) => (await release.promise, drafts.push(i.to), { id: `d${drafts.length}` }) };
    const { createApplicationService } = await import('../../../src/main/applications');
    const applications = createApplicationService({
      repo: ctx.appRepo,
      jobs: ctx.repos.jobs,
      tailoring: ctx.tailoring,
      getProfile: () => ({ contact: { firstName: 'Jordan', lastName: 'Testperson' } }) as never,
      tracker: ctx.tracker,
      settings: { get: () => ctx.settings },
      artifactsDir: ctx.artifactsDir,
      gmail: gmail as never,
      now: () => ctx.clock.now,
    });
    const jobIds = companies.map((name, i) =>
      ctx.addJob({ companyName: name, boardSlug: `email-co-${i}`, url: `https://www.adzuna.ca/details/90${i}`, applyUrl: `https://www.adzuna.ca/land/90${i}`, applyEmail: `jobs${i}@example.com` }),
    );
    for (const id of jobIds) {
      const p = await applications.prepare(id);
      expect(p.application.channel).toBe('email');
      // The user approves the draft (M3-0b gate; this test predates it).
      applications.approve(p.application.id, p.application.revision);
    }
    const apply = createApplyService({
      loadForFill: (id) => applications.loadForFill(id),
      markFilled: (id) => applications.markFilled(id),
      markApplied: (id) => applications.markApplied(id),
      onUnconfirmed: () => undefined,
      openExternal: () => Promise.resolve({ opened: false }),
      createEmailDraft: (fc) => applications.createEmailDraft(fc),
      browser: { openPage: () => Promise.reject(new Error('no browser')), close: () => Promise.resolve(), channel: () => null },
      artifactsDir: ctx.artifactsDir,
    });
    const handlers: IpcHandlers = {};
    registerApplicationHandlers(handlers, { applications, apply });
    const fill = handlers['applications.fill'] as (i: { jobId: number }, x: unknown) => Promise<unknown>;
    return { jobIds, fill, release, drafts };
  }

  it('holds: sequential email fills stop at the daily cap', async () => {
    const r = await emailRig(['Alpha Co', 'Beta Co', 'Gamma Co'], 2);
    r.release.resolve();
    const out = [];
    for (const id of r.jobIds) out.push(await r.fill({ jobId: id }, {}).then(() => 'ok', (e: Error) => e.message));
    expect(out.slice(0, 2)).toEqual(['ok', 'ok']);
    expect(out[2]).toMatch(/limit/);
    expect(r.drafts).toHaveLength(2);
  });

  // B2-A03 (fixed by Fixer M2-D: atomic slot reservation + serialized email fills; cooldown variant added here). Before: the email channel returned before the apply service's lock, and the limits
  // are checked before the draft exists, so concurrent `applications.fill` calls all pass the check.
  it('B2-A03: concurrent email fills cannot exceed the daily soft cap', async () => {
    const r = await emailRig(['A1 Co', 'A2 Co', 'A3 Co', 'A4 Co', 'A5 Co'], 2);
    const all = r.jobIds.map((id) => r.fill({ jobId: id }, {}).then(() => 'ok', (e: Error) => e.message));
    await tick();
    r.release.resolve();
    await Promise.all(all);
    expect(r.drafts.length).toBeLessThanOrEqual(2);
  });

  it('B2-A03: concurrent email fills cannot break the company cooldown', async () => {
    const r = await emailRig(['Northwind Traders', 'Northwind Traders'], 20);
    const all = r.jobIds.map((id) => r.fill({ jobId: id }, {}).then(() => 'ok', (e: Error) => e.message));
    await tick();
    r.release.resolve();
    await Promise.all(all);
    expect(r.drafts).toHaveLength(1);
  });
});

describe('Tracker.xlsx: values Rozgar writes never become formulas (holds)', () => {
  it('hostile company/title/description/link values are stored as plain text, defused', async () => {
    const wb = newWorkbook(new Date('2026-11-16T12:00:00Z'));
    const ts = addTrackerSheet(wb, 'Applications');
    const hostile = ['=HYPERLINK("https://evil.example","x")', '+1+cmd|\' /C calc\'!A0', '-2+3', '@SUM(A1:A2)', '\t=1+1', '\r=1+1', '  =1+1', '\u00a0=1+1'];
    hostile.forEach((h, i) => {
      const { cells } = buildTrackerCells(
        { rozgarId: `RZ-${i + 1}`, appliedAt: '2026-11-16T12:00:00Z', company: h, position: h, jobLink: `javascript:${h}`, jobDescription: h },
        'Applied',
      );
      writeRow(ts, cells);
    });
    const buf = await wb.xlsx.writeBuffer();
    const back = new ExcelJS.Workbook();
    await back.xlsx.load(buf);
    const sheet = back.worksheets.find((s) => s.name === ts.sheet.name)!;
    sheet.eachRow((row) =>
      row.eachCell((cell) => {
        expect(cell.type).not.toBe(ExcelJS.ValueType.Formula);
        const v = cell.value;
        if (typeof v === 'string') expect(v.replace(/^[ \u00a0]+/, '')).not.toMatch(/^[=+\-@\t\r]/);
        if (v && typeof v === 'object' && 'hyperlink' in v) expect(String(v.hyperlink)).toMatch(/^https:/);
      }),
    );
  });
});

describe('wipe (M2-5)', () => {
  // B2-R08 (fixed): `data.wipe` returned `{ ok: true }` and main discarded `gmail.wipe()`'s `revoked`,
  // so a wipe while Google is unreachable silently forgot a live token.
  it('B2-R08: the data.wipe result can tell the user that Google did not revoke the Gmail token', () => {
    const out = channels['data.wipe'].output.safeParse({ ok: true, gmailRevoked: false });
    expect(out.success && 'gmailRevoked' in (out.data as object)).toBe(true);
    // The flag is required: a result without it is not a valid wipe result.
    expect(channels['data.wipe'].output.safeParse({ ok: true }).success).toBe(false);
  });
});

void vi;
