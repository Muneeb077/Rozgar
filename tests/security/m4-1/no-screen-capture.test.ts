/**
 * M4-1 deliverable 7 (user decision 2026-11-17): Rozgar never takes screenshots or screen
 * recordings. Static check over `src/`: no Playwright page / element screenshots, no Electron
 * `capturePage` / `desktopCapturer` / display-media handler, no browser screen-capture or recording
 * APIs. Comments are ignored, so the rule can be documented in code.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..', '..', '..', 'src');
const EXTS = new Set(['.ts', '.tsx', '.js', '.cjs', '.mjs', '.mts', '.cts', '.html']);

/** Screen-capture and screen-recording APIs (Playwright, Electron, web, macOS tools). */
export const FORBIDDEN_CAPTURE: readonly [string, RegExp][] = [
  ['Playwright screenshot', /\.screenshot\s*\(/],
  ['Playwright screenshot option', /\bscreenshot\s*:/],
  ['Playwright video recording', /\brecordVideo\b/],
  ['Playwright tracing (captures screenshots)', /\btracing\s*\.\s*start\b/],
  ['Electron capturePage', /\bcapturePage\b/],
  ['Electron desktopCapturer', /\bdesktopCapturer\b/],
  ['getDisplayMedia', /\bgetDisplayMedia\b/],
  ['setDisplayMediaRequestHandler', /\bsetDisplayMediaRequestHandler\b/],
  ['chromeMediaSource desktop/screen', /chromeMediaSource/],
  ['MediaRecorder', /\bMediaRecorder\b/],
  ['CDP screencast / screenshot', /Page\.(startScreencast|captureScreenshot)/],
  ['macOS screencapture', /\bscreencapture\b/],
  ['Screen Recording permission', /systemPreferences\s*\.\s*getMediaAccessStatus\s*\(\s*['"]screen['"]/],
  ['webContents.beginFrameSubscription', /\bbeginFrameSubscription\b/],
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return EXTS.has(extname(p)) ? [p] : [];
  });
}

/** Drops `//` and `/* *\/` comments (roughly; strings with `//` such as URLs stay intact). */
function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

export function captureFindings(code: string): string[] {
  const text = stripComments(code);
  return FORBIDDEN_CAPTURE.filter(([, re]) => re.test(text)).map(([name]) => name);
}

describe('no screen capture anywhere in src/', () => {
  it('src/ uses no screenshot or screen-recording API', () => {
    const all = files(SRC);
    expect(all.length).toBeGreaterThan(50);
    const hits = all.flatMap((f) => captureFindings(readFileSync(f, 'utf8')).map((n) => `${relative(SRC, f)}: ${n}`));
    expect(hits).toEqual([]);
  });

  it('the check itself catches each API (self-test)', () => {
    for (const snippet of [
      'await page.screenshot({ path })',
      'await locator.screenshot()',
      'win.webContents.capturePage()',
      "import { desktopCapturer } from 'electron'",
      'navigator.mediaDevices.getDisplayMedia({ video: true })',
      'session.defaultSession.setDisplayMediaRequestHandler(cb)',
      "{ mandatory: { chromeMediaSource: 'desktop' } }",
      'new MediaRecorder(stream)',
      "cdp.send('Page.captureScreenshot')",
      "execFile('/usr/sbin/screencapture', ['-x', out])",
      "systemPreferences.getMediaAccessStatus('screen')",
      'browser.newContext({ recordVideo: { dir } })',
      'await ctx.tracing.start({ screenshots: true })',
    ]) {
      expect(captureFindings(snippet), snippet).not.toEqual([]);
    }
    expect(captureFindings('// never call page.screenshot() here')).toEqual([]);
  });
});
