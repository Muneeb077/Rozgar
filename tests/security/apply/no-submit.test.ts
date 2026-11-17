/**
 * Stop-before-submit, mechanism (b) (SECURITY §4.6, WORKFLOW rule 6): a static scan of every file in
 * src/main/apply/. Only `guard.ts` may call Playwright's click; nothing may press Enter, submit a
 * form, dispatch synthetic clicks/submits, use `force`, or select submit controls — except the
 * selector-health anchors named "submit button" in `adapters.ts`, which are only counted.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '../../../src/main/apply/adapters';
import { SUBMIT_WORDS } from '../../../src/main/apply/guard';

const root = join(import.meta.dirname, '..', '..', '..');
const applyDir = join(root, 'src', 'main', 'apply');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|js|mjs|cjs)$/.test(name) ? [p] : [];
  });
}

/** Source without comments, so the doc comments describing the rule don't trip it. */
function code(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

const all = files(applyDir);
const name = (f: string) => relative(applyDir, f);

/** Forbidden everywhere in src/main/apply (guard.ts included, except where noted). */
const FORBIDDEN: { what: string; re: RegExp; allowIn?: string[] }[] = [
  { what: 'a click/dblclick/tap call', re: /\.(click|dblclick|tap)\s*\(/, allowIn: ['guard.ts'] },
  { what: 'mouse/touchscreen input', re: /\.(mouse|touchscreen)\s*\./ },
  { what: 'check()/uncheck()/setChecked()', re: /\.(check|uncheck|setChecked)\s*\(/ },
  { what: 'pressing Enter / Return / Space', re: /\b(press|type|pressSequentially|down|up|insertText)\s*\(\s*['"`][^'"`]*\b(Enter|Return|NumpadEnter|Space)\b/i },
  { what: 'keyboard.press', re: /\.keyboard\s*\.\s*(press|down|type)/ },
  { what: 'form submission', re: /\b(requestSubmit|\.submit\s*\()/ },
  { what: 'dispatching click/submit events', re: /dispatchEvent\s*\(\s*['"`]?(click|submit|mousedown|mouseup|pointerdown|pointerup|keydown)/i },
  { what: 'new MouseEvent / SubmitEvent', re: /new\s+(MouseEvent|PointerEvent|SubmitEvent|KeyboardEvent)\b/ },
  { what: 'force: true', re: /force\s*:\s*true/ },
  { what: 'getByRole(button) / getByText selectors', re: /getBy(Role|Text|Label|Title)\s*\(/ },
  { what: 'evaluate with a string (page-side eval)', re: /\.(evaluate|evaluateHandle|addInitScript|addScriptTag)\s*\(\s*['"`]/ },
];

/** Submit-like selectors may only appear in adapters.ts health anchors (and guard.ts's own lists). */
const SUBMIT_SELECTOR = /\[\s*type\s*=\s*\\?["']?(submit|image)|(^|['"`\s>+~,(])[#.][\w-]*(submit|apply)|(submit|apply)[\w-]*button|button\s*:\s*has-text|:has-text\(\s*\\?["']?(submit|apply|send)/i;

describe('stop-before-submit: static scan of src/main/apply', () => {
  it('scans the real filler tree', () => {
    for (const f of ['guard.ts', 'fill.ts', 'adapters.ts', 'scan.ts', 'service.ts', 'confirmation.ts', 'browser.ts']) {
      expect(all.map(name)).toContain(f);
    }
  });

  for (const rule of FORBIDDEN) {
    it(`no ${rule.what}`, () => {
      const hits = all.filter((f) => !(rule.allowIn ?? []).includes(name(f)) && rule.re.test(code(f))).map(name);
      expect(hits).toEqual([]);
    });
  }

  it('guard.ts has exactly one click() call, inside safeClick, after the verdict check', () => {
    const src = code(join(applyDir, 'guard.ts'));
    const clicks = src.match(/\.click\s*\(/g) ?? [];
    expect(clicks).toHaveLength(1);
    const fn = /export async function safeClick[\s\S]*?\n}/.exec(src)?.[0] ?? '';
    expect(fn).toMatch(/if \(!verdict\.ok\) throw new SubmitGuardError/);
    expect(fn.indexOf('throw new SubmitGuardError')).toBeLessThan(fn.indexOf('.click('));
    expect(fn).not.toMatch(/force/);
  });

  it('submit-like selectors appear only as "submit button" health anchors in adapters.ts', () => {
    for (const f of all) {
      if (['guard.ts', 'adapters.ts'].includes(name(f))) continue;
      const lines = code(f).split('\n').filter((l) => SUBMIT_SELECTOR.test(l) && /['"`]/.test(l));
      expect(lines, name(f)).toEqual([]);
    }
    const adapterLines = code(join(applyDir, 'adapters.ts'))
      .split('\n')
      .filter((l) => /type="submit"|btn-submit|submit-button/i.test(l));
    expect(adapterLines.length).toBe(3);
    for (const l of adapterLines) expect(l).toMatch(/name: 'submit button', selector:/);
  });

  it('health anchors for submit buttons are never used as fill targets', () => {
    for (const a of Object.values(ADAPTERS)) {
      const submitAnchors = a.health.filter((h) => h.name === 'submit button').map((h) => h.selector);
      expect(submitAnchors).toHaveLength(1);
      const targets = [a.resumeInput, a.coverLetter.file, a.coverLetter.reveal, a.coverLetter.textarea, ...a.reservedSelectors].filter(
        (x): x is string => x !== null,
      );
      for (const t of targets) expect(SUBMIT_SELECTOR.test(t), `${a.id}: ${t}`).toBe(false);
      for (const s of submitAnchors) expect(targets).not.toContain(s);
    }
  });

  it('the guard word list covers submit, apply and send', () => {
    for (const w of ['submit', 'apply', 'send']) expect(SUBMIT_WORDS).toContain(w);
  });

  it('the selector pattern catches submit selectors but not user-facing text', () => {
    for (const sel of ['button[type="submit"]', "input[type='submit']", '#btn-submit', '.ashby-application-form-submit-button', '.apply-button', 'button:has-text("Submit")']) {
      expect(SUBMIT_SELECTOR.test(sel), sel).toBe(true);
    }
    expect(SUBMIT_SELECTOR.test('Review the form, then click Submit yourself.')).toBe(false);
  });

  it('the scan catches the forms it must', () => {
    const samples = [
      "await page.locator('button').click()",
      "page.keyboard.press('Enter')",
      "await input.press('Enter')",
      'form.requestSubmit()',
      "el.dispatchEvent(new MouseEvent('click'))",
      "loc.click({ force: true })",
      "page.getByRole('button', { name: 'Submit' })",
      'await box.check()',
      "page.evaluate('document.forms[0].submit()')",
    ];
    for (const s of samples) expect(FORBIDDEN.some((r) => r.re.test(s)), s).toBe(true);
  });
});
