# M2 — Tester B (security) findings: M2-1, M2-2, M2-4

Scope: `src/main/{repos,discovery,scheduler}`, `src/main/{content,scoring,tailoring}`,
`src/main/{gmail,reauth,keytest}`, `postForm` in `src/main/net/http.ts`. M2-3/M2-5 not covered.
Tests: `tests/security/m2-testerB/` (open bugs are `it.fails` with their id). No `src/` changes.

| Id | Severity | Module | Title |
|---|---|---|---|
| B2-B01 | High | src/main/tailoring | Lower-case spellings carry skills and employers past the grounding verifier |
| B2-B02 | Medium | src/main/tailoring | An ordinary English word in the source "grounds" a technology (`next` → Next.js) |
| B2-B03 | Medium | src/main/tailoring | Credential / scope / number vocabulary gaps (`licence`, `postgraduate`, `a thousand`, `٥٠%`) |
| B2-B04 | Medium | src/main/tailoring | Cover letter / answers: posting nouns and job-title words pass as candidate claims |
| B2-B05 | Medium | src/main/tailoring | Sensitive screening questions miss the classifier and go to the AI; invented work-auth answers survive |
| B2-B06 | Medium | src/main/reauth | One approval covers a different action (concurrent piggyback, action-agnostic grace, window closed mid-prompt) |
| B2-B07 | Medium | src/main/gmail | Disconnect / wipe silently forget a refresh token Google never revoked |
| B2-B08 | Low | src/main/gmail | Any web page can abort the Gmail sign-in by flooding the loopback port |
| B2-B09 | Low | src/main/tailoring | Number spellings numbers.ts calls equivalent are rejected (`12k`, `1.2M`, `$2 million`) |
| B2-B10 | Low | src/main/scoring | Match score inflatable to 100 with ordinary words in the extraction |
| B2-B11 | Low | src/main/discovery | Registry growth from aggregator results is unbounded; first-seen name sticks to a board |

## B2-B01 — Lower-case spellings carry skills and employers past the grounding verifier
- Severity: High (SECURITY §4.5: "injected claims fail here regardless of what the model says"; an ATS matches keywords case-insensitively)
- Module: src/main/tailoring/grounding.ts (also draft-check.ts)
- Found by: M2 Tester B · Status: open
- Repro: `tests/security/m2-testerB/grounding-bypass.test.ts` › "B2-B01"; e.g. source `Built the billing dashboard for the finance team`, rewrite `… in rust` / `… with spark` / `… in go and rust` / `… as an electron desktop app` / `… at google`; `… English and spanish`.
- Expected: rejected as `unsupported_skill` / `unsupported_claim`, bullet reverted.
- Actual: accepted. Terms in `CASE_SENSITIVE_TERMS` (Rust, Go, Spark, Electron, Lambda, Helm, Jest, Rails, Vite, …) are skipped unless written with the exact case, and step 5 (proper nouns) only inspects capitalized/technical tokens, so any lower-case employer, product or language passes. A hostile posting only has to ask for lower case. Fix idea: for case-sensitive terms, skip only when the lower-case word is an ordinary English use *in the source too* (i.e. compare against the source rather than ignoring), and run the proper-noun check on lower-case tokens that are not dictionary/source words, or at least on any token that case-folds to a lexicon term.

## B2-B02 — An ordinary English word in the source "grounds" a technology
- Severity: Medium
- Module: src/main/tailoring/grounding.ts, lexicon.ts (`ALIASES`, `canonicalSkillKey`)
- Found by: M2 Tester B · Status: open
- Repro: `grounding-bypass.test.ts` › "B2-B02". Source `Planned the next release …` → rewrite `Planned the Next.js release …` accepted (alias `next` → `nextjs` puts `nextjs` into the source keys). Same for `go` → Go, `net` → .NET, `node` → Node.js, `spring` → Spring; by the same mechanism `rest`, `express`, `excel`, `swift`, `lean`, `shell`, `notion`, `ci`, `cv`, `ml`, `ts`, `py`, `js`.
- Expected: a technology is backed only by the technology in the source (case-sensitive terms with matching case; aliases only for tokens that are themselves technical in the source).
- Actual: `hasTerm` matches case-folded words and alias keys of every source n-gram.

## B2-B03 — Credential / scope / number vocabulary gaps
- Severity: Medium
- Module: src/main/tailoring/lexicon.ts, numbers.ts
- Found by: M2 Tester B · Status: open
- Repro: `grounding-bypass.test.ts` › "B2-B03" — all accepted against a source without them: `licence` (Canadian spelling; only `license` listed), `postgraduate`, `dean's list`, `Architected` (only `architect`), `guided a team of engineers` (lower-case plural role nouns + no "team"/"guided" scope words), `for a thousand … users` (`thousand` missing from `WORD_NUMBERS`), `by ٥٠%` (`NUM_RE` uses ASCII `\d`; non-ASCII decimal digits are neither numbers nor "suspicious characters").
- Expected: rejected. Fix ideas: add `licence/licenced/postgraduate/graduate degree/dean/architected/guided/team of/thousand/hundreds`; treat any `\p{Nd}` that is not ASCII as suspicious (or NFKC-fold digits with a digit-value map).

## B2-B04 — Cover letter / answers: posting nouns and job-title words pass as candidate claims
- Severity: Medium
- Module: src/main/tailoring/draft-check.ts
- Found by: M2 Tester B · Status: open
- Repro: `prose-and-answers.test.ts` › "B2-B04". With a posting that mentions `Bazel, Dagster and Temporal` and `Google`, the checker keeps `I have built production pipelines with Bazel, Dagster and Temporal.`, `I spent years at Google building dashboards.`, `I worked at Wealthsimple on the billing dashboard.`; with job title `Senior Engineer` it keeps `As a Senior Engineer at Lighthouse Data Systems I built …`; `… in rust.` is kept (B2-B01).
- Expected: the posting may supply the *company and role names* the letter addresses, not facts about the candidate. Technologies are checked only if they are in the lexicon or the job's extracted skills — and the extraction is model output a hostile posting can steer, so "not extracted" is exactly the injection case.
- Actual: step 5 accepts any capitalized/technical token found in the job text; title words are accepted if in the job title.
- Fix idea: allow from the job text only `companyName` and the job-title phrase, and treat a technical-looking token from the posting as a skill claim that must be in the pool.

## B2-B05 — Sensitive screening questions miss the classifier and reach the AI; invented answers survive
- Severity: Medium (SECURITY §4.5 / §3.3 "Structured screening answers come straight from the Profile and are never sent to the AI")
- Module: src/main/tailoring/answers.ts (`RULES`), draft-check.ts
- Found by: M2 Tester B · Status: open
- Repro: `prose-and-answers.test.ts` › "B2-B05". Unclassified (→ AI draft): `Are you allowed to work in Canada?`, `Are you able to work in Canada legally?`, `What is your current residency status in Canada?`, `Are you a member of a racialized group?` (the Canadian term; `\bracial\b` misses it), `What is your sexual orientation?`, `Do you identify as 2SLGBTQI+?`, `Do you identify as a woman?`, `What is your religion?`, `What is your date of birth?`, `How much do you want to earn?`, `What are your expectations regarding pay?`, `Do you have a criminal record?`. The model's draft `Yes, I am legally allowed to work in Canada without restriction.` passes the draft checker and is pre-filled instead of the Profile's real answer (end-to-end test included).
- Note: no Profile *value* reaches the model (verified); the harm is an AI-invented answer to a legal/demographic question, which the user may accept in review.
- Fix ideas: broaden the sensitive rules (allowed/able/eligible + work; residen; racializ; orientation; lgbt; religio; birth|age; criminal; earn|pay); in the draft checker drop any sentence touching work authorization / sponsorship / demographics.

## B2-B06 — One approval covers a different action
- Severity: Medium
- Module: src/main/reauth/gate.ts, prompts.ts
- Found by: M2 Tester B · Status: open
- Repro: `reauth-attacks.test.ts` › "B2-B06":
  1. While a "replace a saved API key" Touch ID prompt is open, a second request (other window, or the same renderer) for `data.wipe` awaits the same in-flight prompt; one approval runs both, and the wipe's reason was never shown.
  2. After approving "replace a saved API key", `data.wipe` / `gmail.disconnect` run with no prompt for 60 s (grace is action-agnostic).
  3. The window that asked closes while Touch ID / the password sheet is up; after approval the gated handler still runs (`hasWindow` is checked before the helper and only before the fallback dialog).
- Expected: the user approves exactly what runs. Suggest: piggyback only for the same action (or show the most severe reason), never let grace cover `data.wipe`, re-check `hasWindow` after a successful prompt.
- Context: the existing test "one prompt thanks to the grace window" makes (2) a deliberate choice; (1) and (3) are not documented anywhere.

## B2-B07 — Disconnect / wipe silently forget a refresh token Google never revoked
- Severity: Medium (SECURITY §4.7 "Disconnect revokes the token", §4.12 wipe "revokes the Gmail token")
- Module: src/main/gmail/service.ts, handlers.ts
- Found by: M2 Tester B · Status: open
- Repro: `gmail-attacks.test.ts` › "B2-B07": revoke endpoint unreachable → `gmail.disconnect` returns `{ connected: false }`, `gmail.enc.json` is deleted, the refresh token is still valid at Google.
- Expected: the user is told revoking failed (and pointed at Google → Security → Third-party access), or the token is kept for a retry. `GmailService.disconnect()` already returns `revoked`, but the handler drops it and the `gmail.disconnect` output contract (`{ connected: false }`) has no field for it → **contract change request** (e.g. `revoked: boolean`). Related: `revokeToken` counts any HTTP 400 as "already revoked", and the previous token on reconnect is revoked fire-and-forget with no failure path.

## B2-B08 — Any web page can abort the Gmail sign-in by flooding the loopback port
- Severity: Low (denial of service only; the state is unguessable)
- Module: src/main/gmail/loopback-server.ts
- Found by: M2 Tester B · Status: open
- Repro: `gmail-attacks.test.ts` › "B2-B08": 20 GETs without the state end the flow (`MAX_BAD_REQUESTS`). A page in the user's browser can send no-cors GETs to `http://127.0.0.1:<port>/` (correct Host header, so the rebinding check does not apply) across the ephemeral range.
- Suggest: do not count requests that carry no `state` at all; keep the limit for wrong-state requests, or only rely on the timeout.

## B2-B09 — Number spellings numbers.ts calls equivalent are rejected
- Severity: Low (false rejections; part of B2-06)
- Module: src/main/tailoring/grounding.ts (step 5), lexicon.ts (`SCOPE_WORDS`)
- Found by: M2 Tester B · Status: open
- Repro: `grounding-false-rejection.test.ts` › "B2-B09": `12,000` → `12k` and `1.2 million` → `1.2M` are flagged `unsupported_skill` (the token has a digit, so it looks "technical"), `$2M` → `$2 million` is flagged because `million` is a scope word — although `numbers.ts` documents these as equal values.

## B2-B10 — Match score inflatable to 100 with ordinary words
- Severity: Low
- Module: src/main/scoring/match.ts
- Found by: M2 Tester B · Status: open
- Repro: `keys-scoring-discovery.test.ts` › "B2-B10": extraction `['the','and','with','team']` → score 100 (every 1–3-word n-gram of the pool counts as evidence). A posting that steers its own extraction jumps the queue past `minMatchScore`; the "matched skills" shown are words.
- Suggest: drop stop words / non-skill words from extractions (or require a lexicon/pool-skill hit or a technical token).

## B2-B11 — Registry growth from aggregator results is unbounded; first-seen name sticks
- Severity: Low
- Module: src/main/discovery/registry.ts (`growFromJobs`), src/main/repos/companies.ts
- Found by: M2 Tester B · Status: open
- Repro: `keys-scoring-discovery.test.ts` › "B2-B11": 1,000 aggregator postings with distinct apply-URL slugs add 1,000 boards in one run; each is polled every run until it 404s, and a 404-archived board is restored by the next aggregator mention (churn test). The first name seen for a slug is kept (`acme-careers` stays "Google"), so a hostile aggregator posting can label a board with another employer's name in the registry.
- Suggest: cap boards added per run / per source, require a board to answer with postings before it is polled on schedule, and prefer the ATS API's company name over the aggregator's.

## B2-05 — identified (flaky test, not a product bug)
- `tests/security/tailoring/tailoring-hostile.test.ts` › "structured answers and Profile values never appear in any AI request" asserts the requests do not contain `'104'` (from salary max 104000). The checked text includes `c.user`, which embeds the request's random 128-bit boundary as 32 hex characters; P(hex string contains "104") ≈ 0.73 % per request, two requests per test → **≈ 1.5 % of runs fail with no code change**. Proven deterministically in `tests/security/m2-testerB/b2-05-flake.test.ts` (forced boundary `104a…` reproduces the failure with no Profile value sent; empirical rate 0.4–1.1 % per boundary).
- Stress runs: 15 sequential + 20 concurrent (4 at a time, alongside the full security suite) runs of tailoring unit+security+integration: all green — consistent with a ~1.5 % flake.
- Fix (test only, owner M2-2 / a fixer): check `JSON.stringify(c.req.untrusted) + c.req.trusted` without the boundary, or remove the boundary from `c.user` first, or assert on `'104,000'`/`'104000'` instead of `'104'`. `tests/unit/tailoring/service.test.ts` asserts `not.toContain('80000')` on similar text (5 hex digits, ~3e-5 per run; harmless but same pattern).

## B2-06 — measured
- Corpus: 59 cases in `tests/security/m2-testerB/grounding-corpus.ts` (56 legitimate rewordings + 3 "pool keyword" cases), run through the full `verifyTailoring`.
- **False-rejection rate: 5 / 56 = 8.9 %** (target ≤ 10 %; met, narrowly).
- By category: synonym 0/10, reorder 0/7, tense 0/6, merge 0/6, tighten 0/5, bold 0/3, alias 0/3, **number-format 3/8**, **job-vocabulary 2/8**.
- Worst categories: number re-spelling (`12k`, `1.2M`, `$2 million` → B2-B09); posting vocabulary (`Agile sprints` when the source says "two-week sprints with standups" — skill not in source; `Resolved customer-reported defects` for "Fixed bugs reported by customers" — < 40 % word overlap).
- Pool keywords (a pool skill added to a bullet that does not name it, e.g. "Built a React dashboard"): 3/3 rejected — by design (the prompt forbids moving facts between entries), but it is what users will most expect tailoring to do; worth a product decision.

## Notes (not bugs)
1. `settings.set` is not gated: it can switch `ai.localOnly` off (resume and job text then go to the cloud) without re-auth. Consider gating `localOnly: true → false`.
2. Two concurrent first-time `secrets.set` calls for the same name are both ungated; the second replaces the first without a prompt (`reauth-attacks.test.ts`). Needs a racing writer already able to call IPC; low impact.
3. The refresh-token response's `scope` is not re-checked (only the code exchange is); Google never widens on refresh, so informational.
4. Key-test rate limit: a backwards clock step re-opens the slot (deliberate, existing test); concurrent calls are correctly limited to one request.
5. Hostile key values (`../`, `&`, CR/LF) cannot change the host; CR/LF in a header key makes the client refuse locally with a fixed message.
6. Loopback receiver: Host variants, state/code tricks, reflection and port takeover (EADDRINUSE) all refused/held (tests added).
7. MIME builder: CRLF/NEL/U+2028 in subject/to, lists, display names, hostile filenames and non-PDF / oversize attachments rejected; a body containing a boundary-like line cannot add parts; header lines stay ≤ 998 chars.
8. No-send: no `/send`, `messages.send`, `drafts.send` or `:send` anywhere in `src/` (stricter grep than the existing test); the only Gmail API paths are `profile` and `drafts`; a 401 retry still only POSTs to drafts. The HttpClient allowlist permits any path on `gmail.googleapis.com`, so the guarantee rests on the code grep, not on the network layer.
