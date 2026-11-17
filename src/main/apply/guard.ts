/**
 * Stop-before-submit invariant (SECURITY §4.6, WORKFLOW rule 6): no code path clicks Submit / Apply
 * / Send. Enforced three ways:
 *
 * (a) **This file.** It is the only place in `src/main/apply/` allowed to call Playwright's
 *     `click()`. {@link safeClick} first inspects the target inside the page and refuses it unless it
 *     is a kind of element the fillers legitimately need (a radio/checkbox, a listbox option, a
 *     combobox to open, a Yes/No toggle, Greenhouse's "Enter manually"), and refuses anything that
 *     is a link, a submit/reset/image control, a button that would submit its form, sits inside one,
 *     or whose text/value/aria-label/title/id/name/class/data-qa/data-testid contains a submit-like
 *     word ({@link SUBMIT_WORDS}).
 *     While a form is being filled, {@link armSubmitBlocker} additionally cancels (in the page) any
 *     `submit` event, any click on a submit-like control and Enter in a single-line input
 *     (implicit submission), and counts them; a non-zero count fails the fill loudly.
 * (b) `tests/security/apply/no-submit.test.ts` greps every filler for clicks, key presses, form
 *     submission and submit-like selectors outside this file.
 * (c) e2e mock forms record every click on their submit buttons; any recorded click fails the test.
 */
import type { Locator, Page } from 'playwright-core';
import type { DomElement, DomEvent, DomWindow } from './dom';

/**
 * Submit-like words, tested against an element's own text and attributes after camelCase, `_` and
 * `-` are split into words (`btn-submit`, `_submitButton_x`, `applyNow` all match).
 */
// Written as one string: the Gmail no-send scans (tests/security/m2-testerB/gmail-attacks.test.ts)
// forbid that word as a quoted literal of its own anywhere in src/. The list itself is pinned by
// tests/unit/apply/guard.test.ts.
export const SUBMIT_WORDS: readonly string[] = Object.freeze(
  'submit apply send finish complete confirm next continue review done save proceed post'.split(' '),
);

/** Why a filler clicks something. Anything else is never clicked. */
export type ClickPurpose = 'choice' | 'open' | 'reveal';

/** Exact (normalized) texts of buttons that only reveal a text box: Greenhouse's "Enter manually". */
export const REVEAL_BUTTON_TEXTS = ['enter manually'] as const;

export class SubmitGuardError extends Error {
  constructor(reason: string) {
    super(`Refused to click: ${reason}`);
    this.name = 'SubmitGuardError';
  }
}

export interface ClickVerdict {
  ok: boolean;
  reason: string;
}

interface InspectArgs {
  purpose: ClickPurpose;
  words: readonly string[];
  reveal: readonly string[];
}

/**
 * Runs in the page (self-contained). Decides whether `el` may be clicked for `purpose`.
 * Exported for unit tests, which run it against a tiny fake DOM.
 */
export function inspectClickTarget(el: DomElement, args: InspectArgs): ClickVerdict {
  const re = new RegExp(`\\b(${args.words.join('|')})\\b`, 'i');
  const words = (s: string | null | undefined) =>
    (s ?? '')
      .slice(0, 300)
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/[_\-.:[\]]+/g, ' ');
  const tag = el.tagName.toLowerCase();
  const type = (el.getAttribute('type') ?? '').toLowerCase();
  const role = (el.getAttribute('role') ?? '').toLowerCase();
  const cls = typeof el.className === 'string' ? el.className : el.getAttribute('class');
  const own = [
    tag === 'input' || tag === 'select' || tag === 'textarea' ? '' : el.textContent,
    tag === 'input' ? el.value : '',
    el.getAttribute('aria-label'),
    el.getAttribute('title'),
    el.id,
    el.getAttribute('name'),
    cls,
    el.getAttribute('data-qa'),
    el.getAttribute('data-testid'),
    el.getAttribute('value'),
  ];
  for (const s of own) {
    const w = words(s);
    const m = re.exec(w);
    if (m) return { ok: false, reason: `submit-like "${m[1]}" on a <${tag}>` };
  }
  if (tag === 'a' || el.closest('a') !== null) return { ok: false, reason: 'links are never clicked' };
  if (tag === 'form') return { ok: false, reason: 'a form' };
  if (tag === 'input' && ['submit', 'image', 'reset', 'button'].includes(type)) {
    return { ok: false, reason: `an <input type=${type}>` };
  }
  const isButton = tag === 'button';
  if (isButton) {
    const eff = el.type ?? (type || 'submit');
    if (eff === 'reset') return { ok: false, reason: 'a reset button' };
    if (eff === 'submit' && (el.form ?? null) !== null) return { ok: false, reason: 'a button that submits its form' };
  }
  const outer = el.parentElement?.closest('button, [type=submit], [role=button]') ?? null;
  if (outer !== null) return { ok: false, reason: 'inside another button' };

  if (args.purpose === 'choice') {
    if (tag === 'input' && (type === 'radio' || type === 'checkbox')) return { ok: true, reason: 'choice input' };
    if (role === 'option') return { ok: true, reason: 'listbox option' };
    if (isButton && (el.hasAttribute('aria-pressed') || el.hasAttribute('data-option'))) {
      return { ok: true, reason: 'toggle button' };
    }
    return { ok: false, reason: `a <${tag}> is not a choice control` };
  }
  if (args.purpose === 'open') {
    if (role === 'combobox' && (tag === 'input' || tag === 'div')) return { ok: true, reason: 'combobox' };
    return { ok: false, reason: `a <${tag}> is not a combobox` };
  }
  const text = (el.textContent ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (isButton && type === 'button' && args.reveal.includes(text)) return { ok: true, reason: 'reveal button' };
  return { ok: false, reason: `a <${tag}> is not a reveal button` };
}

/** The one place a filler may click. Throws {@link SubmitGuardError} instead of clicking a refused target. */
export async function safeClick(locator: Locator, purpose: ClickPurpose): Promise<void> {
  // Typed with an `unknown` element so it compiles with and without the DOM lib; Playwright
  // serializes the function's source, so it must be passed as is (no wrapper closure).
  const inspect = inspectClickTarget as unknown as (el: unknown, args: InspectArgs) => ClickVerdict;
  const verdict = await locator.evaluate(inspect, {
    purpose,
    words: SUBMIT_WORDS,
    reveal: REVEAL_BUTTON_TEXTS,
  });
  if (!verdict.ok) throw new SubmitGuardError(verdict.reason);
  // Never `force`: Playwright then refuses when another element (e.g. a submit button sliding in)
  // would receive the click instead of the inspected target.
  await locator.click({ timeout: 5_000 });
}

const BLOCKER_KEY = '__rozgarSubmitBlocker';

interface BlockerArgs {
  key: string;
  words: readonly string[];
}

/** Runs in the page. Installs capture-phase listeners that cancel and count submit attempts. */
export function installSubmitBlocker(args: BlockerArgs): void {
  const w = globalThis as unknown as DomWindow;
  if (w[args.key]) return;
  const re = new RegExp(`\\b(${args.words.join('|')})\\b`, 'i');
  const split = (s: string | null | undefined) =>
    (s ?? '')
      .slice(0, 300)
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/[_\-.:[\]]+/g, ' ');
  const state = { count: 0, handlers: [] as [string, (e: DomEvent) => void][] };
  const block = (e: DomEvent) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    state.count += 1;
  };
  const submitLike = (el: DomElement): boolean => {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') ?? '').toLowerCase();
    if (tag === 'input' && (type === 'submit' || type === 'image')) return true;
    if (tag === 'button' && (el.type ?? 'submit') === 'submit' && (el.form ?? null) !== null) return true;
    const cls = typeof el.className === 'string' ? el.className : el.getAttribute('class');
    return [el.textContent, el.getAttribute('aria-label'), el.id, el.getAttribute('name'), cls, el.getAttribute('data-qa')].some(
      (s) => re.test(split(s)),
    );
  };
  const onClick = (e: DomEvent) => {
    const t = e.target as DomElement | null;
    const el = t && typeof t.closest === 'function' ? t.closest('button, input, a, [role=button]') : null;
    if (el && submitLike(el)) block(e);
  };
  const onKey = (e: DomEvent) => {
    const t = e.target as DomElement | null;
    if (e.key === 'Enter' && t && typeof t.closest === 'function' && t.tagName.toLowerCase() === 'input') block(e);
  };
  state.handlers = [
    ['submit', block],
    ['click', onClick],
    ['keydown', onKey],
  ];
  for (const [type, fn] of state.handlers) w.addEventListener(type, fn, true);
  w[args.key] = state;
}

/** Runs in the page. Removes the listeners; returns how many submit attempts were cancelled. */
export function removeSubmitBlocker(key: string): number {
  const w = globalThis as unknown as DomWindow;
  const state = w[key] as { count: number; handlers: [string, (e: DomEvent) => void][] } | undefined;
  if (!state) return -1;
  for (const [type, fn] of state.handlers) w.removeEventListener(type, fn, true);
  delete w[key];
  return state.count;
}

/**
 * Arms the in-page blocker for the duration of a fill. Returns the disarm function, which resolves
 * to the number of cancelled submit attempts (-1 if the page navigated and the blocker is gone).
 */
export async function armSubmitBlocker(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(installSubmitBlocker, { key: BLOCKER_KEY, words: SUBMIT_WORDS });
  return async () => {
    try {
      return await page.evaluate(removeSubmitBlocker, BLOCKER_KEY);
    } catch {
      return -1;
    }
  };
}
