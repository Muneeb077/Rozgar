/** Shared setup for M2-2 tests: the real LLM gateway over a scripted `MockProvider`, and a fixture job. */
import type { ContentItem } from '../../src/shared/contracts/content';
import type { JobRecord } from '../../src/shared/contracts/job';
import type { LlmTask } from '../../src/shared/contracts/llm';
import { defaultSettings } from '../../src/shared/contracts/settings';
import { createLlmGateway, type LlmGateway, type LlmUsageRecord } from '../../src/main/llm/gateway';
import { MockProvider, type MockResponder } from '../../src/main/llm/mock';
import type { RedactionRules } from '../../src/main/llm/redact';
import { importTex } from '../../src/main/resume';
import { readResumeFixture } from './resume';

export interface MockGateway {
  gateway: LlmGateway;
  mock: MockProvider;
  usage: LlmUsageRecord[];
}

/** Every task on the mock provider; `provider: 'claude'` routes through redaction too (with the mock as Claude). */
export function mockGateway(respond: MockResponder | Partial<Record<LlmTask, unknown>>, opts: { redaction?: RedactionRules; remote?: boolean } = {}): MockGateway {
  const mock = new MockProvider(respond, { model: 'mock-model' });
  const usage: LlmUsageRecord[] = [];
  const provider = opts.remote ? 'claude' : 'mock';
  const base = defaultSettings().ai;
  const gateway = createLlmGateway({
    getAiSettings: () => ({ ...base, localOnly: false, providerByTask: { score: provider, tailor: provider, cover_letter: provider, answer: provider } }),
    getSecretForUse: () => Promise.resolve(null),
    getRedactionRules: () => opts.redaction ?? {},
    recordUsage: (r) => void usage.push(r),
    providers: opts.remote ? { claude: mock } : { mock },
  });
  return { gateway, mock, usage };
}

export const fixturePool = (): ContentItem[] => importTex(readResumeFixture('master.tex'), { sourceName: 'master.tex' }).items;
export const fixtureImport = () => importTex(readResumeFixture('master.tex'), { sourceName: 'master.tex' });

export const FIXTURE_JOB_DESCRIPTION = `<h2>About the role</h2>
<p>Northwind Robotics is hiring a Software Developer in Toronto to build our fleet dashboard.</p>
<h3>Requirements</h3>
<ul><li>3+ years with TypeScript and React</li><li>Node.js and PostgreSQL</li><li>CI/CD with GitLab CI or GitHub Actions</li><li>Automated testing (Playwright or Jest)</li></ul>
<h3>Nice to have</h3>
<ul><li>Kubernetes</li><li>Redis</li><li>Go</li></ul>`;

export function fixtureJob(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    id: 7,
    companyId: 1,
    source: 'greenhouse',
    externalId: 'nw-1',
    url: 'https://boards.greenhouse.io/northwind/jobs/1',
    applyUrl: 'https://boards.greenhouse.io/northwind/jobs/1',
    applyEmail: null,
    atsType: 'greenhouse',
    companyName: 'Northwind Robotics',
    boardSlug: 'northwind',
    title: 'Software Developer',
    location: 'Toronto, ON',
    city: 'Toronto',
    province: 'ON',
    remote: 'hybrid',
    level: 'mid',
    roleFamily: 'tech',
    lang: 'en',
    description: FIXTURE_JOB_DESCRIPTION,
    postedAt: null,
    dedupeHash: 'h',
    reviewState: 'queued',
    discoveredAt: '2026-11-10T12:00:00.000Z',
    ...overrides,
  };
}

export const FIXTURE_SCORE = {
  requiredSkills: ['TypeScript', 'React', 'Node.js', 'PostgreSQL', 'CI/CD', 'GitLab CI', 'Playwright'],
  niceToHaveSkills: ['Kubernetes', 'Redis', 'Go'],
};
