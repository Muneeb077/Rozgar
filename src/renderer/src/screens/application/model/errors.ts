/**
 * Errors from `window.rozgar.applications.*` / `ai.*` for the review screen. Main sends user-facing
 * `FAILED` messages (M3-0b gate, apply, tailoring); this maps them to a short title, the message, and
 * what the screen should offer next.
 */
import { parseIpcError } from '../../../../../shared/contracts/ipc-channels';

export type ErrorNext =
  /** Approve the current version (gate refusal). */
  | 'approve'
  /** Reload the application: it changed elsewhere. */
  | 'reload'
  /** Prepare (again). */
  | 'prepare'
  /** Wait for the running prepare / fill and try again. */
  | 'wait'
  /** Open Settings (limits, Gmail, AI keys). */
  | 'settings'
  /** Nothing to do here (already submitted). */
  | 'none'
  /** Try again. */
  | 'retry';

export interface ExplainedError {
  title: string;
  message: string;
  next: ErrorNext;
}

interface Rule {
  test: RegExp;
  title: string;
  next: ErrorNext;
}

const RULES: Rule[] = [
  { test: /^Review and approve this application first\./, title: 'Not approved yet', next: 'approve' },
  { test: /^This application changed after you approved it\./, title: 'Approval cleared', next: 'approve' },
  { test: /^This application changed since you opened it\./, title: 'A newer version exists', next: 'reload' },
  { test: /^This application changed (meanwhile|while it was being prepared)\./, title: 'The application changed', next: 'reload' },
  { test: /^Prepare this application first\.|has not been prepared yet|re-run Prepare/, title: 'Prepare first', next: 'prepare' },
  { test: /already submitted|already applied/i, title: 'Already submitted', next: 'none' },
  { test: /is being prepared\. Try again when it is done\.|Rozgar is (already )?filling/, title: 'Rozgar is busy', next: 'wait' },
  { test: /Settings|Connect Gmail|API key|daily|cooldown/i, title: 'Check Settings', next: 'settings' },
  { test: /^Preparing was cancelled\./, title: 'Cancelled', next: 'prepare' },
  { test: /master resume|content pool is empty/i, title: 'Import your master resume', next: 'none' },
];

export function errorMessage(err: unknown): string {
  const parsed = parseIpcError(err);
  if (parsed) {
    if (parsed.code === 'FAILED') return parsed.message;
    if (parsed.code === 'NOT_IMPLEMENTED') return 'This is not available in this version of Rozgar.';
    if (parsed.code === 'INVALID_INPUT') {
      const first = parsed.issues?.[0];
      return first ? `Rozgar could not accept this: ${first.message}` : 'Rozgar could not accept this input.';
    }
    return 'Something went wrong inside Rozgar. Try again; if it keeps happening, restart the app.';
  }
  if (err instanceof Error && err.message) return err.message.slice(0, 500);
  return 'Something went wrong. Try again.';
}

export function explainError(err: unknown): ExplainedError {
  return explainMessage(errorMessage(err));
}

/** For a message that is already user-facing (e.g. `UiError.message` from the ui kit). */
export function explainMessage(message: string): ExplainedError {
  for (const r of RULES) if (r.test.test(message)) return { title: r.title, message, next: r.next };
  return { title: 'That did not work', message, next: 'retry' };
}
