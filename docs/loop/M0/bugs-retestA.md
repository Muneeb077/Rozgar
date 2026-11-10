# M0 — Retest round 1, tester A (functional + spec conformance)

Scope: verify the round-1 fixes for B0-01, B0-02, B0-A01…A12 and Note (A) against the triage decisions
in `BUGS.md`, and review the new contract and schema code (new channels, `CompanySource`, `HttpResponse`,
`HttpsUrlSchema` / `isPublicHostname`, `companyNameKey`, the `applyEmail` refine, the local-only refine,
`llm_usage`, the CHECK constraints).

**Fix verification: all 15 verified, none reopened.** I read each fix against its triage decision and
tried to break it in `tests/unit/retestA-contracts.test.ts` and `tests/unit/retestA-db-sqlite.test.ts`.
All of those tests pass. They cover:
- No channel input accepts a `path`, `folder` or `file` key.
- The dialog channels reject `{}`, `null` and strings.
- `content.create` cannot set `id` or `source`.
- `applyEmail` rejects header-injection forms (`\nBcc:`, display names, comma lists).
- The `job_apply_target` CHECK and the company→job restrict hold in real SQLite.
- `saveDraft` cannot forge an answer's `origin`.
- `languages` defaults correctly in both `jobs.list` and the saved filters.
- `jobbank` is rejected as a job source but accepted as a discovery toggle.
- Board slugs are lower-cased.
- `localOnly` cannot be combined with a partial or claude `providerByTask`.
- `OllamaBaseUrlSchema` rejects 9 lookalikes (`localhost`, `[::1]`, `@evil.com`, hex, port 0/65536, ...).
- `HttpsUrlSchema` rejects octal, hex and percent-encoded IPv4, fullwidth and circled-digit IDN tricks,
  trailing dots, IPv4-mapped, compatible and NAT64 IPv6, and site-local IPv6.

`ipc-channels.ts` and `ipc.ts` cannot drift: `satisfies Record<IpcChannelName, ChannelDef>` on an object
literal rejects both missing and extra keys. The 33 channels match SYSTEM_DESIGN §5.1 exactly.

The bugs below are new. None blocks M0. Tests are marked `it.fails` with the bug id.

---

## B0-RA01 — A prepared or edited application cannot be re-opened (no getter, nowhere to store the tailored resume)
- Severity: Medium
- Module: src/shared/contracts/ipc.ts, src/main/db/schema.ts
- Found by: retest-A · Status: fixed (8746fa8)
- Repro: `tests/unit/retestA-contracts.test.ts` › "B0-RA01" (2 `it.fails`). The only channels that return a `PreparedApplication` are `applications.prepare(jobId)` and `applications.saveDraft(...)`. The `application` table has no column for the `TailoredResume` structure, the grounding issues or the missing skills. `ArtifactKind` holds only rendered files (`resume_pdf`, `resume_tex`, `cover_letter_*`), and a `TailoredResume` (item ids + bullets) cannot be rebuilt from a `.tex` file.
- Expected / Actual: B0-A02's `saveDraft` persists edits, so the user can prepare and edit an application, close the app, and later reopen the draft to review it and then `fill`. That needs (a) a read channel, e.g. `applications.get({ applicationId }) → PreparedApplication`, or a documented rule that `prepare` returns the stored draft when one exists, and (b) storage for the draft, e.g. a `tailored_resume` JSON column on `application` (plus grounding issues and missing skills) or a `resume_json` artifact kind. / Neither exists. Today a draft lives only in renderer memory. Re-running `prepare` would re-tailor (an LLM call), and the user's saved edits could not be shown. This is the same class as B0-A02: adding it in M3/M4 changes the frozen IPC map.

## B0-RA02 — `JobRecord.applyUrl` / `applyEmail` are `.optional()`, but the DB columns are nullable
- Severity: Low
- Module: src/shared/contracts/job.ts:76-78
- Found by: retest-A · Status: fixed (8746fa8)
- Repro: `tests/unit/retestA-contracts.test.ts` › "B0-RA02" (`it.fails`). `JobRecordSchema.safeParse({ ...record, applyUrl: null, applyEmail: 'jobs@acme.ca' })` fails with "expected string, received null".
- Expected / Actual: a `job` row (`apply_url` / `apply_email` are NULL-able, as the B0-A01 decision requires) maps to a `JobRecord` the same way as every other nullable column. `city`, `province`, `boardSlug` and `postedAt` are all `.nullable()`. / A straightforward row → contract mapper produces `null`. `jobs.list` validates its output, so a single email-only or URL-only job makes the whole page return `INVALID_OUTPUT`. Fix: make both fields `.nullable()` (and the refine `!= null`), or `.nullish()`. Either way, decide now, while the contract is still cheap to change.

## B0-RA03 — `HttpsUrlSchema` still accepts LAN-only host names
- Severity: Low
- Module: src/shared/contracts/common.ts:17,62-71
- Found by: retest-A · Status: fixed (8746fa8)
- Repro: `tests/unit/retestA-contracts.test.ts` › "B0-RA03" (8 `it.fails`). `ingest.portfolio` accepts:
  - single-label hosts: `https://nas/`, `https://intranet:8443/`
  - `https://router.lan/` and `https://localhost.localdomain/`
  - `https://ip6-localhost/`
  - the bare suffix names `https://local/`, `https://internal/` and `https://home.arpa/`. The suffix check needs a leading dot, so a bare `local` or `internal` doesn't match.
- Expected / Actual: B0-A10's intent is "renderer-supplied fetch targets cannot point main at local or LAN services". / Single-label names resolve through the DNS search domain, and on Windows also through LLMNR/NetBIOS, to LAN machines. `.lan`, `localhost.localdomain` and `ip6-localhost` are common router and `/etc/hosts` names. Fix: reject hosts without a dot, reject the bare suffix names, and add `.lan`, `localhost.localdomain` and `ip6-localhost` / `ip6-loopback`. Low, because the M2 HTTP client must still check the resolved IP (DNS rebinding, `127.0.0.1.nip.io`).

## B0-RA04 — `isPublicHostname` fails open for unbracketed IPv6 and shorthand IPv4 literals
- Severity: Low
- Module: src/shared/contracts/common.ts:62-71
- Found by: retest-A · Status: fixed (8746fa8)
- Repro: `tests/unit/retestA-contracts.test.ts` › "B0-RA04" (6 `it.fails`). `isPublicHostname` returns `true` for `'::1'`, `'::ffff:127.0.0.1'`, `'fe80::1'`, `'fd00::1'`, `'2130706433'` and `'127.1'`.
- Expected / Actual: an exported security predicate either answers correctly for any IP literal or rejects input it does not understand. / IPv6 is recognized only in bracketed form, and IPv4 only in dotted-quad form. That is correct for `new URL().hostname`, the only input documented for it. But the obvious reuse is the M2 HTTP client's resolved-address check (Tester B note 3, §5.2), and `dns.lookup` returns bare IPv6 such as `::1` or `::ffff:127.0.0.1`. With that input the function reports loopback and ULA addresses as public. Fix: strip brackets when present and treat any string containing `:` as IPv6. Treat all-digit or hex host strings as non-public, or normalize them through `new URL('https://' + h).hostname`.

## B0-RA05 — Company name-key dedupe over-merges: unique across all companies, and combining marks become separators
- Severity: Low
- Module: src/main/db/schema.ts:67, src/shared/contracts/company.ts:33-40
- Found by: retest-A · Status: fixed (8746fa8)
- Repro: `tests/unit/retestA-db-sqlite.test.ts` › "B0-RA05" (`it.fails`): `('Acme','lever','acme')` then `('Acme','greenhouse','acme')` fails with `UNIQUE constraint failed: company.name_key`. `tests/unit/retestA-contracts.test.ts` › "B0-RA05" (`it.fails`): `companyNameKey('टाटा') === companyNameKey('टीटी') === 'ट ट'`, because `[^\p{L}\p{N}]` treats `\p{M}` (Devanagari, Arabic, Hebrew and Thai vowel signs) as separators.
- Expected / Actual: B0-A06 (my original report) asked for name-key dedupe of *slug-less* employers. Board companies already dedupe on `(ats_type, board_slug)`. / `company_name_key_uq` covers every row. As a result:
  - One employer cannot have a second board, e.g. after an ATS migration or with a separate regional board. Its postings on the second board are never polled.
  - A board discovered from an Adzuna apply URL can conflict with two different existing rows, one by board and one by name. A single upsert can't resolve that.
  - Distinct employers whose names differ only in vowel signs merge, so the cooldown rule spreads from one to the other.
  Fix: make the index partial (`WHERE board_slug IS NULL`), and keep `\p{M}` in `companyNameKey` (`[^\p{L}\p{M}\p{N}]`).

---

## Notes (nits, not bugs)
1. **`companyNameKey` is not idempotent after truncation.** NFKC can expand a character (`ﷺ` becomes 18 characters with spaces). If the 300-character `slice` then ends on a space, `companyNameKey(key) !== key`, and `CompanySchema` rejects the key the function itself produced. Trim after slicing. A name made only of punctuation or emoji (`&`, `🙂`) gives an empty key, which `CompanyCandidateSchema` accepts but the DB CHECK rejects.
2. **`isNonPublicIpv4` blocks all of `192.0.0.0/16`.** Only `192.0.0.0/24` and `192.0.2.0/24` are special-use. `192.0.32.0/20` (ICANN, e.g. `192.0.43.7`) is public. Meanwhile TEST-NET-2/3 (`198.51.100.0/24`, `203.0.113.0/24`) and `3fff::/20` (RFC 9637) are accepted. This is harmless in practice.
3. **ID naming is inconsistent.** `applications.fill` takes `jobId`. `saveDraft`, `markApplied` and `ai.previewRequest` take the application id. `saveDraft` also accepts a `resume.jobId` that may differ from the application's job, so main must check that they match.
4. **`ai.previewRequest(applicationId, 'score')`.** Scoring runs during discovery, before any application exists. Either key the preview on `jobId` for `score`, or document that `score` is not previewable.
5. **Email draft subject.** §3.3 says the draft has a subject, but neither `PreparedApplication` nor `saveDraft` has a field for it. That's fine if main derives the subject, but then the user cannot review or edit it.
6. **`parseIpcError` trusts any `\nRozgarIpcIssues:` trailer.** A `FAILED` message that embeds external text with a newline (e.g. a file name) could spoof issues. Handler messages are developer-authored, so this is theoretical.
7. **`ContentFields.url`** is an unvalidated string that ends up in a LaTeX `\href`. The M3 renderer must escape it and restrict it to https.
8. **Unverified assumption:** "slugs are case-insensitive on every supported ATS" (`BoardSlugSchema`). This holds for Greenhouse. Confirm it for Lever and Ashby in an opt-in smoke check.

## Commands run
- Worktree: `npm run check` gives 1285 passed + 19 expected-fail. `npm run test:security` gives 945 passed.
- Fresh `git clone` of `integration` (7495361) into the scratchpad: `npm ci && npm run check && npm run test:security && npm run test:e2e` all pass. Unit: 1251 passed. Security: 945 passed. E2E: 38 passed, 2 skipped (the packaged-app specs, which need `ROZGAR_PACKAGED_EXE`).
