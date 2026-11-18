/**
 * First-run setup (M3-5): the steps, what counts as done, and where the user left off.
 *
 * Progress lives in this renderer's `localStorage` (one small JSON value, nothing personal: step ids
 * only), so the setup is shown at every start until the user finishes it and picks up at the step
 * they left. A wipe clears it with the rest of the app's storage. Whether a step is done comes from
 * the app's real data whenever possible (a resume in the pool, a tracker folder…), so doing a step
 * on its full screen counts too.
 */

export type StepId = 'resume' | 'profile' | 'ai' | 'tracker' | 'extras' | 'discovery';

export interface StepDef {
  id: StepId;
  title: string;
  /** One line under the title in the step list. */
  summary: string;
  /** Optional steps say so in the list. */
  optional?: boolean;
}

export const STEPS: readonly StepDef[] = [
  { id: 'resume', title: 'Import your master resume', summary: 'Your LaTeX resume is the source of every application.' },
  { id: 'profile', title: 'Your details', summary: 'Name, contact, status in Canada and an optional cover-letter paragraph.' },
  { id: 'ai', title: 'Choose where AI runs', summary: 'On this computer with Ollama, or Claude with your API key.' },
  { id: 'tracker', title: 'Tracker folder', summary: 'Where Rozgar keeps Tracker.xlsx, your list of applications.' },
  { id: 'extras', title: 'Adzuna and Gmail', summary: 'More job results, and email applications as Gmail drafts.', optional: true },
  { id: 'discovery', title: 'Find your first jobs', summary: 'Run a search now and see the review queue.' },
];

export const STEP_IDS: readonly StepId[] = STEPS.map((s) => s.id);

export interface OnboardingProgress {
  /** The step on screen. */
  current: StepId;
  /** Steps the user moved past without doing them. */
  skipped: StepId[];
  /** Steps the user finished here (also counted when the app data would not show it). */
  completed: StepId[];
  /** The user finished the setup: it no longer opens at start. */
  finished: boolean;
}

export const STORAGE_KEY = 'rozgar.onboarding.v1';

export const FRESH: OnboardingProgress = { current: 'resume', skipped: [], completed: [], finished: false };

const isStep = (v: unknown): v is StepId => typeof v === 'string' && (STEP_IDS as readonly string[]).includes(v);
const steps = (v: unknown): StepId[] => (Array.isArray(v) ? [...new Set(v.filter(isStep))] : []);

/** Parses a stored value; anything unexpected gives a fresh start (never throws). */
export function parseProgress(raw: string | null): OnboardingProgress {
  if (raw === null) return { ...FRESH };
  try {
    const v = JSON.parse(raw) as Record<string, unknown> | null;
    if (!v || typeof v !== 'object') return { ...FRESH };
    return {
      current: isStep(v['current']) ? v['current'] : FRESH.current,
      skipped: steps(v['skipped']),
      completed: steps(v['completed']),
      finished: v['finished'] === true,
    };
  } catch {
    return { ...FRESH };
  }
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function storage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadProgress(store: StorageLike | null = storage()): OnboardingProgress {
  try {
    return parseProgress(store?.getItem(STORAGE_KEY) ?? null);
  } catch {
    return { ...FRESH };
  }
}

export function saveProgress(p: OnboardingProgress, store: StorageLike | null = storage()): void {
  try {
    store?.setItem(STORAGE_KEY, JSON.stringify(p));
  } catch {
    // Storage full or blocked: the setup still works for this session.
  }
}

/** The app opens on the setup until it is finished. */
export function setupPending(store: StorageLike | null = storage()): boolean {
  return !loadProgress(store).finished;
}

/** What the app's data says (read through IPC when the setup opens and after each step). */
export interface SetupFacts {
  resumeItems: number;
  profileBasics: boolean;
  /** Every task runs on a configured provider: Ollama with a model, or Claude with a saved key. */
  aiReady: boolean;
  trackerFolder: string | null;
  adzunaReady: boolean;
  gmailConnected: boolean;
  discoveryRuns: number;
}

export type StepState = 'done' | 'skipped' | 'todo';

export function stepState(id: StepId, facts: SetupFacts | null, p: OnboardingProgress): StepState {
  const done = (() => {
    if (p.completed.includes(id)) return true;
    if (!facts) return false;
    switch (id) {
      case 'resume':
        return facts.resumeItems > 0;
      case 'profile':
        return facts.profileBasics;
      case 'ai':
        return facts.aiReady;
      case 'tracker':
        return facts.trackerFolder !== null;
      case 'extras':
        return facts.adzunaReady || facts.gmailConnected;
      case 'discovery':
        return facts.discoveryRuns > 0;
    }
  })();
  if (done) return 'done';
  return p.skipped.includes(id) ? 'skipped' : 'todo';
}

export function nextStep(id: StepId): StepId | null {
  const i = STEP_IDS.indexOf(id);
  return STEP_IDS[i + 1] ?? null;
}

export function prevStep(id: StepId): StepId | null {
  const i = STEP_IDS.indexOf(id);
  return i > 0 ? STEP_IDS[i - 1]! : null;
}

/** Moving on from `id`: marked skipped unless it is done; the next step becomes current. */
export function advance(p: OnboardingProgress, id: StepId, state: StepState): OnboardingProgress {
  const skipped = state === 'done' ? p.skipped.filter((s) => s !== id) : [...new Set([...p.skipped, id])];
  return { ...p, skipped, current: nextStep(id) ?? id };
}

export function complete(p: OnboardingProgress, id: StepId): OnboardingProgress {
  return { ...p, completed: [...new Set([...p.completed, id])], skipped: p.skipped.filter((s) => s !== id) };
}

/** Steps not done yet, for the summary at the end (optional ones left out). */
export function openSteps(facts: SetupFacts | null, p: OnboardingProgress): StepDef[] {
  return STEPS.filter((s) => !s.optional && s.id !== 'discovery' && stepState(s.id, facts, p) !== 'done');
}

/** Minimal AI settings shape (types only, mirrors `Settings['ai']`). */
export interface AiLike {
  localOnly: boolean;
  providerByTask: Record<string, string>;
  ollama: { baseUrl: string; model: string };
}

export function aiReady(ai: AiLike, anthropicKey: boolean): boolean {
  const providers = Object.values(ai.providerByTask);
  if (providers.length === 0) return false;
  return providers.every((p) => (p === 'ollama' ? ai.ollama.model.trim() !== '' : p === 'claude' ? anthropicKey && !ai.localOnly : false));
}
