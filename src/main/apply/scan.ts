/**
 * Form scanner: one `evaluate` that lists the form's controls with their visible question labels.
 * Each control (or group) is tagged with `data-rozgar-ref` so the filler can find it again; radio,
 * checkbox and Yes/No options also get `data-rozgar-opt`. Nothing is changed otherwise.
 */
import type { Page } from 'playwright-core';
import type { DomElement, DomWindow } from './dom';

export type FieldKind = 'text' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'combobox' | 'yesno' | 'file';

export interface ScannedField {
  ref: string;
  kind: FieldKind;
  /** The question as shown to the user (untrusted page text, clipped). */
  label: string;
  required: boolean;
  /** Option texts for select / radio / checkbox groups / Yes-No toggles. */
  options: string[];
  multiple: boolean;
  id: string;
  name: string;
  inputType: string;
  /** Already has a value (typed by the user or by the ATS's own resume parser). */
  hasValue: boolean;
}

export interface ScanConfig {
  /** The form's root element. */
  root: string;
  /** Controls inside these are skipped (third-party widgets, hidden helper inputs). */
  ignore: string;
  /** A question's container and its label element (Lever `li.application-question` + `.application-label`). */
  question: { container: string; label: string } | null;
  /** Yes/No toggle groups (Ashby). */
  yesNo: string | null;
}

export const MAX_FIELDS = 300;
const LABEL_MAX = 500;

/** Runs in the page (self-contained). */
export function scanFormInPage(cfg: ScanConfig & { max: number; labelMax: number }): ScannedField[] {
  const w = globalThis as unknown as DomWindow;
  const doc = w.document;
  const root = doc.querySelector(cfg.root);
  if (!root) return [];
  const old = root.querySelectorAll('[data-rozgar-ref], [data-rozgar-opt]');
  for (let i = 0; i < old.length; i++) {
    old[i]!.removeAttribute('data-rozgar-ref');
    old[i]!.removeAttribute('data-rozgar-opt');
  }
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, cfg.labelMax);
  const textOf = (el: DomElement | null): string => {
    if (!el) return '';
    const c = el.cloneNode(true);
    const drop = c.querySelectorAll('input, select, textarea, button, [aria-hidden="true"], .required, script, style');
    for (let i = 0; i < drop.length; i++) drop[i]!.remove();
    return clean(c.textContent);
  };
  const byId = (id: string) => (id ? doc.getElementById(id) : null);
  const labelFor = (el: DomElement): DomElement | null => {
    if (!el.id) return null;
    const all = doc.querySelectorAll('label[for]');
    for (let i = 0; i < all.length; i++) if (all[i]!.getAttribute('for') === el.id) return all[i]!;
    return null;
  };
  const questionLabel = (el: DomElement): string => {
    if (!cfg.question) return '';
    const c = el.closest(cfg.question.container);
    return c ? textOf(c.querySelector(cfg.question.label)) : '';
  };
  const labelledBy = (el: DomElement): string => {
    const ids = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean);
    return clean(ids.map((id) => textOf(byId(id))).join(' '));
  };
  const singleLabel = (el: DomElement): string => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' && (el.getAttribute('type') ?? '').toLowerCase() === 'file') {
      const g = el.closest('[role=group][aria-labelledby]');
      if (g) {
        const t = labelledBy(g);
        if (t) return t;
      }
    }
    return (
      textOf(labelFor(el)) ||
      labelledBy(el) ||
      questionLabel(el) ||
      clean(el.getAttribute('aria-label')) ||
      textOf(el.closest('label')) ||
      clean(el.getAttribute('placeholder'))
    );
  };
  const groupLabel = (el: DomElement): string => {
    const fs = el.closest('fieldset');
    const legend = fs ? textOf(fs.querySelector('legend')) : '';
    const title = fs && cfg.question ? textOf(fs.querySelector(cfg.question.label)) : '';
    return questionLabel(el) || title || legend || labelledBy(el.closest('[role=radiogroup], [role=group]') ?? el);
  };
  const optionLabel = (el: DomElement): string =>
    textOf(labelFor(el)) || textOf(el.closest('label')) || clean(el.getAttribute('aria-label')) || clean(el.getAttribute('value'));
  const isRequired = (el: DomElement, label: DomElement | null) =>
    el.hasAttribute('required') ||
    el.getAttribute('aria-required') === 'true' ||
    /[*✱]\s*$/.test((label?.textContent ?? '').trim());

  const out: ScannedField[] = [];
  let n = 0;
  const tag = (el: DomElement) => {
    const ref = `f${n++}`;
    el.setAttribute('data-rozgar-ref', ref);
    return ref;
  };
  const skip = (el: DomElement) =>
    (cfg.ignore !== '' && el.closest(cfg.ignore) !== null) ||
    (cfg.yesNo !== null && el.closest(cfg.yesNo) !== null) ||
    el.disabled === true;

  if (cfg.yesNo) {
    const groups = root.querySelectorAll(cfg.yesNo);
    for (let i = 0; i < groups.length && out.length < cfg.max; i++) {
      const g = groups[i]!;
      const buttons = g.querySelectorAll('button');
      const ref = `f${n++}`;
      const options: string[] = [];
      for (let j = 0; j < buttons.length; j++) {
        buttons[j]!.setAttribute('data-rozgar-ref', ref);
        buttons[j]!.setAttribute('data-rozgar-opt', String(j));
        options.push(clean(buttons[j]!.textContent));
      }
      const pressed = g.querySelector('[aria-pressed="true"]') !== null;
      out.push({
        ref,
        kind: 'yesno',
        label: questionLabel(g) || labelledBy(g),
        required: false,
        options,
        multiple: false,
        id: '',
        name: '',
        inputType: '',
        hasValue: pressed,
      });
    }
  }

  const seenGroups = new Set<string>();
  const controls = root.querySelectorAll('input, select, textarea');
  for (let i = 0; i < controls.length && out.length < cfg.max; i++) {
    const el = controls[i]!;
    if (skip(el) || el.hasAttribute('data-rozgar-ref')) continue;
    const t = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') ?? (t === 'input' ? 'text' : '')).toLowerCase();
    if (t === 'input' && ['hidden', 'submit', 'button', 'image', 'reset', 'search'].includes(type)) continue;
    // Helper inputs: react-select's hidden "required" proxy, Ashby's hidden toggle checkbox.
    if (type !== 'file' && el.getAttribute('aria-hidden') === 'true') continue;
    if (type !== 'file' && el.getAttribute('tabindex') === '-1' && !el.id && !el.getAttribute('name')) continue;
    const name = el.getAttribute('name') ?? '';
    if (t === 'input' && (type === 'radio' || type === 'checkbox')) {
      const sameName = name
        ? Array.prototype.filter.call(root.querySelectorAll(`input[type="${type}"]`), (x: DomElement) => x.getAttribute('name') === name && !skip(x)) as DomElement[]
        : [el];
      if (type === 'checkbox' && sameName.length <= 1) {
        out.push({
          ref: tag(el),
          kind: 'checkbox',
          label: singleLabel(el) || questionLabel(el),
          required: isRequired(el, labelFor(el)),
          options: [],
          multiple: false,
          id: el.id,
          name,
          inputType: type,
          hasValue: el.checked === true,
        });
        continue;
      }
      if (name && seenGroups.has(`${type}:${name}`)) continue;
      seenGroups.add(`${type}:${name}`);
      const ref = `f${n++}`;
      const options: string[] = [];
      sameName.forEach((x, j) => {
        x.setAttribute('data-rozgar-ref', ref);
        x.setAttribute('data-rozgar-opt', String(j));
        options.push(optionLabel(x));
      });
      out.push({
        ref,
        kind: type === 'radio' ? 'radio' : 'checkbox',
        label: groupLabel(el),
        required: sameName.some((x) => x.hasAttribute('required')),
        options,
        multiple: type === 'checkbox',
        id: '',
        name,
        inputType: type,
        hasValue: sameName.some((x) => x.checked === true),
      });
      continue;
    }
    const label = singleLabel(el);
    const lab = labelFor(el);
    const base = { label, required: isRequired(el, lab), id: el.id, name, inputType: type };
    if (t === 'select') {
      const opts = el.options ?? [];
      const options: string[] = [];
      for (let j = 0; j < opts.length; j++) options.push(clean(opts[j]!.text));
      out.push({ ...base, ref: tag(el), kind: 'select', options, multiple: el.multiple === true, hasValue: (el.value ?? '') !== '' });
    } else if (t === 'input' && type === 'file') {
      out.push({ ...base, ref: tag(el), kind: 'file', options: [], multiple: false, hasValue: (el.files?.length ?? 0) > 0 });
    } else if ((el.getAttribute('role') ?? '') === 'combobox') {
      const container = el.closest('.select__container, .select-shell, [class*="inputContainer"]');
      const shown = container?.querySelector('.select__single-value, .select__multi-value') ?? null;
      out.push({
        ...base,
        ref: tag(el),
        kind: 'combobox',
        options: [],
        multiple: false,
        hasValue: shown !== null || (el.value ?? '') !== '',
      });
    } else {
      out.push({
        ...base,
        ref: tag(el),
        kind: t === 'textarea' ? 'textarea' : 'text',
        options: [],
        multiple: false,
        hasValue: (el.value ?? '').trim() !== '',
      });
    }
  }
  return out;
}

export async function scanForm(page: Page, cfg: ScanConfig): Promise<ScannedField[]> {
  return page.evaluate(scanFormInPage, { ...cfg, max: MAX_FIELDS, labelMax: LABEL_MAX });
}

/** Selector for a scanned field (or one of its options). */
export function refSelector(ref: string, opt?: number): string {
  return opt === undefined ? `[data-rozgar-ref="${ref}"]` : `[data-rozgar-ref="${ref}"][data-rozgar-opt="${opt}"]`;
}
