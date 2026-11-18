/**
 * M4 Tester A: artifact retention (M4-1 §1) and B3-09 through the real services on a real temp
 * profile (encrypted DB, real application service, real artifacts on disk). AI and LaTeX are faked
 * (tests/integration/m2/helpers.ts); no network.
 *
 * - A sweep driven by the real `application` table: protected statuses, `openArtifact`'s
 *   "removed after N days" message, and the fill gate after removal.
 * - B3-09: a resume that failed the ATS check opens for viewing; upload / fill stay refused.
 * - B4-A01 (open): approving a draft is not a "change" for retention, so an old draft that the user
 *   approves today loses its PDFs at the next sweep.
 */
import { existsSync, readdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApplicationRepo, createApplicationService, type ApplicationService } from '../../../src/main/applications';
import { resolveUploadArtifact, UploadRefusedError } from '../../../src/main/apply/artifacts';
import { initCore, type Core } from '../../../src/main/db/bootstrap';
import { application as applicationTable } from '../../../src/main/db/schema';
import { createDiscoveryRepos } from '../../../src/main/repos';
import { DAY_MS, sweepArtifacts } from '../../../src/main/retention';
import { makeJob } from '../../helpers/discovery-db';
import { fakeKeyWrapper, MIGRATIONS_FOLDER, tempDir } from '../../helpers/security-core';
import { fakeTailoring, type FakeTailoring } from '../m2/helpers';

const PROFILE = {
  contact: { firstName: 'Avery', lastName: 'Sample', email: 'avery.sample@example.com', phone: null, city: 'Toronto', province: 'ON' },
};

interface Env {
  cleanup(): void;
  core: Core;
  artifactsDir: string;
  service: ApplicationService;
  tailoring: FakeTailoring;
  opened: string[];
  jobIds: number[];
}

let env: Env;

async function setup(): Promise<Env> {
  const tmp = tempDir('rozgar-m4-testerA-retention-');
  const userData = join(tmp.dir, 'userData');
  const core = await initCore({ userData, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER, version: '0.0.0-m4-testerA' });
  const repos = createDiscoveryRepos(core.db.orm);
  const artifactsDir = join(userData, 'artifacts');
  const tailoring = fakeTailoring();
  const opened: string[] = [];
  const service = createApplicationService({
    repo: createApplicationRepo(core.db.orm, core.fieldCipher),
    jobs: repos.jobs,
    tailoring,
    getProfile: () => Promise.resolve(PROFILE as never),
    settings: core.settings,
    artifactsDir,
    openPath: (p: string) => {
      opened.push(p);
      return Promise.resolve('');
    },
    log: core.log.child('applications'),
  } as never);
  const { id: companyId } = repos.companies.upsertBoard({ name: 'Northwind', atsType: 'greenhouse', boardSlug: 'northwind', discoveredVia: 'seed' });
  const jobs = [1, 2, 3].map((n) => ({
    job: { ...makeJob({ externalId: `tA-${n}`, companyName: 'Northwind', boardSlug: 'northwind', title: `Developer ${n}` }), url: `https://boards.greenhouse.io/northwind/jobs/${n}`, applyUrl: `https://boards.greenhouse.io/northwind/jobs/${n}` },
    companyId,
  }));
  const jobIds = repos.jobs.upsertMany(jobs, new Date().toISOString()).inserted.map((r) => r.id);
  return {
    cleanup: () => {
      try {
        core.close();
      } catch {
        // closed
      }
      tmp.cleanup();
    },
    core,
    artifactsDir,
    service,
    tailoring,
    opened,
    jobIds,
  };
}

/** Ages every file of an application (mtime) and, optionally, its DB `updated_at`. */
function age(applicationId: number, days: number, row = true): void {
  const t = new Date(Date.now() - days * DAY_MS);
  const dir = join(env.artifactsDir, String(applicationId));
  for (const rev of readdirSync(dir)) for (const f of readdirSync(join(dir, rev))) utimesSync(join(dir, rev, f), t, t);
  if (row) env.core.db.orm.update(applicationTable).set({ updatedAt: t.toISOString() }).where(eq(applicationTable.id, applicationId)).run();
}

function sweep(retentionDays = 90) {
  return sweepArtifacts({
    artifactsDir: env.artifactsDir,
    retentionDays,
    now: new Date(),
    lookup: (id) => env.core.db.orm.select({ status: applicationTable.status, updatedAt: applicationTable.updatedAt }).from(applicationTable).where(eq(applicationTable.id, id)).get() ?? null,
  });
}

const filesOf = (applicationId: number) => {
  const dir = join(env.artifactsDir, String(applicationId));
  return existsSync(dir) ? readdirSync(dir).flatMap((rev) => readdirSync(join(dir, rev))) : [];
};

beforeEach(async () => {
  env = await setup();
});
afterEach(() => env.cleanup());

describe('retention against the real application table', () => {
  it('a submitted (Applied) application older than the limit loses its files but keeps its row; openArtifact names the limit', async () => {
    // Prepared 91 days ago (the revision folder name carries the time it was written).
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 91 * DAY_MS });
    const p = await env.service.prepare(env.jobIds[0]!).finally(() => vi.useRealTimers());
    const id = p.application.id;
    env.service.approve(id, p.application.revision);
    env.service.markFilled(id);
    await env.service.markApplied(id).catch(() => undefined);
    expect(filesOf(id).length).toBeGreaterThan(0);
    age(id, 91);
    const r = sweep();
    expect(r.removed).toBeGreaterThan(0);
    expect(filesOf(id)).toEqual([]);
    expect(env.service.get(id).application.status).toBe('Applied');
    await expect(env.service.openArtifact(id, 'resume_pdf')).rejects.toThrow(/removed after 90 days/);
    expect(env.opened).toEqual([]);
  });

  it('a prepared application changed within the limit keeps every file, however old the files are', async () => {
    const p = await env.service.prepare(env.jobIds[0]!);
    const id = p.application.id;
    age(id, 400, false);
    expect(sweep().removed).toBe(0);
    expect(filesOf(id).length).toBeGreaterThan(0);
    await env.service.openArtifact(id, 'resume_pdf');
    expect(env.opened).toHaveLength(1);
  });

  it('a 7-day limit set in Settings is what the sweep and the message use', async () => {
    const p = await env.service.prepare(env.jobIds[0]!);
    const id = p.application.id;
    env.core.settings.set({ data: { artifactRetentionDays: 7 } });
    age(id, 8);
    expect(sweep(env.core.settings.get().data.artifactRetentionDays).removed).toBeGreaterThan(0);
    // After removal fill is refused (missing), never handed a stale path.
    const d = env.service.get(id);
    expect(() => resolveUploadArtifact(d.artifacts, id, 'resume_pdf', env.artifactsDir)).toThrow(UploadRefusedError);
  });

  it('settings: retention outside 7..3650 is refused and the stored value is kept', () => {
    env.core.settings.set({ data: { artifactRetentionDays: 30 } });
    for (const bad of [6, 3651, 0, -1, 7.5, Number.NaN]) {
      expect(() => env.core.settings.set({ data: { artifactRetentionDays: bad } })).toThrow();
    }
    expect(env.core.settings.get().data.artifactRetentionDays).toBe(30);
    env.core.settings.set({ data: { artifactRetentionDays: 7 } });
    env.core.settings.set({ data: { artifactRetentionDays: 3650 } });
    expect(env.core.settings.get().data.artifactRetentionDays).toBe(3650);
  });

  // B4-A01: approving is not counted as a change (`repo.approve` leaves `updated_at` alone), so an
  // approved draft prepared more than the limit ago loses its PDFs at the next sweep, and Fill then
  // refuses ("missing"). The card protects prepared/approved/filled "not yet older than the limit
  // since its *last* change"; the approval the user just gave is that last change.
  it('B4-A01: an old draft the user approved today keeps its files', async () => {
    const p = await env.service.prepare(env.jobIds[0]!);
    const id = p.application.id;
    age(id, 120);
    env.service.approve(id, p.application.revision);
    sweep();
    expect(filesOf(id).length).toBeGreaterThan(0);
  });
});

describe('B3-09: a resume that failed the ATS check', () => {
  it('opens for viewing, is labelled failed in the data, and upload / fill stay refused', async () => {
    env.tailoring.atsFails = true;
    const p = await env.service.prepare(env.jobIds[1]!);
    const id = p.application.id;
    const resume = p.artifacts.find((a) => a.kind === 'resume_pdf');
    expect(resume?.atsReport?.passed).toBe(false);
    await env.service.openArtifact(id, 'resume_pdf');
    expect(env.opened).toHaveLength(1);
    expect(env.opened[0]).toMatch(/\.pdf$/);
    expect(() => resolveUploadArtifact(p.artifacts, id, 'resume_pdf', env.artifactsDir)).toThrow(/ATS check/);
  });

  it('opening never widens to another application’s files', async () => {
    env.tailoring.atsFails = true;
    const a = await env.service.prepare(env.jobIds[1]!);
    const b = await env.service.prepare(env.jobIds[2]!);
    await env.service.openArtifact(b.application.id, 'resume_pdf');
    await env.service.openArtifact(a.application.id, 'resume_pdf');
    expect(env.opened[0]).toContain(join('artifacts', String(b.application.id)));
    expect(env.opened[1]).toContain(join('artifacts', String(a.application.id)));
  });
});
