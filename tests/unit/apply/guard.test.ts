/**
 * Stop-before-submit denylist (SECURITY §4.6): the word list is pinned exactly, so it cannot shrink
 * unnoticed, and `inspectClickTarget` is exercised against a tiny fake DOM (the real pages are
 * covered by tests/e2e/apply-guard.spec.ts).
 */
import { describe, expect, it } from 'vitest';
import type { DomElement } from '../../../src/main/apply/dom';
import { inspectClickTarget, REVEAL_BUTTON_TEXTS, SUBMIT_WORDS, type ClickPurpose } from '../../../src/main/apply/guard';

const PURPOSES: ClickPurpose[] = ['choice', 'open', 'reveal'];

interface Fake {
  tag: string;
  text?: string;
  attrs?: Record<string, string>;
  value?: string;
  form?: boolean;
  insideLink?: boolean;
  insideButton?: boolean;
}

function el(f: Fake): DomElement {
  const attrs = f.attrs ?? {};
  const parent = { closest: (sel: string) => (f.insideButton && sel.includes('button') ? {} : null) };
  const fake = {
    tagName: f.tag.toUpperCase(),
    id: attrs['id'] ?? '',
    className: attrs['class'] ?? '',
    textContent: f.text ?? '',
    value: f.value ?? attrs['value'] ?? '',
    type: f.tag === 'button' ? (attrs['type'] ?? 'submit') : attrs['type'],
    form: f.form ? {} : null,
    parentElement: parent,
    getAttribute: (n: string) => attrs[n] ?? null,
    hasAttribute: (n: string) => n in attrs,
    closest: (sel: string) => (f.insideLink && sel === 'a' ? {} : null),
  };
  return fake as unknown as DomElement;
}

const verdict = (f: Fake, purpose: ClickPurpose) =>
  inspectClickTarget(el(f), { purpose, words: SUBMIT_WORDS, reveal: REVEAL_BUTTON_TEXTS });

describe('SUBMIT_WORDS', () => {
  it('is exactly the reviewed list', () => {
    expect([...SUBMIT_WORDS]).toEqual([
      'submit',
      'apply',
      'send',
      'finish',
      'complete',
      'confirm',
      'next',
      'continue',
      'review',
      'done',
      'save',
      'proceed',
      'post',
    ]);
    expect(Object.isFrozen(SUBMIT_WORDS)).toBe(true);
  });
});

describe('inspectClickTarget', () => {
  it('refuses every submit-like word in text, value or any identifying attribute, for every purpose', () => {
    for (const w of SUBMIT_WORDS) {
      const cap = w[0]!.toUpperCase() + w.slice(1);
      const targets: Fake[] = [
        { tag: 'button', text: `${cap} application`, attrs: { type: 'button', 'aria-pressed': 'false' } },
        { tag: 'button', text: 'Yes', attrs: { type: 'button', 'aria-pressed': 'false', id: `btn-${w}` } },
        { tag: 'button', text: 'Yes', attrs: { type: 'button', 'data-option': '1', class: `_${w}Button_x1` } },
        { tag: 'div', text: 'Yes', attrs: { role: 'option', 'data-qa': `${w}_now` } },
        { tag: 'div', text: 'Yes', attrs: { role: 'option', 'data-testid': `x-${w}` } },
        { tag: 'div', text: 'Yes', attrs: { role: 'option', 'aria-label': w.toUpperCase() } },
        { tag: 'div', text: 'Yes', attrs: { role: 'option', title: cap } },
        { tag: 'input', attrs: { type: 'radio', name: `${w}[now]` } },
        { tag: 'input', attrs: { type: 'checkbox' }, value: cap },
        { tag: 'input', attrs: { role: 'combobox', id: `${w}Now` } },
      ];
      for (const t of targets) {
        for (const p of PURPOSES) {
          const v = verdict(t, p);
          expect(v.ok, `${w} ${JSON.stringify(t)} ${p}`).toBe(false);
          expect(v.reason.toLowerCase()).toContain(`submit-like "${w}"`);
        }
      }
    }
  });

  it('refuses links, forms, input buttons, form-submitting and reset buttons, and nested targets', () => {
    const refused: Fake[] = [
      { tag: 'a', text: 'Yes', attrs: { role: 'option' } },
      { tag: 'div', text: 'Yes', attrs: { role: 'option' }, insideLink: true },
      { tag: 'form' },
      { tag: 'input', attrs: { type: 'submit' } },
      { tag: 'input', attrs: { type: 'image' } },
      { tag: 'input', attrs: { type: 'reset' } },
      { tag: 'input', attrs: { type: 'button' } },
      { tag: 'button', text: 'Yes', attrs: { 'aria-pressed': 'false' }, form: true }, // default type submits
      { tag: 'button', text: 'Yes', attrs: { type: 'reset', 'aria-pressed': 'false' } },
      { tag: 'input', attrs: { type: 'radio' }, insideButton: true },
      { tag: 'button', text: 'Go', attrs: { type: 'button' } }, // not a choice, combobox or reveal
      { tag: 'span', text: 'Yes' },
    ];
    for (const t of refused) for (const p of PURPOSES) expect(verdict(t, p).ok, `${JSON.stringify(t)} ${p}`).toBe(false);
  });

  it('allows only what fillers need, and only for the matching purpose', () => {
    const allowed: [Fake, ClickPurpose][] = [
      [{ tag: 'input', attrs: { type: 'radio', name: 'cards[1][field0]' } }, 'choice'],
      [{ tag: 'input', attrs: { type: 'checkbox' } }, 'choice'],
      [{ tag: 'div', text: 'Toronto, Ontario, Canada', attrs: { role: 'option' } }, 'choice'],
      [{ tag: 'button', text: 'Yes', attrs: { type: 'button', 'aria-pressed': 'false' }, form: true }, 'choice'],
      [{ tag: 'input', attrs: { role: 'combobox', id: 'country' } }, 'open'],
      [{ tag: 'button', text: ' Enter\n manually ', attrs: { type: 'button' }, form: true }, 'reveal'],
    ];
    for (const [t, p] of allowed) {
      expect(verdict(t, p).ok, JSON.stringify(t)).toBe(true);
      for (const other of PURPOSES.filter((x) => x !== p)) expect(verdict(t, other).ok, `${JSON.stringify(t)} ${other}`).toBe(false);
    }
  });
});
