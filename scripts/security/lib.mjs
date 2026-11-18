/**
 * Pure helpers for `npm run security:scan` (Electronegativity) and `npm run security:audit`
 * (`npm audit`), kept free of I/O so tests/security/m4-3 can exercise them (SECURITY §5, M4-3).
 */

/** Hosts Electronegativity 1.10.3 contacts on its own; the scan runs them through the net guard, which refuses them. */
export const SCANNER_PHONE_HOME_HOSTS = ['electronegativity-i18n.s3.us-west-2.amazonaws.com'];

/** `YYYY-MM-DD` (UTC) of `now`. */
export const isoDay = (now) => now.toISOString().slice(0, 10);

/**
 * Validates an allowlist file's parsed JSON: `{ entries: [...] }`, each entry with the `required`
 * string fields and a reason of at least 20 characters. Returns the list of problems (empty = ok).
 */
export function validateAllowlist(json, required) {
  const problems = [];
  if (!json || typeof json !== 'object' || !Array.isArray(json.entries)) return ['allowlist must be an object with an "entries" array'];
  json.entries.forEach((e, i) => {
    for (const k of [...required, 'reason']) {
      if (typeof e?.[k] !== 'string' || e[k].trim() === '') problems.push(`entry ${i}: "${k}" is missing`);
    }
    if (typeof e?.reason === 'string' && e.reason.trim().length < 20) problems.push(`entry ${i}: the reason is too short to be a review`);
  });
  return problems;
}

// --- Electronegativity -------------------------------------------------------------------------

/**
 * Splits scan findings into allowlisted and new ones. An entry matches a finding when `check`, `target`
 * and `file` are equal and the finding's source line contains `match`. Each entry is **counted**
 * (B4-B02): it covers at most `count` findings (default 1), in scan order; any further finding of the
 * same shape is new, so a reviewed line never covers an unreviewed copy of it elsewhere in the file
 * (in the `out` target all of main is the one file `main/index.js`). An entry that covers fewer than
 * `count` findings is returned as `stale` with its `found` count (a fixed or moved finding must leave
 * or update the allowlist, so it stays reviewed). Each finding: `{ target, check, file, line, code }`.
 */
export function applyScanAllowlist(findings, entries) {
  const usedBy = entries.map(() => 0);
  const limit = (e) => (Number.isInteger(e.count) && e.count > 0 ? e.count : 1);
  const allowed = [];
  const fresh = [];
  for (const f of findings) {
    const i = entries.findIndex(
      (e, j) => usedBy[j] < limit(e) && e.check === f.check && e.target === f.target && e.file === f.file && String(f.code ?? '').includes(e.match),
    );
    if (i === -1) fresh.push(f);
    else {
      usedBy[i] += 1;
      allowed.push({ ...f, reason: entries[i].reason });
    }
  }
  const stale = entries.flatMap((e, i) => (usedBy[i] < limit(e) ? [{ ...e, found: usedBy[i] }] : []));
  return { allowed, fresh, stale };
}

/**
 * Checks for `security/electronegativity-allow.json` on top of `validateAllowlist`: every entry
 * states its `count` (a positive integer), its target is `src` or `out`, and no two entries share
 * check + target + file + match (one counted entry per reviewed shape). Returns the problems.
 */
export function validateScanAllowlist(json) {
  const problems = validateAllowlist(json, ['check', 'target', 'file', 'match']);
  if (!Array.isArray(json?.entries)) return problems;
  const seen = new Set();
  json.entries.forEach((e, i) => {
    if (!Number.isInteger(e?.count) || e.count < 1) problems.push(`entry ${i}: "count" must be a positive integer (the number of findings it covers)`);
    if (e?.target !== 'src' && e?.target !== 'out') problems.push(`entry ${i}: "target" must be "src" or "out"`);
    const key = `${e?.check}|${e?.target}|${e?.file}|${e?.match}`;
    if (seen.has(key)) problems.push(`entry ${i}: duplicates another entry (merge them into one counted entry)`);
    seen.add(key);
  });
  return problems;
}

/** Net-guard records (JSONL objects) that are not the scanner's own, known phone-home. */
export function unexpectedNetAttempts(records) {
  return records.filter((r) => !SCANNER_PHONE_HOME_HOSTS.some((h) => String(r.target).startsWith(`${h}:`) || String(r.target) === h));
}

// --- npm audit -----------------------------------------------------------------------------------

const RANK = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };

/**
 * The advisories in an `npm audit --json` report (v2 format): one row per (advisory, package), with
 * the GHSA id taken from the advisory URL. Packages whose `via` lists only other packages are not
 * advisories themselves and are skipped (their root advisory is listed under its own package).
 */
export function auditAdvisories(report) {
  const out = [];
  for (const [name, v] of Object.entries(report?.vulnerabilities ?? {})) {
    for (const via of v.via ?? []) {
      if (typeof via !== 'object' || via === null) continue;
      const id = String(via.url ?? '').split('/').pop() || String(via.source);
      out.push({ id, package: name, severity: via.severity ?? v.severity, title: String(via.title ?? ''), range: String(via.range ?? ''), nodes: v.nodes ?? [] });
    }
  }
  return out.sort((a, b) => (a.id + a.package).localeCompare(b.id + b.package));
}

/**
 * Gate decision for a set of advisories against the allowlist at `today` (`YYYY-MM-DD`).
 * An entry `{ id, package?, reason, expires }` covers an advisory with that id (and that package, when
 * given) until and including `expires`. Returns the advisories at or above `level` that are not
 * covered (`blocking`), the covered ones, and expired entries (which fail the gate on their own).
 */
export function evaluateAudit(advisories, entries, { level = 'moderate', today }) {
  const min = RANK[level];
  const expired = entries.filter((e) => !/^\d{4}-\d{2}-\d{2}$/.test(String(e.expires)) || e.expires < today);
  const live = entries.filter((e) => !expired.includes(e));
  const covered = [];
  const blocking = [];
  for (const a of advisories) {
    if ((RANK[a.severity] ?? 4) < min) continue;
    const e = live.find((x) => x.id === a.id && (x.package === undefined || x.package === a.package));
    if (e) covered.push({ ...a, reason: e.reason, expires: e.expires });
    else blocking.push(a);
  }
  return { blocking, covered, expired, ok: blocking.length === 0 && expired.length === 0 };
}

/** Bare package names imported by source text (`from 'x'`, `import('x')`, `require('x')`), node: builtins excluded. */
export function importedPackages(source) {
  const names = new Set();
  const re = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"./][^'"]*)['"]/gm;
  for (const m of source.matchAll(re)) {
    const spec = m[1];
    if (spec.startsWith('node:')) continue;
    names.add(spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]);
  }
  return names;
}

/**
 * `name@version` of every package reachable from `roots` in an `npm ls --all --json` tree
 * (deduped entries carry their version too, so they count). Roots named in `leaves` count themselves
 * but their dependencies are not walked (the Electron runtime: its npm deps are install-time only).
 */
export function reachablePackages(tree, roots, { leaves = [] } = {}) {
  const out = new Set();
  const walk = (deps, top = false) => {
    for (const [name, node] of Object.entries(deps ?? {})) {
      const key = `${name}@${node?.version}`;
      if (out.has(key)) continue;
      out.add(key);
      if (!(top && leaves.includes(name))) walk(node?.dependencies);
    }
  };
  const top = tree?.dependencies ?? {};
  walk(Object.fromEntries(Object.entries(top).filter(([n]) => roots.includes(n))), true);
  return out;
}

/**
 * Whether an advisory affects a shipped package: one of its installed copies (`versions`, from the
 * advisory's `nodes`) is reachable. With no known version, any reachable copy of the name counts.
 */
export function affectsShipped(advisory, versions, shipped) {
  if (versions.length === 0) return [...shipped].some((k) => k.startsWith(`${advisory.package}@`));
  return versions.some((v) => shipped.has(`${advisory.package}@${v}`));
}
