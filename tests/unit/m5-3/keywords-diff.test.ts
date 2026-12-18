/** M5-3 keyword matching (incl. "IT" vs "it"), the line diff and alert-line merging. */
import { describe, expect, it } from 'vitest';
import { addedLines, ALERT_MERGE_WINDOW_MS, linesHash, mergeAlertLines, techLines, withinMergeWindow } from '../../../src/main/watcher/diff';
import { createTechMatcher, TECH_KEYWORDS } from '../../../src/main/watcher/keywords';

const m = createTechMatcher();

describe('tech keywords', () => {
  it('matches the card list, whole words, case-insensitively', () => {
    for (const line of [
      'Senior Software Engineer',
      'backend developer',
      'Programmer Analyst',
      'DevOps Specialist',
      'SRE II',
      'Data Scientist',
      'data engineer (contract)',
      'Data Analyst',
      'Machine Learning Lead',
      'ML Ops',
      'AI Researcher',
      'Cloud Administrator',
      'QA Tester',
      'Test Automation Specialist',
      'Full-Stack Developer',
      'Fullstack wizard',
      'full stack lead',
      'Front-end lead',
      'Backend Lead',
      'Mobile Lead',
      'iOS Lead',
      'Android Lead',
      'Security Analyst',
      'IT Coordinator',
      'Sysadmin',
      'Solutions Architect',
      'Product Manager',
      'product owner',
      'UX/UI Designer',
      'Database Administrator',
      'Network Technician',
      'Embedded Systems Lead',
      'Firmware Lead',
      'Développeur logiciel',
    ]) {
      expect(m.isTechLine(line), line).toBe(true);
    }
  });

  it('never matches inside a longer word', () => {
    for (const line of ['Item list', 'Email us', 'Repository manager', 'Engineered wood sales', 'Cloudy weather today', 'Aidan Smith', 'Mobilehome sales', 'Unsecured loans']) {
      expect(m.isTechLine(line), line).toBe(false);
    }
  });

  it('"IT" counts only in upper case, and not in an all-caps sentence', () => {
    expect(m.isTechLine('IT Support Analyst')).toBe(true);
    expect(m.isTechLine('Director of IT')).toBe(true);
    expect(m.isTechLine('it is a great place to work')).toBe(false);
    expect(m.isTechLine('Make it count')).toBe(false);
    expect(m.isTechLine('It pays well')).toBe(false);
    expect(m.isTechLine('IT IS EASY TO APPLY')).toBe(false);
    // "AI" too: French "j'ai" is not artificial intelligence.
    expect(m.isTechLine("J'ai hâte de vous rencontrer")).toBe(false);
  });

  it('noise lines never count', () => {
    for (const line of ['Software cookie settings', '© 2026 Acme Software', 'Developer privacy notice', 'Subscribe to our engineering newsletter']) {
      expect(m.isTechLine(line), line).toBe(false);
    }
  });

  it('extra keywords are whole words, case-insensitive, regex characters literal', () => {
    const x = createTechMatcher(['Salesforce', 'C++', 'site ops', 'a|b']);
    expect(x.isTechLine('Salesforce Admin')).toBe(true);
    expect(x.isTechLine('Senior C++ Lead')).toBe(true);
    expect(x.isTechLine('Site-Ops Lead')).toBe(true);
    expect(x.isTechLine('salesforces')).toBe(false);
    expect(x.isTechLine('a')).toBe(false);
    expect(x.isTechLine('b lead')).toBe(false);
  });

  it('the keyword list is data', () => {
    expect(TECH_KEYWORDS.length).toBeGreaterThan(30);
    expect(Object.isFrozen(TECH_KEYWORDS)).toBe(true);
  });
});

describe('diff', () => {
  it('added = new - old, in page order', () => {
    expect(addedLines(['a', 'b'], ['c', 'a', 'd', 'b'])).toEqual(['c', 'd']);
    expect(addedLines(['a'], ['a'])).toEqual([]);
  });

  it('techLines keeps only tech mentions', () => {
    expect(techLines(['Software Developer', 'Payroll Clerk', 'IT Analyst'], m)).toEqual(['Software Developer', 'IT Analyst']);
  });

  it('hash is stable and order-sensitive', () => {
    expect(linesHash(['a', 'b'])).toBe(linesHash(['a', 'b']));
    expect(linesHash(['a', 'b'])).not.toBe(linesHash(['b', 'a']));
  });

  it('mergeAlertLines: newest first, deduped, ≤ 10 lines of ≤ 200 chars', () => {
    expect(mergeAlertLines(['c', 'a'], ['a', 'b'])).toEqual(['c', 'a', 'b']);
    const merged = mergeAlertLines(Array.from({ length: 8 }, (_, i) => `new ${i}`), Array.from({ length: 8 }, (_, i) => `old ${i}`));
    expect(merged).toHaveLength(10);
    expect(merged[0]).toBe('new 0');
    expect(merged[9]).toBe('old 1');
    const long = mergeAlertLines(['x'.repeat(500)]);
    expect(long[0]!.length).toBe(200);
  });

  it('merge window is 24 h', () => {
    const now = new Date('2026-12-08T12:00:00Z');
    expect(withinMergeWindow(new Date(now.getTime() - ALERT_MERGE_WINDOW_MS + 1000).toISOString(), now)).toBe(true);
    expect(withinMergeWindow(new Date(now.getTime() - ALERT_MERGE_WINDOW_MS).toISOString(), now)).toBe(false);
    expect(withinMergeWindow('garbage', now)).toBe(false);
  });
});
