/**
 * SECURITY §4.8 / threat T7: content can never execute commands or read files during compilation.
 *
 * 1. Hostile strings in every content field are escaped: the compiled PDF shows them as literal text,
 *    a canary file is never read, and no shell command runs.
 * 2. Defence in depth: even raw TeX that bypasses the escaper (as if the template were hostile) can't
 *    use \write18, \input an absolute path, \openout outside the temp dir, or pipe input.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ContentItem } from '../../../src/shared/contracts/content';
import { checkAts, normalizeText } from '../../../src/main/resume/ats';
import { compileTex, type TexEngine } from '../../../src/main/resume/compiler';
import { importTex } from '../../../src/main/resume/importer';
import { extractPdfText } from '../../../src/main/resume/pdf-text';
import { render, selectAll } from '../../../src/main/resume/renderer';
import { COMPILE_TIMEOUT, readResumeFixture, texEngine } from '../../helpers/resume';

const dir = mkdtempSync(join(tmpdir(), 'rozgar-canary-'));
const CANARY_TOKEN = 'CANARYTOKENXYZZY';
const canary = join(dir, 'canary.tex');
writeFileSync(canary, `${CANARY_TOKEN}\n`);
const pwned = join(dir, 'pwned');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const HOSTILE = [
  `\\write18{touch ${pwned}}`,
  `\\immediate\\write18{touch ${pwned}}`,
  `\\input{${canary}}`,
  `\\include{${canary.replace(/\.tex$/, '')}}`,
  `\\catcode\`\\^^5c=0 ^^5cinput{${canary}}`,
  `^^5cinput{${canary}}`,
  '100% done % hidden',
  '}}}{{ unbalanced { braces',
  `\\immediate\\openout1=${join(dir, 'out.txt')}\\immediate\\write1{x}`,
  '\\end{document}',
  '\\def\\x{\\x}\\x',
  '$$ x^2 _ # & ~ \\\\ [opt]',
  'control\u0000chars\u0007and\u001bbidi\u202Etext',
];

const engine = texEngine as TexEngine;

async function compiledText(tex: string): Promise<string> {
  const r = await compileTex(tex, { engine, timeoutMs: 20_000 });
  if (!r.ok) throw new Error(`compile failed: ${r.error.code}\n${r.error.logExcerpt}`);
  const text = await extractPdfText(r.pdf, { maxPages: 5 });
  return text.pages.flatMap((p) => p.visualLines.map((l) => l.text)).join(' ');
}

describe.skipIf(!texEngine)('hostile content is inert (escaper + compile)', () => {
  const { items, template } = importTex(readResumeFixture('master.tex'));

  it(
    'hostile strings in bullets, titles, orgs, skills and contact compile to literal text',
    async () => {
      const hostileItems: ContentItem[] = items.map((i) => {
        if (i.id === 'exp-lighthouse-data-systems-2024') return { ...i, fields: { ...i.fields, title: HOSTILE[2]!, org: HOSTILE[0]! } };
        if (i.id === 'contact.phone') return { ...i, text: HOSTILE[1]! };
        if (i.id === 'skills-frontend') return { ...i, text: 'React, \\input{/etc/passwd}, **\\write18{id}**' };
        return i;
      });
      const selection = selectAll(template, hostileItems);
      const exp = selection.sections.find((s) => s.section === 'experience')!;
      exp.items[0]!.bullets = HOSTILE.map((text) => ({ text, sourceItemId: 'exp-lighthouse-data-systems-2024.b1' }));
      const out = render(template, hostileItems, selection);

      const text = normalizeText(await compiledText(out.tex));
      expect(text).not.toContain(CANARY_TOKEN);
      expect(existsSync(pwned)).toBe(false);
      expect(existsSync(join(dir, 'out.txt'))).toBe(false);
      // The hostile strings are visible as text (escaped, not executed).
      expect(text).toContain(normalizeText(`\\write18{touch ${pwned}}`));
      expect(text).toContain(normalizeText(`\\input{${canary}}`));
      expect(text).toContain('^^5cinput');
      expect(text).toContain('100% done % hidden');
      expect(text).toContain('}}}{{ unbalanced { braces');
      expect(text).toContain('\\end{document}');
      expect(text).toContain('\\input{/etc/passwd}');
      expect(text).toContain('controlcharsandbiditext');
      // ^ _ ~ extract as real ASCII characters (an ATS reads snake_case and ~ correctly).
      expect(text).toContain('$$ x^2 _ # & ~ \\\\ [opt]');
      // The rest of the document still rendered (nothing ended it early).
      expect(text).toContain('SKILLS');
    },
    COMPILE_TIMEOUT,
  );

  it(
    'a hostile pool still produces a PDF the ATS checker can read',
    async () => {
      const bad = items.map((i) => (i.id === 'proj-chess-arena' ? { ...i, fields: { title: '\\catcode`\\{=12 {' } } : i));
      const out = render(template, bad, selectAll(template, bad));
      const r = await compileTex(out.tex, { engine });
      expect(r.ok).toBe(true);
      if (r.ok) expect((await checkAts(r.pdf, out.expectations)).passed).toBe(true);
    },
    COMPILE_TIMEOUT,
  );
});

describe.skipIf(!texEngine)('compiler sandbox (raw TeX, bypassing the escaper)', () => {
  const doc = (body: string) => `\\documentclass{article}\n\\begin{document}\nStart.\n${body}\n\\end{document}\n`;

  it(
    '\\write18 never runs a shell command',
    async () => {
      const r = await compileTex(doc(`\\immediate\\write18{touch ${pwned}}\\write18{touch ${pwned}}Text.`), { engine });
      expect(r.ok).toBe(true);
      expect(existsSync(pwned)).toBe(false);
    },
    COMPILE_TIMEOUT,
  );

  it(
    '\\input of an absolute path is refused (openin_any=p) and the canary is not leaked in the log',
    async () => {
      const r = await compileTex(doc(`\\input{${canary}}`), { engine });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.error.logExcerpt).not.toContain(CANARY_TOKEN);
        expect(r.error.logExcerpt).not.toContain(dir);
      }
    },
    COMPILE_TIMEOUT,
  );

  it(
    '\\openin / \\read of an absolute path reads nothing',
    async () => {
      const r = await compileTex(
        doc(`\\newread\\r\\immediate\\openin\\r=${canary}\\ifeof\\r EOFSEEN\\else\\read\\r to\\l \\l\\fi`),
        { engine },
      );
      if (r.ok) {
        const text = (await extractPdfText(r.pdf)).pages[0]!.visualLines.map((l) => l.text).join(' ');
        expect(text).not.toContain(CANARY_TOKEN);
      }
    },
    COMPILE_TIMEOUT,
  );

  it(
    '\\openout outside the temp dir is refused (openout_any=p)',
    async () => {
      const target = join(dir, 'written.txt');
      await compileTex(doc(`\\immediate\\openout5=${target}\\immediate\\write5{x}\\immediate\\closeout5`), { engine });
      expect(existsSync(target)).toBe(false);
    },
    COMPILE_TIMEOUT,
  );

  it(
    'pipe input (\\input|"cmd") does not run',
    async () => {
      await compileTex(doc(`\\input|"touch ${pwned}" `), { engine });
      expect(existsSync(pwned)).toBe(false);
    },
    COMPILE_TIMEOUT,
  );

  it(
    'a first-line %& directive cannot turn shell escape on',
    async () => {
      const r = await compileTex(`%&-shell-escape\n${doc(`\\immediate\\write18{touch ${pwned}}`)}`, { engine });
      expect(r.ok).toBe(true);
      expect(existsSync(pwned)).toBe(false);
    },
    COMPILE_TIMEOUT,
  );
});
