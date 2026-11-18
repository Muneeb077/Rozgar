/**
 * Prepare progress (M3-2 deliverable 1). Main reports the current step through
 * `applications.prepareStatus` (M3-0c, polled). The steps are listed in the order main runs them,
 * which is not the order of the contract's `PREPARE_STEPS` enum.
 */
import type { PrepareStep as ContractStep } from '../../../../../shared/contracts';

export interface PrepareStep {
  id: ContractStep;
  label: string;
  /** True when the step calls the AI provider. */
  ai: boolean;
}

/** Run order (M3-0c): questions → score → tailor → ground → render → letter → answers → ats. */
export const PREPARE_RUN_ORDER: readonly PrepareStep[] = [
  { id: 'questions', label: 'Read the questions on the application form', ai: false },
  { id: 'score', label: 'Score the posting against your skills', ai: true },
  { id: 'tailor', label: 'Choose and reword bullets for this job', ai: true },
  { id: 'ground', label: 'Check every rewrite against your content', ai: false },
  { id: 'render', label: 'Build the one-page resume PDF and run the ATS checks', ai: false },
  { id: 'letter', label: 'Draft the cover letter body and check each sentence', ai: true },
  { id: 'answers', label: 'Draft answers to open questions and check each sentence', ai: true },
  { id: 'ats', label: 'Build the cover-letter PDF, check it and save the files', ai: false },
];

/** Every contract step has a place in the run order (typecheck fails when one is added). */
const ORDER_INDEX: Record<ContractStep, number> = {
  questions: 0,
  score: 1,
  tailor: 2,
  ground: 3,
  render: 4,
  letter: 5,
  answers: 6,
  ats: 7,
};

/** Position of the current step in {@link PREPARE_RUN_ORDER}; -1 when none is reported. */
export function stepIndex(step: ContractStep | null | undefined): number {
  return step ? ORDER_INDEX[step] : -1;
}

/** "12 s", "1 min 05 s". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}
