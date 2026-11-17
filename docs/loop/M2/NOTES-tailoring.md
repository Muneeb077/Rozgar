# M2-2 tailoring — notes for M2-5 (from builder report)
- Content: `repo = createContentRepo(core.db.orm)` (also the ingestion `ContentStore`); `registerContentHandlers(handlers, { repo, chooseTexFile, onChanged: () => scoring.invalidate(), log })`.
- Scoring: `scoring = createScoringService({ gateway, content: repo, cache: createSkillCacheRepo(orm), log })`; pass `scoreJobs: scoring.scoreJobs` to discovery. Score computed locally from extracted skills (model only extracts).
- Tailoring: `tailoring = createTailoringService({ gateway, content: repo, resume: createResumeService(), scoring, getProfile, getApplicationContext: (id) => ({ job, questions }), log })`.
- `applications.prepare` → `tailoring.prepare(job, { questions })`; store `resume`→`tailored_resume`, all issues→`grounding_issues`, `missingSkills`, `coverLetter.text`, answers→`answer` table, PDF/tex artifacts **only if `ok && report.passed`** (+ `atsReport`). Empty questions → no `answer` call. Questions come from M2-3.
- `applications.saveDraft` → `tailoring.verify(resume)` then `tailoring.build(verified.resume)`.
- Gateway: `getRedactionRules: redactionRulesFrom(getProfile)`; preview: `registerLlmHandlers(handlers, { gateway, usage, buildRequest: (i) => tailoring.buildRequest(i) })`.
- Map `TailoringError` (no_template, empty_pool, not_found) and `LlmError` to user-facing IPC messages.
- Cover-letter PDF not built — M2-5 stores `cover_letter_txt` artifact (text).
- Migration `0002_m2_2_tailoring.sql` (resume_template single row; job_skills cache — approved by orchestrator). Next migration = `0003_*`.
- Real-resume dry run (mock): 31 items, all injected claims reverted, score 88, ATS 9/9 on 1 page.

## Round 4 structure (Fixer M2-H, user decision 2026-11-17)
- **Cover letter = code framing + AI body** (`src/main/tailoring/letter.ts`). `letterFraming(job, profile, name)` writes:
  - the salutation: `Dear <Company> Hiring Team,` (or `Dear Hiring Manager,`);
  - one of three openings: `I am writing to apply for` / `I am excited to apply for` / `Please accept my application for`, then `the <Title> position at <Company> in <City, PROV>.`;
  - an optional `I am willing to relocate to <City> for this role.` Only when `Profile.relocation.willing === true`, the city is in `relocation.locations` (or that list is empty), and it is not the Profile's own city. Never for `remote_ca`;
  - one of three closings, then `Sincerely,\n<name>`.
- The variant is `job.id % 3`, so it is deterministic. `assembleLetter` joins salutation, opening (+ relocation), body paragraphs, closing and sign-off with blank lines. An empty body gives `''`.
- Posting values are cleaned: NFKC, invisible/bidi/control characters removed, whitespace collapsed, length and word caps. Generic wording replaces a value that has a line break, `. ! ? ;` followed by more words, or ``< > { } \ ` |``. Output is plain text; a future PDF/LaTeX renderer must escape it.
- **AI text never names the posting** (`draft-check.ts`). Any AI sentence (letter body or screening answer) that contains one of these is dropped:
  - the posting's company: full name, without its legal form, run together, or any distinctive word the pool does not use;
  - the job title (full phrase);
  - the posting's own place (`location`/`city`/`province` phrases, incl. `Toronto-based`).
- There are no templates and no exceptions, also when the pool has the same words. `ROLE_TEMPLATES` and the placeholder machinery are deleted.
- A letter body (`kind: 'letter'`) also drops sentences that address the reader or point at the opening (`you`, `your`, `here`, `this role/position/company/team…`, `the role/position/company…`). Answers (`kind: 'answer'`) may say "this role" / "your team".
- All other pool checks (numbers, skills, titles, credentials, proper nouns, sensitive statements) are unchanged.
- **Resume bullets: brand-name rule** (`grounding.ts` step 4c, `extraNameMention`). A rewrite may not mention an organisation or brand name more often than its cited source (the bullet plus its heading's title/org/location/dates). Counts are per word, case-insensitive, across hyphens and possessives. Names:
  - `KNOWN_ORGANISATIONS` (known employers and schools);
  - `BRAND_WORDS`, company-named products (Stripe, Shopify, Salesforce, GitLab, GitHub, AWS, GCP, Azure, MongoDB …). A skill that contains a known organisation ("Google Cloud") counts by that word;
  - every pool entry's `org`;
  - the posting company (`GroundingOptions.companyName`, passed by `tailor`).
- Generic org words (`data`, `systems`, `university`, `cloud` …) are not counted, unless a name has nothing else. So a brand skill is added only when the same source bullet names it. Non-brand skills keep the 2026-11-12 same-entry rule. The B2-F01 employer-context check stays: it still catches a moved name ("Integrated payments at Stripe").
- **Screening answers: default-deny** (`answers.ts`). The sensitive `RULES` run first (Profile). Otherwise a question goes to the AI only if every sentence starts with an allow-listed open-ended kind (`OPEN_ENDED`), after an optional lead-in such as "Please" or "In 200 words or less":
  - why … / what interests or motivates you;
  - describe / tell us about / share an example / walk us through / what is your experience with / what did you learn;
  - strengths, fit, what you would bring, why should we hire you;
  - how do you approach / handle / prioritise …, which tools do you use;
  - anything else / additional information.
- Every other question gets `field: 'manual'` (blank, or a matching saved answer) and never reaches the AI. Non-English questions are manual.
- `SENSITIVE_STATEMENT` is still the second line. It now also covers landed immigrant, permits, nationality, work rights, "legally", charges, background/drug checks, vaccination, legal age, and marital/family statements.

## Round 5 (Fixer M2-J, user decision 2026-11-17)
- **Cited prose.** The AI returns letter bodies and open answers as sentences `{ cites, text }` (`CitedSentenceSchema` in `prompts.ts`; internal, not an IPC contract):
  - `CoverLetterOutput = { paragraphs: { sentences: { cites, text }[] (≤ 8) }[] (≤ 4) }`;
  - `AnswerOutput = { answers: { questionNumber, sentences: { cites, text }[] (≤ 8) }[] }`.
- `cites` is the id of one pool entry (experience, project, education, summary or skills group) or one of its bullets. Contact items are never citable. A bullet cite draws on the bullet plus its heading (`sourceContext`); an entry cite draws on the whole entry (title, org, location, dates, own text, all bullets).
- **Verification** (`draft-check.ts`, `createDraftChecker(input).sentence(text, cites)`, `checkCitedParagraphs`). Each sentence (a `text` with several sentences is split, each with the same cite) is dropped unless all of these hold:
  1. Length 12–600 characters, no line break, no look-alike/hidden characters, no foreign letters the pool lacks, no redaction placeholder.
  2. No `SENSITIVE_STATEMENT` (extended for B2-E07: `I'm` read as `I am`, Canadian, sponsor, status, work in Canada, restrictions, age decades, parent/expecting, record, clearance, health, neurodivergent/deaf/…, vaccinated, native speaker).
  3. The cite resolves (`missing_source` / `unknown_source` otherwise).
  4. **Posting names (B2-E04 narrow rule).** The posting's company, title or place may occur only inside an exact phrase of the cited entry: its org, its location (or a comma segment of it), a pool skill the cited source names, or its title, the title only when the same sentence names the entry's org. So "I graduated from the University of Toronto" (cites the UofT entry) passes for a Toronto job; "I live in Toronto" and "I am a Software Developer" do not.
  5. Letter only: no reader address or opening reference (`you`, `here`, `this role`, `the firm`, `advertised` …).
  6. Letters and answers: no relationship claim with the hiring company (`applying to/for`, `the firm`, `this business/startup`, `named above`, `they employ`, `work there`, `returning to` …). `already/currently/still work…`, `current employer` and `my former employer` pass only when the sentence names the cited entry's org. No residence statement (`I live`, `based in`, `short walk`, `commute`, `my home` …): the relocation line is the only place for it.
  7. **The resume verifier** `checkRewrite(text, source, context, terms, entryGrounding(top), { prose: true })`. It checks numbers, dates, skills (same-entry rule), titles, credentials, scope, employer context, the brand rule, proper nouns and overlap. Prose mode only:
     - lets `I`/`my`/`me` and a few sentence openers through;
     - its overlap step counts words of 3+ letters and needs at least two traceable words (one for a one-word sentence), and ≥ 40 % overall.
     - So "I am deaf." or "I already work at the firm." never pass on stop words.
- The old pool-wide prose checks (`checkDraftParagraphs` on free paragraphs, pool-wide numbers/skills/titles/proper nouns) are deleted. The citation rule supersedes them.
- **Motivation.** `Profile.letterMotivation` (new, optional, ≤ 1500 chars, field-encrypted like every Profile field) is the only motivation text. `motivationParagraph()` cleans it (NFKC, control/invisible characters removed, whitespace collapsed) and trims it at a sentence boundary to ≤ 700 chars. It is inserted after the body, before the closing.
  - With no saved text there is no motivation paragraph. A letter with no surviving body sentence is `''`.
  - For a "why" open answer (`isMotivationQuestion`) the draft starts with the same paragraph.
  - The text is never sent to the AI.
- **Framing (B2-E01).** `postingValue()` accepts a company/city (≤ 6 words) or title (≤ 10 words) only in a strict format. Anything else gets the generic wording. The rules:
  - Any control/format/line/paragraph separator character (NEL, VT, U+2028/2029, zero-width, bidi) is refused **before** any cleanup.
  - Allowed characters: Latin letters (foreign-letter rule), digits, spaces, `& . - '` (title also `/ + #`). So no commas, brackets, colons, en/em dashes or sentence punctuation of any script.
  - `-` only joins words. `.` only ends an abbreviation (`Inc.` at the end; `St.`/`Mt.` at the start of a city) or sits inside a dotted token (`Node.js`, `I.B.M.`, `.NET`).
  - No first/second-person, clause or relationship word (`I`, `my`, `where`, `since`, `employer`, `former`, `citizen`, `held` …).
  - The province is shown only when it is a valid code.
  - Changed by this rule: `Acme, Inc.` and `Software Engineer, Payments (Remote)` now get the generic wording.
- **Brands (B2-E05).** `brandSkillWords(poolSkills)`: every pool skill written with a capital letter that is not in `GENERIC_TECH_KEYS` (`lexicon.ts`: languages, standards and methods, community open-source frameworks/libraries/databases) counts as an organisation/brand name for the 4c count rule. `poolNameWords` adds them. So Okta, Plaid, Square, Tableau, Notion, Zapier, Docker, Jira and Kafka are brands; React, PostgreSQL, JWT and Playwright are not. `BRAND_WORDS` stays.
- **Answers (B2-E06).** New sensitive `RULES` come after the existing ones and before the open-ended allowlist:
  - `salary`: `your rate`, `expected range`;
  - `legal_other`: `your … status`, eligibility, `are you Canadian`, newcomer, record, legal issues;
  - `protected_other`: home country, origin, heritage, where you are from, family, partner, relationship status, graduation year, high school, health, physical abilities, identity, politics, union, native language.
  - `isOpenEnded` splits a clause that starts a new question (`…, and are you …`).
- Prompts (`COVER_LETTER_SYSTEM_PROMPT`, `ANSWER_SYSTEM_PROMPT`) ask for cited sentences and state the per-source check. They forbid motivation text from the AI.
- No application-service call-site change was needed: tailoring already reads the Profile through `deps.getProfile`.
- Test helper `tests/helpers/prose-check.ts`:
  - `wholePoolChecker` cites one bullet that holds the whole pool text, the most permissive source. Earlier uncited prose tests use it.
  - `anyCitationKeeps` tries every entry and bullet of a pool.

## Round 6 (Fixer M2-K, user decision 2026-11-17)
- **Content-word budget for AI prose** (B2-G01, G04, G05; `prose-words.ts`, `outsideBudget` in `grounding.ts`). In prose mode every word of a cited sentence must be one of:
  - a function word (`FUNCTION_WORDS`, 222: articles, pronouns without he/she, auxiliaries, prepositions, conjunctions);
  - a number or number word (the number checks own it);
  - a word of the cited source (bullet + heading, or the whole entry), with simple inflections (`lemmas`: -s, -es, -ies, -ed, -ied, -ing, doubled consonant);
  - a word of a pool skill;
  - a word of `GENERIC_PROSE_WORDS` (526, reviewed; the header comment lists the excluded classes: nationality, residence/place, legal, health/body, family, religion, military, age/identity, organisation membership). `graduate` is allowed only when the sentence cites an education entry (`EDUCATION_WORDS`).
  - Joined tokens (`co-op`, `end-to-end`, `CI/CD`) pass when the whole token or each part does. Words of one or two letters count too (`pr`).
- The round-5 overlap ratio and `PROSE_FILLER` are deleted (superseded). Still required: at least two traceable source words. The cited entry's location words and known places never count, so "I am from Halifax, NS." cites nothing.
- Kept as cheap defence in depth, because a cited source may itself contain the words: `SENSITIVE_STATEMENT` (now also "I am 24"), `POINTS_AT_OPENING`, `RELATION_*`, `RESIDENCE` (now also "I am in/from …" and "where I am based"), and a new "from/out of <place>" check. Places are any pool location, the posting's places and known places. A pool org that starts with a place ("from Toronto Metropolitan University") is not a place.
- **Number + noun class** (B2-G02, `numbers.ts`). A plain count gets a `kind`:
  - `time:<unit>` (years, months, weeks, days, decades, quarters, semesters, sprints …), `people` (analysts, users, engineers, annotators …), `thing`, or `bare`;
  - it is read from the first ≤ 3 content words after the count, up to the end of the clause or a phrase break (`a`, `per`, `in`, `for`, `over`, `with` …).
  - A count is supported only by a source number with the same value **and** class: a duration needs the same time unit; people need people; things and bare counts back each other.
  - Units (`%`, `x`, `ms`, `s`, `h`), currency and years are unchanged. Applies to resume bullets and prose.
- **Brands in employer roles** (B2-G03, `employerContext`).
  - A brand is a known organisation, a `BRAND_WORDS` word, a pool org or brand skill (round 5), the posting company, or a company-named generic tool (`COMPANY_TOOL_WORDS`: Grafana, Redis, Nginx, Docker, MongoDB …).
  - New employer roles for brands: `employed/hired/contracted/recruited/paid by`, `on behalf of`, `part of`, `member of`, `working/worked/work for`, `within`/`inside`, bare `for <brand>`, and `<brand> engineer/developer/team/office/staff/HQ/colleagues/…` (also `<brand>'s office`, `for the <brand> team`).
  - A tool noun after the brand (`API`, `SDK`, `integration`, `payments`, `containers`, `single sign-on` …) keeps it a tool phrasing. `with/using/via <brand>` stays allowed. The entry's own org always passes.
  - Product names of the user's own source (`Beacon`, `Chess Arena`) are not brands.
- **Lower-case employers** (B2-G04, resume and prose). After an employer lead (`at`, `joined`, `left`, `within`, `inside`, `employed by` …; `the` is skipped, nothing is checked after `a`/`an`), the next word must be a function word, a number, a source word, a skill, a generic word or the entry org. `for <word> [<word>] <corp|inc|ltd|enterprises|labs|…>` needs the same phrase in the source. So `at hooli`, `employed by initech`, `for initech corp` and `at wayne enterprises` are rejected; `at scale`, `at a bank` and `for the finance team` are kept.
- **Sensitive open-ended topics** (B2-G06, `answers.ts`). New `RULES` run before the allowlist:
  - `protected_other`: sexuality, your culture / cultural background, upbringing, childhood, home town / hometown, birthplace, weight, height, place of worship, beliefs, caregiving, dependents;
  - `legal_other` (blank): where you live, living situation, commute, coming/moving to Canada, journey to Canada, military/army/navy, drugs, substances, alcohol, vaccination, credit history/score, debts, bankruptcy.
- **Title format** (B2-G07, `letter.ts`): `Sr.`/`Jr.` may lead a title (titles only), and a final `I`–`V` after a plain word is a level.
- **Prompts**: the citation rules now tell the model to reuse the cited entry's wording (and explain the budget), to keep the counted noun, and that a brand stays a tool. The tailor prompt has the same count and brand lines.
- **Quality gate** (MockProvider):
  - five letter fixtures: 0/19 cited body sentences dropped;
  - 15 fresh natural paraphrases (`tests/unit/tailoring/round6-budget.test.ts`): 7/15 kept on the first run, 15/15 after adding neutral words. Needed: `hold`, `held`, `centre`, `center`, `longer`, `guideline`, `watch`, `authentication`, `cover`, `rely`, `stop`, `wire`, `cannot`. Added with them as neutral: `reach`, `power`, `route`, `fetch`, `receive`, `expose`, `wrap`, `hook`, `plug`, `push`, `pull`, `merge`, `commit`, `branch`, `repository`, `repo`, `ticket`, `demo`, `avoid`, `turn`, `become`, `became`, `mean`, `meant`;
  - B2-E04: 1/16 dropped (by design), assembled 15/16. B2-06: 2/56 = 3.6 %. The 10 common open-ended questions still produce cited drafts.
- Residual (accepted):
  - a generic self-description made only of listed words next to source words ("… and I am excited", "… and I am a strong developer");
  - "I work in <the entry's own city>";
  - capitalised client names of the user's own source are not brands, so "as an Initech engineer" passes when the source names Initech.
