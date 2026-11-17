/**
 * B2-05 (M2 Tester B): the one-off failure in the combined tailoring run.
 *
 * Cause: tests/security/tailoring/tailoring-hostile.test.ts "structured answers and Profile values
 * never appear in any AI request" asserts `sent` does not contain '104' (from the salary 104000).
 * `sent` includes `c.user`, which carries the request's random 128-bit boundary token as 32 hex
 * characters. A random hex string contains "104" with probability ~0.73 % per request; the test
 * makes two requests (answers + cover letter), so it fails in ~1.5 % of runs with no code change.
 * The fix belongs in that test (strip the boundary, or use a value that cannot be hex, e.g. "104,000"
 * / "$104"), not in src/.
 */
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { defaultProfile } from '../../../src/shared/contracts/application';
import { defaultSettings } from '../../../src/shared/contracts/settings';
import { createLlmGateway } from '../../../src/main/llm/gateway';
import { MockProvider } from '../../../src/main/llm/mock';
import { buildPrompt, newBoundary, userMessage } from '../../../src/main/llm/prompt';
import { createTailoringService } from '../../../src/main/tailoring';
import { fixtureImport, fixtureJob } from '../../helpers/tailoring';

describe('B2-05 root cause', () => {
  it('a boundary drawn from the RNG can contain "104", so the user message does', () => {
    const forced = (n: number) => Buffer.concat([Buffer.from([0x10, 0x4a]), Buffer.alloc(n - 2, 0xee)]);
    const prompt = buildPrompt({ system: 's', trusted: 'pool text', untrusted: ['job text'] }, {}, forced);
    expect(prompt.boundary.startsWith('104a')).toBe(true);
    expect(userMessage(prompt)).toContain('104');
  });

  it('the chance per request is about 0.7 % (so ~1.5 % per run of the two-request test)', () => {
    let hits = 0;
    const n = 40_000;
    for (let i = 0; i < n; i++) if (newBoundary(randomBytes).includes('104')) hits++;
    const p = hits / n;
    expect(p).toBeGreaterThan(0.004);
    expect(p).toBeLessThan(0.011);
  });

  it('replaying the original assertion with a boundary that happens to start with 104 fails it, with no Profile value sent', async () => {
    const imp = fixtureImport();
    const forced = (n: number) => Buffer.concat([Buffer.from([0x10, 0x4a]), randomBytes(n - 2)]);
    const mock = new MockProvider({ answer: { answers: [] }, cover_letter: { paragraphs: [{ sentences: [{ cites: 'proj-chess-arena', text: 'I built Chess Arena with React.' }] }] } }, { random: forced });
    const gateway = createLlmGateway({
      getAiSettings: () => ({ ...defaultSettings().ai, providerByTask: { score: 'mock', tailor: 'mock', cover_letter: 'mock', answer: 'mock' } }),
      getSecretForUse: () => Promise.resolve(null),
      getRedactionRules: () => ({}),
      recordUsage: () => undefined,
      providers: { mock },
    });
    const svc = createTailoringService({
      gateway,
      content: { list: () => imp.items, getTemplate: () => ({ template: imp.template, sourceName: 'm', importedAt: '' }) },
      resume: { build: () => Promise.reject(new Error('unused')) },
      getProfile: () => defaultProfile(),
    });
    await svc.coverLetter(fixtureJob());
    const sent = mock.calls.map((c) => JSON.stringify(c.req.untrusted) + c.req.trusted + c.user).join('\n');
    const withoutBoundary = mock.calls.map((c) => JSON.stringify(c.req.untrusted) + c.req.trusted).join('\n');
    expect(sent).toContain('104');
    expect(withoutBoundary).not.toContain('104');
  });

  it('fixed (Fixer M2-A): the assertion in tailoring-hostile.test.ts strips the boundary, so a "104" boundary no longer fails it', async () => {
    const imp = fixtureImport();
    const forced = (n: number) => Buffer.concat([Buffer.from([0x10, 0x4a]), randomBytes(n - 2)]);
    const mock = new MockProvider({ answer: { answers: [] }, cover_letter: { paragraphs: [{ sentences: [{ cites: 'proj-chess-arena', text: 'I built Chess Arena with React.' }] }] } }, { random: forced });
    const gateway = createLlmGateway({
      getAiSettings: () => ({ ...defaultSettings().ai, providerByTask: { score: 'mock', tailor: 'mock', cover_letter: 'mock', answer: 'mock' } }),
      getSecretForUse: () => Promise.resolve(null),
      getRedactionRules: () => ({}),
      recordUsage: () => undefined,
      providers: { mock },
    });
    const svc = createTailoringService({
      gateway,
      content: { list: () => imp.items, getTemplate: () => ({ template: imp.template, sourceName: 'm', importedAt: '' }) },
      resume: { build: () => Promise.reject(new Error('unused')) },
      getProfile: () => defaultProfile(),
    });
    await svc.coverLetter(fixtureJob());
    expect(mock.calls[0]!.prompt.boundary.startsWith('104a')).toBe(true);
    // The exact expression the fixed test uses.
    const sent = mock.calls.map((c) => JSON.stringify(c.req.untrusted) + c.req.trusted + c.user.split(c.prompt.boundary).join('')).join('\n');
    expect(sent).not.toContain('104');
  });
});
