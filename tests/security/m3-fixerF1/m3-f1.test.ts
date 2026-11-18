/**
 * M3 fixer F1 (round 1): regression tests beyond Tester B's own (tests/security/m3-testerB) for
 * B3-B01 (more invisible characters), B3-B03 (symlink / directory / oversize pending file), B3-B04
 * (compiled PDF keeps a leading `*` / `[`; the letter ATS check catches a lost one) and B3-B05
 * (export gate: reason, cancel message, nothing written). Synthetic data only, no network.
 */
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNoticeStore, PENDING_NOTICES_FILE } from '../../../src/main/app-notices';
import type { HandlerContext } from '../../../src/main/ipc/router';
import { createReauthGate, REAUTH_EXPORT_DENIED_MESSAGE, REAUTH_GATED_CHANNELS, REAUTH_REASONS, reauthHandlers } from '../../../src/main/reauth';
import { checkLetterAts, evaluateLetter } from '../../../src/main/resume/ats';
import { compileTex } from '../../../src/main/resume/compiler';
import { importTex, renderLetter } from '../../../src/main/resume';
import { normalizeQuestions, parseGreenhouseQuestions } from '../../../src/main/sources/questions';
import { cleanText } from '../../../src/main/sources/questions/normalize';
import { classifyQuestion } from '../../../src/main/tailoring/answers';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { COMPILE_TIMEOUT, readResumeFixture, texEngine } from '../../helpers/resume';
import { tempDir } from '../../helpers/security-core';

describe('B3-B01: every invisible character is removed (never a space) before classification', () => {
  const INVISIBLES = ['­', '​', '‌', '‍', '⁠', '﻿', '‮', '⁦', '⁩', '‎', '؜', '᠎', '️', '͏', '\u{E0041}'];
  const WORDS: [string, string][] = [
    ['gender', 'Describe your gen#der identity.'],
    ['salary', 'Describe your sal#ary expectations.'],
    ['citizenship', 'Tell us about your citi#zenship.'],
    ['ethnicity', 'Describe your eth#nicity.'],
    ['disability', 'Describe your disa#bility, if any.'],
    ['religion', 'Tell us about your reli#gion.'],
  ];

  it('cleanText removes format / default-ignorable characters and keeps control characters as word breaks', () => {
    for (const ch of INVISIBLES) expect(cleanText(`gen${ch}der`, 100), JSON.stringify(ch)).toBe('gender');
    expect(cleanText('line\none\ttwo three', 100)).toBe('line one two three');
  });

  it('a captured question with any invisible character inside a sensitive word is never an AI draft', () => {
    for (const ch of INVISIBLES) {
      for (const [, tpl] of WORDS) {
        const label = tpl.replace('#', ch);
        const [q] = normalizeQuestions(parseGreenhouseQuestions({ questions: [{ label, required: false, fields: [{ name: 'question_1', type: 'textarea', values: [] }] }] }));
        expect(q, label).toBeDefined();
        expect(classifyQuestion(q!.label), JSON.stringify(label)).not.toBeNull();
        // The classifier also removes them itself (fill-time labels never pass through capture).
        expect(classifyQuestion(label), JSON.stringify(label)).not.toBeNull();
      }
    }
  });

  it('captured options lose the invisible characters too (an option is matched as written)', () => {
    const [q] = normalizeQuestions(
      parseGreenhouseQuestions({ questions: [{ label: 'Gender', required: false, fields: [{ name: 'q', type: 'multi_value_single_select', values: [{ label: 'Pre­fer not to say', value: 1 }] }] }] }),
    );
    expect(q?.options).toEqual(['Prefer not to say']);
  });
});

describe('B3-B03: only a small regular pending-notices.json is read', () => {
  let t: TestDb;
  let dir: { dir: string; cleanup(): void };
  beforeEach(async () => {
    t = await openTestDb('rozgar-m3f1-');
    dir = tempDir('rozgar-m3f1-ud-');
  });
  afterEach(() => {
    t.cleanup();
    dir.cleanup();
  });
  const good = JSON.stringify({ notices: [{ id: 'gmail_not_revoked', kind: 'gmail_not_revoked', message: 'Remove Rozgar in your Google Account.', at: '2026-11-17T00:00:00.000Z' }] });

  it('a symlink (to /dev/zero, or to a valid file) is not followed and is removed', () => {
    const store = createNoticeStore({ orm: t.db.orm, userData: dir.dir });
    const file = join(dir.dir, PENDING_NOTICES_FILE);
    const target = join(dir.dir, 'elsewhere.json');
    writeFileSync(target, good);
    for (const to of ['/dev/zero', target]) {
      symlinkSync(to, file);
      const t0 = Date.now();
      expect(store.importPending()).toBe(0);
      expect(Date.now() - t0).toBeLessThan(500);
      expect(existsSync(file)).toBe(false);
    }
    expect(existsSync(target)).toBe(true); // the link's target is never touched
    expect(store.list()).toEqual([]);
  });

  it('a directory at the path is moved aside; an oversized file is not read and removed; a valid file still imports', () => {
    const store = createNoticeStore({ orm: t.db.orm, userData: dir.dir });
    const file = join(dir.dir, PENDING_NOTICES_FILE);
    mkdirSync(file);
    expect(store.importPending()).toBe(0);
    expect(existsSync(file)).toBe(false);
    writeFileSync(file, ' '.repeat(64 * 1024 + 1) + good);
    expect(store.importPending()).toBe(0);
    expect(existsSync(file)).toBe(false);
    writeFileSync(file, good);
    expect(store.importPending()).toBe(1);
    expect(existsSync(file)).toBe(false);
    expect(store.importPending()).toBe(0); // nothing there: nothing happens
  });
});

describe('B3-B04: a letter line starting with "*" or "[" keeps it', () => {
  const master = readResumeFixture('master.tex');
  const { items, template } = importTex(master);
  const LETTER = [
    'Dear Team,',
    'I am writing to apply for the Software Developer position. Over the last two years I have built and shipped web applications end to end.',
    'What I bring:\n* React dashboards\n[x] Playwright tests\n*Star at start',
    'Sincerely,\nJordan',
  ].join('\n\n');

  it('every line break is `\\\\{}` (nothing after it can be read as the star or an optional argument)', () => {
    const r = renderLetter(template, items, LETTER, { date: '' });
    const body = r.tex.slice(r.tex.indexOf('\\exhyphenpenalty=10000\n'));
    expect(body).not.toMatch(/\\\\\n/);
    expect(r.tex).toContain('What I bring:\\\\{}\n* React dashboards\\\\{}\n{[}x{]} Playwright tests\\\\{}\n*Star at start');
  });

  it('the letter ATS check fails when a leading "*" or "[" is missing from the extracted text', () => {
    const page = (lines: string[]) => ({
      pageCount: 1,
      pages: [
        {
          streamLines: lines.map((text, i) => ({ page: 1, y: 700 - i * 14, x: 72, text, height: 10 })),
          visualLines: lines.map((text, i) => ({ page: 1, y: 700 - i * 14, x: 72, text, height: 10 })),
          fonts: ['ABCDEF+CMR10'],
          imageCount: 0,
        },
      ],
    });
    const contact = { name: 'Jordan Testperson', email: 'jordan@example.com', phone: '(416) 555-0100', location: 'Toronto, ON' };
    const header = ['Jordan Testperson', 'jordan@example.com | (416) 555-0100 | Toronto, ON'];
    const long = 'I built a React dashboard used by 40 analysts and cut page load time by 35 percent in one quarter of work.';
    const expectations = { contact, paragraphs: [long, 'What I bring: * React dashboards [x] tests'] };
    const ok = evaluateLetter(page([...header, long, 'What I bring:', '* React dashboards', '[x] tests']), expectations);
    expect(ok.checks.find((c) => c.name === 'letter_text')?.passed).toBe(true);
    const lostStar = evaluateLetter(page([...header, long, 'What I bring:', 'React dashboards', '[x] tests']), expectations);
    expect(lostStar.checks.find((c) => c.name === 'letter_text')?.passed).toBe(false);
    const lostBracket = evaluateLetter(page([...header, long, 'What I bring:', '* React dashboards', 'x] tests']), expectations);
    expect(lostBracket.checks.find((c) => c.name === 'letter_text')?.passed).toBe(false);
  });

  it.skipIf(!texEngine)(
    'compiled with pdflatex, the PDF text keeps the "*" and "[" lines and passes the letter ATS check',
    async () => {
      const r = renderLetter(template, items, LETTER, { date: 'November 17, 2026' });
      const compiled = await compileTex(r.tex, { engine: texEngine! });
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) return;
      const report = await checkLetterAts(compiled.pdf, r.expectations);
      expect(report.checks.find((c) => c.name === 'letter_text')).toMatchObject({ passed: true });
    },
    COMPILE_TIMEOUT,
  );
});

describe('B3-B05: data.export asks for Touch ID / the password first', () => {
  const SENDER = { id: 1 } as unknown as HandlerContext['event']['sender'];
  const ctx = { event: { sender: SENDER } } as unknown as HandlerContext;

  it('is gated, with its own reason; a cancel never runs the export and says nothing was exported', async () => {
    expect(REAUTH_GATED_CHANNELS).toContain('data.export');
    expect(REAUTH_REASONS['data.export']).toBe('export your data including encrypted profile fields');
    const answers = [false, true];
    const prompt = vi.fn(() => Promise.resolve(answers.shift() ?? false));
    const gate = createReauthGate({ prompt });
    const exportFn = vi.fn(() => Promise.resolve({ path: '/x/Rozgar export.zip' }));
    const view = reauthHandlers({ 'data.export': exportFn }, gate, { secretConfigured: () => false });
    const handler = view['data.export'] as unknown as (input: unknown, c: HandlerContext) => Promise<unknown>;
    await expect(handler(undefined, ctx)).rejects.toThrow(REAUTH_EXPORT_DENIED_MESSAGE);
    expect(exportFn).not.toHaveBeenCalled();
    expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ action: 'data.export', reason: REAUTH_REASONS['data.export'] }));
    await expect(handler(undefined, ctx)).resolves.toEqual({ path: '/x/Rozgar export.zip' });
    expect(exportFn).toHaveBeenCalledTimes(1);
  });

  it('approving an export never pre-approves a wipe (grace is per action)', async () => {
    const prompt = vi.fn((_r: { action: string }) => Promise.resolve(true));
    const gate = createReauthGate({ prompt });
    await gate.require('data.export', SENDER);
    await gate.require('data.wipe', SENDER);
    expect(prompt.mock.calls.map((c) => c[0].action)).toEqual(['data.export', 'data.wipe']);
  });
});
