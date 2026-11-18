/**
 * Screening answers model (M3-0a, M3-2). `prepared.questions` are the form's questions in form order
 * (untrusted posting text: render as plain text). `answers` has one row per non-`file` question, in the
 * same order. `questions: []` means the questions are matched on the form at fill time: answers are then
 * shown without a question kind.
 *
 * Where an answer came from (`origin` + the Profile):
 * - `profile`: a Profile field, a saved answer, "I prefer not to answer." or a blank manual question.
 *   Never sent to the AI.
 * - `ai_draft`: cited sentences for an open-ended question (each checked in main).
 * - `user`: the user's own edit.
 */
import type { Profile, ScreeningAnswer, ScreeningQuestion, ScreeningQuestionKind } from '../../../../../shared/contracts';
import type { CitedSentence } from './m3-0c';
import { key, norm } from './text';

export type AnswerSource = 'profile_field' | 'saved_answer' | 'prefer_not' | 'manual' | 'ai_draft' | 'ai_empty' | 'user';

export const PREFER_NOT_ANSWER = 'I prefer not to answer.';

export const SOURCE_LABELS: Record<AnswerSource, string> = {
  profile_field: 'From your Profile',
  saved_answer: 'Your saved answer',
  prefer_not: 'Prefer not to answer (Profile)',
  manual: 'For you to answer',
  ai_draft: 'AI draft from your content',
  ai_empty: 'AI draft removed',
  user: 'Your edit',
};

export type AnswerInput = 'text' | 'textarea' | 'select' | 'multiselect' | 'boolean' | 'number';

export interface AnswerRow {
  answer: ScreeningAnswer;
  /** The captured question (null when questions are matched at fill time). */
  question: ScreeningQuestion | null;
  label: string;
  source: AnswerSource;
  sourceLabel: string;
  /** One line of help shown under the source label. */
  sourceHelp: string;
  /** Profile-backed: the AI never saw this question or answer. */
  neverSentToAi: boolean;
  input: AnswerInput;
  /** Choices for select / multiselect / boolean. */
  options: string[];
  required: boolean;
  /** The AI draft's cited sentences (M3-0c; undefined for other answers and older drafts). */
  sentences: CitedSentence[] | undefined;
}

export interface FileQuestion {
  label: string;
  required: boolean;
}

export interface AnswersModel {
  rows: AnswerRow[];
  /** File-upload questions: Rozgar uploads only the generated resume / cover letter. */
  files: FileQuestion[];
  /** True when `questions` was empty: matched on the form at fill time. */
  matchedAtFill: boolean;
}

const HELP: Record<AnswerSource, string> = {
  profile_field: 'Filled from your Profile by Rozgar. Never sent to AI.',
  saved_answer: 'One of your saved answers. Never sent to AI.',
  prefer_not: 'A protected question: Rozgar answers "I prefer not to answer." Never sent to AI.',
  manual: 'Rozgar does not answer this kind of question. Never sent to AI.',
  ai_draft: 'Written by the AI from your content; every sentence cites an entry and was checked.',
  ai_empty: 'Every AI sentence failed the check and was removed. Write your own answer or leave it.',
  user: 'Your own words. Rozgar uses them as you wrote them.',
};

function inputOf(kind: ScreeningQuestionKind | undefined): AnswerInput {
  switch (kind) {
    case 'select':
    case 'multiselect':
    case 'boolean':
    case 'number':
    case 'textarea':
    case 'text':
      return kind;
    default:
      return 'textarea';
  }
}

export function answerSource(a: ScreeningAnswer, profile: Pick<Profile, 'savedAnswers'> | null): AnswerSource {
  if (a.origin === 'user') return 'user';
  if (a.origin === 'ai_draft') return a.answer.trim() === '' ? 'ai_empty' : 'ai_draft';
  const text = norm(a.answer);
  if (text === '') return 'manual';
  if (text === PREFER_NOT_ANSWER) return 'prefer_not';
  if (profile?.savedAnswers.some((s) => norm(s.answer) === text)) return 'saved_answer';
  return 'profile_field';
}

export function buildAnswers(
  answers: readonly ScreeningAnswer[],
  questions: readonly ScreeningQuestion[],
  profile: Pick<Profile, 'savedAnswers'> | null,
): AnswersModel {
  const files = questions.filter((q) => q.kind === 'file').map((q) => ({ label: q.label, required: q.required }));
  const open = questions.filter((q) => q.kind !== 'file');
  const byIndex = open.length === answers.length;
  const byLabel = new Map(open.map((q) => [key(q.label), q]));
  const rows = answers.map((a, i): AnswerRow => {
    const q = (byIndex ? open[i] : byLabel.get(key(a.question))) ?? null;
    const source = answerSource(a, profile);
    const input = inputOf(q?.kind);
    const options = input === 'boolean' ? ['Yes', 'No'] : (q?.options ?? []);
    return {
      answer: a,
      question: q,
      label: q?.label ?? a.question,
      source,
      sourceLabel: SOURCE_LABELS[source],
      sourceHelp: HELP[source],
      neverSentToAi: a.origin === 'profile',
      input: (input === 'select' || input === 'multiselect') && options.length === 0 ? 'text' : input,
      options,
      required: q?.required ?? false,
      sentences: a.origin === 'ai_draft' ? a.sentences : undefined,
    };
  });
  return { rows, files, matchedAtFill: questions.length === 0 };
}

/** Multi-select answers are stored as the chosen options joined with "; ". */
export const MULTI_SEPARATOR = '; ';

export function multiValues(answer: string, options: readonly string[]): string[] {
  const parts = answer.split(';').map((s) => norm(s)).filter(Boolean);
  return options.filter((o) => parts.includes(norm(o)));
}

/** For a choice input: the stored answer is one of the options (else the UI says so). */
export function isKnownChoice(row: AnswerRow, value: string): boolean {
  if (value.trim() === '') return true;
  if (row.input === 'select' || row.input === 'boolean') return row.options.some((o) => norm(o) === norm(value));
  if (row.input === 'multiselect') {
    const parts = value.split(';').map((s) => norm(s)).filter(Boolean);
    return parts.every((p) => row.options.some((o) => norm(o) === p));
  }
  return true;
}

/** Required questions still blank in the current values (edits applied). */
export function blankRequired(rows: readonly AnswerRow[], values: ReadonlyMap<number, string>): AnswerRow[] {
  return rows.filter((r) => r.required && (values.get(r.answer.id) ?? r.answer.answer).trim() === '');
}

/** The `saveDraft` answers edit: only rows whose value changed. */
export function answerEdits(rows: readonly AnswerRow[], values: ReadonlyMap<number, string>): { id: number; answer: string }[] {
  const out: { id: number; answer: string }[] = [];
  for (const r of rows) {
    const v = values.get(r.answer.id);
    if (v !== undefined && v !== r.answer.answer) out.push({ id: r.answer.id, answer: v.slice(0, 10_000) });
  }
  return out;
}
