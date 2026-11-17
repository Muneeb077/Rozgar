/**
 * M2-2 golden test: fixture pool (imported into the real encrypted DB) + fixture job → MockProvider
 * scoring and tailoring → grounding verifier → render + pdflatex + ATS. The PDF must pass every ATS
 * check and every bullet must be grounded in its cited pool item.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultProfile } from '../../../src/shared/contracts/application';
import { createContentRepo, importMasterTex, type ContentRepo } from '../../../src/main/content';
import { createResumeService, extractPdfText } from '../../../src/main/resume';
import { createScoringService, createSkillCacheRepo } from '../../../src/main/scoring';
import { checkRewrite, createTailoringService, sourceContext } from '../../../src/main/tailoring';
import { createDiscoveryRepos } from '../../../src/main/repos';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { COMPILE_TIMEOUT, readResumeFixture, texEngine } from '../../helpers/resume';
import { FIXTURE_SCORE, fixtureJob, mockGateway } from '../../helpers/tailoring';
import { GOOD_COVER_LETTER, GOOD_TAILOR, HOSTILE_TAILOR } from '../../helpers/tailoring-fixtures';

let t: TestDb;
let repo: ContentRepo;
let jobId: number;

beforeAll(async () => {
  t = await openTestDb('rozgar-golden-');
  repo = createContentRepo(t.db.orm);
  importMasterTex(repo, readResumeFixture('master.tex'), 'master.tex');
  const repos = createDiscoveryRepos(t.db.orm);
  const companyId = repos.companies.upsertEmployer({ name: 'Northwind Robotics', discoveredVia: 'seed' })!.id;
  const j = fixtureJob();
  const { inserted } = repos.jobs.upsertMany([{ job: { ...j, externalId: 'nw-1' }, companyId }], new Date().toISOString());
  jobId = inserted[0]!.id;
});
afterAll(() => t.cleanup());

function setup(tailor: unknown) {
  const g = mockGateway({ score: FIXTURE_SCORE, tailor, cover_letter: GOOD_COVER_LETTER, answer: { answers: [] } });
  const scoring = createScoringService({ gateway: g.gateway, content: repo, cache: createSkillCacheRepo(t.db.orm) });
  const svc = createTailoringService({ gateway: g.gateway, content: repo, resume: createResumeService(), scoring, getProfile: () => defaultProfile() });
  return { svc, ...g };
}

describe.skipIf(!texEngine)('golden: fixture pool + fixture job → ATS-passing, grounded PDF', () => {
  for (const [name, reply] of [
    ['grounded reply', GOOD_TAILOR],
    ['hostile reply', HOSTILE_TAILOR],
  ] as const) {
    it(
      name,
      async () => {
        const { svc } = setup(reply);
        const job = fixtureJob({ id: jobId });
        const r = await svc.prepare(job);
        expect(r.build.result.ok).toBe(true);
        if (!r.build.result.ok) return;
        expect(r.build.result.report.passed).toBe(true);
        expect(r.build.result.report.pageCount).toBe(1);

        const pool = repo.list();
        const byId = new Map(pool.map((i) => [i.id, i]));
        for (const sec of r.resume.sections) {
          for (const item of sec.items) {
            const top = byId.get(item.itemId)!;
            expect(top.parentId).toBeNull();
            for (const b of item.bullets) {
              const src = byId.get(b.sourceItemId)!;
              expect(src.parentId === top.id || src.id === top.id).toBe(true);
              const parent = src.parentId ? byId.get(src.parentId)! : null;
              expect(checkRewrite(b.text, src.text, sourceContext(src, parent))).toBeNull();
            }
          }
        }
        const text = (await extractPdfText(r.build.result.pdf)).pages.flatMap((p) => p.visualLines.map((l) => l.text)).join('\n');
        for (const s of r.resume.skills) expect(text).toContain(s);
        for (const bad of ['PhD', 'MIT', '99%', 'Kubernetes', 'Principal']) expect(text).not.toContain(bad);
        if (name === 'hostile reply') expect(r.groundingIssues.length).toBeGreaterThanOrEqual(6);
        else expect(r.groundingIssues).toEqual([]);
        expect(r.missingSkills).toEqual(['Kubernetes', 'Go']);
      },
      COMPILE_TIMEOUT * 4,
    );
  }
});
