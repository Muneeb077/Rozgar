/**
 * Rozgar never sends email (SECURITY §4.7, WORKFLOW rule 6). Two checks:
 * 1. The raw text of every file under src/ (code and comments) never names a Gmail send method or
 *    endpoint, and the only Gmail API URLs are users.getProfile and users.drafts.create.
 * 2. The ESLint rule (eslint.config.js, NO_GMAIL_SEND) flags the usual spellings.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..', '..');
const SEND = /(messages|drafts)\s*['"`]?\s*[./:+,[\]\s'"`]*\s*['"`]?send\b/i;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|js|mjs|cjs|json|html)$/.test(name) ? [p] : [];
  });
}

describe('no Gmail send anywhere in src/', () => {
  const all = files(join(root, 'src'));

  it('scans a real tree', () => {
    expect(all.length).toBeGreaterThan(50);
    expect(all.some((f) => f.endsWith(join('gmail', 'service.ts')))).toBe(true);
  });

  it('no file mentions messages.send / drafts.send (any separator, any case)', () => {
    const hits = all.filter((f) => SEND.test(readFileSync(f, 'utf8'))).map((f) => relative(root, f));
    expect(hits).toEqual([]);
  });

  it('the pattern catches the forms it must', () => {
    for (const s of [
      'users.messages.send',
      'users.drafts.send',
      '/gmail/v1/users/me/messages/send',
      '/upload/gmail/v1/users/me/drafts/send',
      "'drafts' + '/send'",
      'drafts["send"]',
      'Messages.Send',
      'drafts:send',
    ]) {
      expect(SEND.test(s), s).toBe(true);
    }
    expect(SEND.test('users.drafts.create')).toBe(false);
  });

  it('the Gmail module calls only users.getProfile and users.drafts.create', () => {
    const urls = new Set<string>();
    for (const f of all) {
      for (const m of readFileSync(f, 'utf8').matchAll(/gmail\.googleapis\.com[^'"`\s)]*/g)) urls.add(m[0]);
    }
    expect([...urls].sort()).toEqual(['gmail.googleapis.com', 'gmail.googleapis.com/gmail/v1/users/me']);
    const service = readFileSync(join(root, 'src', 'main', 'gmail', 'service.ts'), 'utf8');
    const endpoints = [...service.matchAll(/\$\{GMAIL_API\}(\/[^`]*)`/g)].map((m) => m[1]);
    expect(endpoints.sort()).toEqual(['/drafts', '/profile']);
    // No upload endpoint (uploadType=…), no batch endpoint.
    expect(all.some((f) => /upload\/gmail|batch\/gmail/.test(readFileSync(f, 'utf8')))).toBe(false);
  });
});

describe('ESLint NO_GMAIL_SEND rule', () => {
  // With CI=true, typescript-eslint infers "single run" mode and the first lintText() on an existing
  // file lints that file's on-disk text instead of the given code (seen on GitHub Actions). Force
  // normal mode so every case lints the snippet it names.
  process.env['TSESTREE_SINGLE_RUN'] = 'false';
  const eslint = new ESLint({ cwd: root });
  // Lint as an existing src file so the type-aware config applies.
  const filePath = join(root, 'src', 'main', 'gmail', 'errors.ts');

  it.each([
    "export const u = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';",
    'export const u = `https://gmail.googleapis.com/gmail/v1/users/me/drafts/send`;',
    "export const m = 'users.messages.send';",
    'declare const gmail: { users: { drafts: { send(): void } } };\nexport const f = () => gmail.users.drafts.send();',
    'declare const messages: { send(): void };\nexport const f = () => messages.send();',
  ])('flags %s', async (code) => {
    const [result] = await eslint.lintText(code, { filePath });
    const msgs = result!.messages.filter((m) => m.ruleId === 'no-restricted-syntax');
    expect(msgs.length, JSON.stringify(result!.messages)).toBeGreaterThan(0);
    expect(msgs[0]!.message).toContain('never sends email');
  }, 30_000);

  it('allows drafts.create', async () => {
    const [result] = await eslint.lintText("export const u = 'https://gmail.googleapis.com/gmail/v1/users/me/drafts';\n", { filePath });
    expect(result!.messages.filter((m) => m.ruleId === 'no-restricted-syntax')).toEqual([]);
  }, 30_000);
});
