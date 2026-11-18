import { describe, expect, it } from 'vitest';
import { assembleLetterText, closestSource, letterChanged, parseLetter } from '../../../../src/renderer/src/screens/application/model';
import { LETTER, pool } from './fixtures';

const MOTIVATION = 'I care about software that people rely on every day. A second sentence that main trimmed off because it was too long.';

describe('parseLetter', () => {
  it('separates the code-written framing, the AI body and the Profile motivation', () => {
    const m = parseLetter(LETTER, { pool: pool(), motivation: MOTIVATION });
    expect(m.structured).toBe(true);
    expect(m.salutation).toBe('Dear Acme Hiring Team,');
    expect(m.opening).toMatch(/^I am writing to apply for the Backend Developer position/);
    expect(m.motivation).toBe('I care about software that people rely on every day.');
    expect(m.closing).toMatch(/^Thank you for considering my application\./);
    expect(m.signOff).toBe('Sincerely,\nJordan Testperson');
    expect(m.body.map((p) => p.map((s) => s.text))).toEqual([
      ['I built a payments API in Node.js serving 2,000 merchants.', 'I cut page load time by 40% with React code splitting.'],
      ['I mentored two junior developers on testing practice.'],
    ]);
    expect(m.editable).toBe(
      'I built a payments API in Node.js serving 2,000 merchants. I cut page load time by 40% with React code splitting.\n\nI mentored two junior developers on testing practice.',
    );
  });

  it('links each body sentence to the closest entry of the content', () => {
    const m = parseLetter(LETTER, { pool: pool(), motivation: MOTIVATION });
    expect(m.body[0]![0]!.closest).toMatchObject({ itemId: 'exp-acme.b1', label: 'Software Developer, Acme Corp' });
    expect(m.body[1]![0]!.closest).toMatchObject({ itemId: 'exp-acme.b3' });
  });

  it('keeps the motivation paragraph in the body when the Profile has none', () => {
    const m = parseLetter(LETTER, { pool: pool(), motivation: '' });
    expect(m.motivation).toBeNull();
    expect(m.body).toHaveLength(3);
  });

  it('treats an empty letter as empty and an unknown shape as a whole-letter edit', () => {
    expect(parseLetter('')).toMatchObject({ empty: true, structured: false, editable: '' });
    const free = parseLetter('Hello there.\n\nThis was rewritten by the user.');
    expect(free).toMatchObject({ structured: false, empty: false, salutation: null, editable: 'Hello there.\n\nThis was rewritten by the user.' });
  });

  it('accepts all three openings and closings', () => {
    const v = LETTER.replace('I am writing to apply for', 'Please accept my application for').replace(
      'Thank you for considering my application.',
      'Thank you for reviewing my application.',
    );
    expect(parseLetter(v).structured).toBe(true);
  });
});

describe('letter citations (M3-0c)', () => {
  const citations = [{ text: 'I built a payments API in Node.js serving 2,000 merchants.', cites: 'exp-acme.b1', citeLabel: 'Software Developer, Acme Corp' }];
  it('a listed sentence shows its citation; an unlisted one is the user\'s', () => {
    const m = parseLetter(LETTER, { pool: pool(), motivation: MOTIVATION, citations });
    expect(m.body[0]![0]).toMatchObject({ origin: 'cited', cite: { itemId: 'exp-acme.b1', label: 'Software Developer, Acme Corp' }, closest: null });
    expect(m.body[0]![1]).toMatchObject({ origin: 'yours', cite: null, closest: null });
  });
  it('no stored citations (edited or older draft): closest-entry hints', () => {
    const m = parseLetter(LETTER, { pool: pool(), motivation: MOTIVATION, citations: [] });
    expect(m.body[0]![0]).toMatchObject({ origin: 'unknown', cite: null, closest: { itemId: 'exp-acme.b1' } });
  });
});

describe('assembleLetterText', () => {
  it('puts the framing and motivation back around the edited body', () => {
    const m = parseLetter(LETTER, { pool: pool(), motivation: MOTIVATION });
    const body = `${m.editable}\n\nI also wrote the deployment runbook.`;
    const out = assembleLetterText(m, body);
    expect(out.startsWith('Dear Acme Hiring Team,\n\nI am writing to apply')).toBe(true);
    expect(out).toContain('testing practice.\n\nI also wrote the deployment runbook.\n\nI care about software');
    expect(out.endsWith('Sincerely,\nJordan Testperson')).toBe(true);
    // Unchanged body → the stored letter.
    expect(assembleLetterText(m, m.editable)).toBe(LETTER);
  });

  it('gives an empty letter when the body is cleared (never framing alone)', () => {
    const m = parseLetter(LETTER, { pool: pool(), motivation: MOTIVATION });
    expect(assembleLetterText(m, '  \n\n ')).toBe('');
  });

  it('detects changes ignoring whitespace', () => {
    const m = parseLetter(LETTER);
    expect(letterChanged(m, m.editable.replace(/ /g, '  '))).toBe(false);
    expect(letterChanged(m, `${m.editable} More.`)).toBe(true);
  });
});

describe('closestSource', () => {
  it('needs at least two shared content words', () => {
    expect(closestSource('I like chess.', pool())).toBeNull();
    expect(closestSource('Real-time chess app with WebSockets.', pool())).toMatchObject({ itemId: 'proj-old.b1', label: 'Chess Arena' });
  });
});
