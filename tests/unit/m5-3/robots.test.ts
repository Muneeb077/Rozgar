/** M5-3 robots.txt parser: groups, Allow/Disallow precedence, wildcards, the 100 KB cap, cache form. */
import { describe, expect, it } from 'vitest';
import { ALLOW_ALL_RULES, isPathAllowed, MAX_ROBOTS_BYTES, MAX_ROBOTS_RULES, parseRobotsTxt, toRuleSet } from '../../../src/main/watcher/robots';

const allowed = (txt: string, path: string) => isPathAllowed(parseRobotsTxt(txt), path);

describe('parseRobotsTxt', () => {
  it('respects Disallow for User-agent: *', () => {
    const txt = 'User-agent: *\nDisallow: /careers\n';
    expect(allowed(txt, '/careers')).toBe(false);
    expect(allowed(txt, '/careers/123?x=1')).toBe(false);
    expect(allowed(txt, '/about')).toBe(true);
  });

  it('uses the Rozgar group over *, case-insensitively', () => {
    const txt = 'User-agent: *\nDisallow: /\n\nUser-agent: ROZGAR\nAllow: /careers\nDisallow: /admin\n';
    expect(allowed(txt, '/careers')).toBe(true);
    expect(allowed(txt, '/admin')).toBe(false);
    expect(allowed(txt, '/other')).toBe(true);
  });

  it('a Rozgar-only Disallow applies; other bots groups are ignored', () => {
    expect(allowed('User-agent: Rozgar\nDisallow: /\n', '/jobs')).toBe(false);
    expect(allowed('User-agent: Googlebot\nDisallow: /\n', '/jobs')).toBe(true);
  });

  it('groups with several agents, comments and CRLF', () => {
    const txt = '# hello\r\nUser-agent: bingbot\r\nUser-agent: *   # all\r\nDisallow: /private # no\r\n';
    expect(allowed(txt, '/private/x')).toBe(false);
    expect(allowed(txt, '/public')).toBe(true);
  });

  it('longest match wins; Allow wins a tie; empty Disallow allows all', () => {
    const txt = 'User-agent: *\nDisallow: /jobs\nAllow: /jobs/open\nAllow: /x\nDisallow: /x\n';
    expect(allowed(txt, '/jobs/closed')).toBe(false);
    expect(allowed(txt, '/jobs/open/1')).toBe(true);
    expect(allowed(txt, '/x')).toBe(true);
    expect(allowed('User-agent: *\nDisallow:\n', '/anything')).toBe(true);
  });

  it('supports * and $', () => {
    const txt = 'User-agent: *\nDisallow: /*.pdf$\nDisallow: /*?sessionid=\n';
    expect(allowed(txt, '/files/a.pdf')).toBe(false);
    expect(allowed(txt, '/files/a.pdf?x')).toBe(true);
    expect(allowed(txt, '/careers?sessionid=1')).toBe(false);
    expect(allowed(txt, '/careers')).toBe(true);
  });

  it('no file / no rules allow everything; robots.txt itself is always allowed', () => {
    expect(isPathAllowed(ALLOW_ALL_RULES, '/careers')).toBe(true);
    expect(allowed('', '/careers')).toBe(true);
    expect(allowed('garbage\n\n:::\n', '/careers')).toBe(true);
    expect(allowed('User-agent: *\nDisallow: /\n', '/robots.txt')).toBe(true);
  });

  it('ignores everything past 100 KB and caps the rule count', () => {
    const pad = '#'.repeat(MAX_ROBOTS_BYTES);
    expect(allowed(`User-agent: *\n${pad}\nDisallow: /careers\n`, '/careers')).toBe(true);
    const many = 'User-agent: *\n' + Array.from({ length: MAX_ROBOTS_RULES + 50 }, (_, i) => `Disallow: /p${i}`).join('\n');
    expect(parseRobotsTxt(many).rules.length).toBe(MAX_ROBOTS_RULES);
  });

  it('is fast on hostile wildcard patterns', () => {
    const txt = 'User-agent: *\n' + Array.from({ length: 1000 }, () => `Disallow: /${'*a'.repeat(200)}$`).join('\n');
    const rules = parseRobotsTxt(txt);
    const t0 = performance.now();
    isPathAllowed(rules, '/' + 'a'.repeat(1999));
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe('toRuleSet (cache form)', () => {
  it('round-trips through JSON and rejects malformed values', () => {
    const rules = parseRobotsTxt('User-agent: *\nDisallow: /careers\nAllow: /careers/open\n');
    expect(toRuleSet(JSON.parse(JSON.stringify(rules)))).toEqual(rules);
    expect(toRuleSet({})).toBeNull();
    expect(toRuleSet({ v: 2, rules: [] })).toBeNull();
    expect(toRuleSet({ v: 1, rules: [['yes', '/x']] })).toBeNull();
    expect(toRuleSet(null)).toBeNull();
  });
});
