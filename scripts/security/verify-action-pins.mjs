#!/usr/bin/env node
/**
 * Checks that every `uses: owner/repo@<sha> # <tag>` in .github/workflows/*.yml points at the commit
 * that tag names, with `git ls-remote` (NETWORK: github.com). Never run by tests or agents; for the
 * person who reviews or bumps the pins.
 *
 *   node scripts/security/verify-action-pins.mjs
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const dir = path.resolve(import.meta.dirname, '..', '..', '.github', 'workflows');
const USES = /uses:\s*([\w.-]+\/[\w.-]+)(?:\/[\w./-]+)?@([0-9a-f]{40})\s*#\s*(\S+)/g;
let bad = 0;
const seen = new Set();
for (const f of readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))) {
  for (const [, repo, sha, tag] of readFileSync(path.join(dir, f), 'utf8').matchAll(USES)) {
    const key = `${repo}@${sha}#${tag}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const out = execFileSync('git', ['ls-remote', `https://github.com/${repo}.git`, `refs/tags/${tag}`, `refs/tags/${tag}^{}`], { encoding: 'utf8' });
    const shas = out.split('\n').filter(Boolean).map((l) => l.split('\t'));
    // An annotated tag lists the tag object and, with ^{}, the commit: the commit is what `uses` needs.
    const commit = (shas.find(([, ref]) => ref.endsWith('^{}')) ?? shas[0])?.[0];
    const ok = commit === sha;
    if (!ok) bad++;
    console.log(`${ok ? 'ok      ' : 'MISMATCH'} ${repo} ${tag}: pinned ${sha}, tag is ${commit ?? 'missing'}`);
  }
}
process.exitCode = bad === 0 ? 0 : 1;
