/**
 * Confirmation detection (SYSTEM_DESIGN §3.2): after the **user** clicks Submit, the ATS shows its
 * confirmation page or message. A page counts as confirmed when it is still on the same ATS host and
 * either (1) its path is the ATS's confirmation path, or (2) the form is gone and a confirmation
 * element or wording is present. Wording alone, while the form is still there, is not enough (job
 * descriptions can say "thank you for applying").
 *
 * When the tab or browser closes, or the watch times out, without a confirmation, the caller is told
 * so the UI can ask "Did you submit?".
 */
import type { Page } from 'playwright-core';
import type { AtsAdapter } from './adapters';
import type { DomWindow } from './dom';
import { detectFillableAts } from './hosts';

export type UnconfirmedReason = 'page_closed' | 'timeout' | 'left_ats';

export interface ConfirmationWatchOptions {
  onConfirmed: () => void | Promise<void>;
  onUnconfirmed: (reason: UnconfirmedReason) => void | Promise<void>;
  pollMs?: number;
  /** How long to wait for the user to submit. Default 4 h. */
  timeoutMs?: number;
}

export const DEFAULT_CONFIRMATION_TIMEOUT_MS = 4 * 60 * 60 * 1000;

interface PageState {
  formPresent: boolean;
  selectorPresent: boolean;
  text: string;
}

/** Runs in the page (self-contained). */
export function readConfirmationState(args: { root: string; selectors: readonly string[] }): PageState {
  const w = globalThis as unknown as DomWindow;
  const d = w.document;
  return {
    formPresent: d.querySelector(args.root) !== null,
    selectorPresent: args.selectors.some((s) => d.querySelector(s) !== null),
    text: (d.body?.textContent ?? '').replace(/\s+/g, ' ').slice(0, 20_000),
  };
}

/** Pure decision, exported for unit tests. */
export function isConfirmation(adapter: AtsAdapter, url: string, state: PageState | null): boolean {
  if (detectFillableAts(url) !== adapter.id) return false;
  const path = new URL(url).pathname;
  if (adapter.confirmation.paths.some((re) => re.test(path))) return true;
  if (!state || state.formPresent) return false;
  return state.selectorPresent || adapter.confirmation.texts.some((re) => re.test(state.text));
}

/** Watches `page` until a confirmation is seen (once) or the page goes away. Returns a stop function. */
export function watchForConfirmation(page: Page, adapter: AtsAdapter, opts: ConfirmationWatchOptions): () => void {
  let done = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let checking = false;
  const finish = (fn: () => void | Promise<void>) => {
    if (done) return;
    done = true;
    if (timer) clearInterval(timer);
    clearTimeout(deadline);
    page.off('close', onClose);
    page.off('framenavigated', onNav);
    void Promise.resolve()
      .then(fn)
      .catch(() => undefined);
  };
  const check = async () => {
    if (done || checking) return;
    checking = true;
    try {
      const url = page.url();
      const ats = detectFillableAts(url);
      if (ats === null && /^https?:/.test(url)) {
        // The user left the ATS (e.g. for the company site) without a confirmation: ask instead.
        finish(() => opts.onUnconfirmed('left_ats'));
        return;
      }
      if (ats !== adapter.id) return;
      const state = await page
        .evaluate(readConfirmationState, { root: adapter.scan.root, selectors: adapter.confirmation.selectors })
        .catch(() => null);
      if (isConfirmation(adapter, page.url(), state)) finish(opts.onConfirmed);
    } finally {
      checking = false;
    }
  };
  const onClose = () => finish(() => opts.onUnconfirmed('page_closed'));
  const onNav = (frame: unknown) => {
    if (frame === page.mainFrame()) void check();
  };
  page.on('close', onClose);
  page.on('framenavigated', onNav);
  timer = setInterval(() => void check(), opts.pollMs ?? 1_000);
  const deadline = setTimeout(() => finish(() => opts.onUnconfirmed('timeout')), opts.timeoutMs ?? DEFAULT_CONFIRMATION_TIMEOUT_MS);
  return () => {
    done = true;
    if (timer) clearInterval(timer);
    clearTimeout(deadline);
    page.off('close', onClose);
    page.off('framenavigated', onNav);
  };
}
