/**
 * Tester A (M3 round 1) seams: the M3-5 seams (fixture job boards, question API, fake Google, local
 * mock ATS) with a scripted AI that can be slowed down from the spec (`globalThis.__aiDelayMs`, to
 * watch prepare progress and cancel it) and, when `globalThis.__aiPerJob` is set, extracts different
 * skills for sales/admin postings than for developer postings (B3-02 triage: real scoring then gives
 * different scores). Nothing here can reach the internet (see `tests/integration/m3-5/seams.ts`).
 */
import type { E2eSeams } from '../../../src/main/applications/e2e-seams';
import { MockProvider } from '../../../src/main/llm/mock';
import { GOOD_COVER_LETTER, GOOD_TAILOR } from '../../helpers/tailoring-fixtures';
import { createSeams as createM35Seams } from '../m3-5/seams';

const DEV_SKILLS = { requiredSkills: ['TypeScript', 'React', 'Node.js', 'PostgreSQL', 'CI/CD', 'GitLab CI', 'Playwright'], niceToHaveSkills: ['Kubernetes', 'Redis', 'Go'] };
const SUPPORT_SKILLS = { requiredSkills: ['ServiceNow', 'Active Directory', 'Windows Server', 'ITIL'], niceToHaveSkills: ['Intune', 'Jamf'] };
/** Tech-only build: the non-developer posting in the fixtures is an IT support role. */
const NON_DEV = /IT Support Analyst/i;

export function createSeams(): E2eSeams {
  const base = createM35Seams();
  const g = globalThis as Record<string, unknown>;
  g['__aiDelayMs'] = 0;
  g['__aiPerJob'] = false;
  const mock = new MockProvider(
    async (call) => {
      const delay = Number(g['__aiDelayMs'] ?? 0);
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      switch (call.req.task) {
        case 'score':
          return g['__aiPerJob'] === true && NON_DEV.test(call.user) ? SUPPORT_SKILLS : DEV_SKILLS;
        case 'tailor':
          return GOOD_TAILOR;
        case 'cover_letter':
          return GOOD_COVER_LETTER;
        default:
          return { answers: [] };
      }
    },
    { model: 'mock-e2e' },
  );
  return {
    ...base,
    llmProviders: { mock },
    ready(services) {
      base.ready?.(services);
      (g['__flow'] as Record<string, unknown>)['mock'] = mock;
    },
  };
}
