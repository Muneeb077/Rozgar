import { describe, expect, it } from 'vitest';
import type { ScreeningAnswer, ScreeningQuestion } from '../../../../src/shared/contracts';
import { answerEdits, blankRequired, buildAnswers, isKnownChoice, multiValues } from '../../../../src/renderer/src/screens/application/model';

const a = (id: number, question: string, answer: string, origin: ScreeningAnswer['origin']): ScreeningAnswer => ({ id, applicationId: 7, question, answer, origin });

const questions: ScreeningQuestion[] = [
  { label: 'Are you legally authorized to work in Canada?', kind: 'boolean', required: true },
  { label: 'Upload your transcript', kind: 'file', required: false },
  { label: 'Why do you want to work here?', kind: 'textarea', required: true },
  { label: 'How did you hear about us?', kind: 'select', required: true, options: ['LinkedIn', 'Referral', 'Other'] },
  { label: 'Gender', kind: 'select', required: false, options: ['Woman', 'Man', 'I prefer not to answer.'] },
  { label: 'What is your notice period?', kind: 'text', required: false },
  { label: 'Which time zones can you work in?', kind: 'multiselect', required: false, options: ['ET', 'CT', 'PT'] },
];
const answers: ScreeningAnswer[] = [
  a(1, 'Are you legally authorized to work in Canada?', 'Yes', 'profile'),
  a(2, 'Why do you want to work here?', 'I built a payments API in Node.js.', 'ai_draft'),
  a(3, 'How did you hear about us?', '', 'profile'),
  a(4, 'Gender', 'I prefer not to answer.', 'profile'),
  a(5, 'What is your notice period?', 'Two weeks, as I said before.', 'profile'),
  a(6, 'Which time zones can you work in?', 'ET; PT', 'user'),
];
const profile = { savedAnswers: [{ question: 'Notice?', answer: 'Two weeks, as I said before.' }] };

describe('buildAnswers', () => {
  it('pairs answers with the non-file questions in order and names each source', () => {
    const m = buildAnswers(answers, questions, profile);
    expect(m.matchedAtFill).toBe(false);
    expect(m.files).toEqual([{ label: 'Upload your transcript', required: false }]);
    expect(m.rows.map((r) => [r.answer.id, r.source, r.input, r.required, r.neverSentToAi])).toEqual([
      [1, 'profile_field', 'boolean', true, true],
      [2, 'ai_draft', 'textarea', true, false],
      [3, 'manual', 'select', true, true],
      [4, 'prefer_not', 'select', false, true],
      [5, 'saved_answer', 'text', false, true],
      [6, 'user', 'multiselect', false, false],
    ]);
    expect(m.rows[0]!.options).toEqual(['Yes', 'No']);
    expect(m.rows[2]!.options).toEqual(['LinkedIn', 'Referral', 'Other']);
    expect(m.rows[0]!.sourceHelp).toMatch(/Never sent to AI/);
  });

  it('marks an AI draft whose sentences were all removed', () => {
    const m = buildAnswers([a(2, 'Why?', '', 'ai_draft')], [], null);
    expect(m.rows[0]).toMatchObject({ source: 'ai_empty', input: 'textarea', question: null, required: false });
    expect(m.matchedAtFill).toBe(true);
  });

  it('falls back to label matching when the counts differ', () => {
    const m = buildAnswers([answers[2]!], questions, null);
    expect(m.rows[0]!.question?.kind).toBe('select');
  });

  it('a select without options becomes a text field', () => {
    const m = buildAnswers([a(9, 'Pick one', '', 'profile')], [{ label: 'Pick one', kind: 'select', required: true }], null);
    expect(m.rows[0]!.input).toBe('text');
  });
});

describe('answer helpers', () => {
  const m = buildAnswers(answers, questions, profile);
  it('lists required questions still blank after edits', () => {
    expect(blankRequired(m.rows, new Map()).map((r) => r.label)).toEqual(['How did you hear about us?']);
    expect(blankRequired(m.rows, new Map([[3, 'Referral'], [2, '  ']])).map((r) => r.answer.id)).toEqual([2]);
  });
  it('sends only changed answers', () => {
    expect(answerEdits(m.rows, new Map([[1, 'Yes'], [3, 'Referral']]))).toEqual([{ id: 3, answer: 'Referral' }]);
  });
  it('checks choices against the options', () => {
    expect(isKnownChoice(m.rows[2]!, 'Referral')).toBe(true);
    expect(isKnownChoice(m.rows[2]!, 'A friend')).toBe(false);
    expect(isKnownChoice(m.rows[5]!, 'ET; PT')).toBe(true);
    expect(multiValues('ET; PT', ['ET', 'CT', 'PT'])).toEqual(['ET', 'PT']);
  });
});
