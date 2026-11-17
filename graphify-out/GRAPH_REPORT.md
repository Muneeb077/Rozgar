# Graph Report - Rozgar  (2026-11-17)

## Corpus Check
- 272 files · ~502,503 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 4670 nodes · 12921 edges · 147 communities (140 shown, 7 thin omitted)
- Extraction: 97% EXTRACTED · 3% INFERRED · 0% AMBIGUOUS · INFERRED: 329 edges (avg confidence: 0.85)
- Token cost: 253,312 input · 0 output

## Community Hubs (Navigation)
- Cited Letter Grounding
- ATS Form Filling
- DB Schema & Repos
- Re-auth Gate
- Hardened HTTP Client
- Job Pipeline & Dedupe
- Application Contracts
- Contract Validation (M0)
- TeX Compile Sandbox
- ATS Adapters & Confirmation
- Resume & Scoring Services
- Tailoring Test Fixtures
- Design & Security Specs
- Application Artifacts
- Board Registry & Discovery
- Node Built-ins
- Core Bootstrap & Secrets
- Tracker Columns
- PII Redaction
- Apply Service Wiring
- LLM Errors & Providers
- Application Repo Tests
- Electron Hardening
- IPC Router
- Tracker utilityProcess Host
- E2E App Specs
- Source Test Fixtures
- Main Process Wiring
- LLM Settings Tests
- Claude Provider
- Tracker Guard Findings
- Tracker File Safety
- Apply DOM Guard
- Prose Check Tests
- Resume Service API
- Wipe
- SQLCipher Client
- Letter Framing
- Ingestion Cleaning
- TeX Importer
- Zip Bomb Tests
- Adzuna Source
- Aggregator Paging
- Application Repo & Sync
- ATS Text Check
- tailoring (45)
- ingest (46)
- scheduler (47)
- pipeline (48)
- scoring (49)
- keytest (50)
- sources (51)
- content (52)
- contracts (53)
- m1-fixer3 (54)
- ingest (55)
- discovery (56)
- net-guard (57)
- discovery (58)
- applications (59)
- ingest (60)
- ingest (61)
- perf (62)
- tailoring (63)
- packaged.spec (64)
- repos (65)
- gmail (66)
- m2-testerA-launch (67)
- ats-mock-server (68)
- electron-builder.yml (69)
- ingest (70)
- contracts (71)
- gmail (72)
- ats (73)
- fake-google (74)
- log (75)
- contracts.test (76)
- sources (77)
- M2 (78)
- contracts-m0-round2-fixes.test (79)
- tracker (80)
- resume (81)
- gmail (82)
- log (83)
- M0 (84)
- M1 (85)
- tracker (86)
- launch-switches (87)
- tracker (88)
- tracker (89)
- tracker (90)
- tracker (91)
- gmail (92)
- M2 (93)
- M2 (94)
- resume (95)
- contracts (96)
- m2-testerA-final.spec (97)
- tsconfig.base.json (98)
- llm (99)
- pipeline (100)
- M0 (101)
- M1 (102)
- repos (103)
- M2 (104)
- package.json (105)
- apply.spec (106)
- package.json (107)
- ingest (108)
- settings (109)
- llm (110)
- M2 (111)
- M2 (112)
- gmail (113)
- M2 (114)
- M2 (115)
- package.json (116)
- package.json (117)
- log (118)
- tracker (119)
- ats (120)
- M1 (121)
- M1 (122)
- src (123)
- m2-retestB (124)
- M1 (125)
- M2 (126)
- log (127)
- log (128)
- log (129)
- repos (130)
- tsconfig.web.json (131)
- net-guard (132)
- tracker-worker.spec (133)
- tsconfig.node.json (134)
- tsconfig.test.json (135)
- M1 (136)
- ingest (137)
- package.json (138)
- M1 (139)
- net-guard (140)
- supply-chain.test (141)
- secrets (142)
- package.json (143)
- tracker (144)
- gmail (145)
- tsconfig.json (146)

## God Nodes (most connected - your core abstractions)
1. `vitest` - 176 edges
2. `ContentItem` - 58 edges
3. `Logger` - 48 edges
4. `zod` - 42 edges
5. `verifyTailoring()` - 40 edges
6. `IpcHandlers` - 39 edges
7. `checkRewrite()` - 37 edges
8. `createTailoringService()` - 37 edges
9. `IpcHandlerError` - 36 edges
10. `createLlmGateway()` - 33 edges

## Surprising Connections (you probably didn't know these)
- `Hostile Script-Laden Portfolio Fixture` --conceptually_related_to--> `Ingestion (GitHub, portfolio fetch, text file)`  [INFERRED]
  tests/fixtures/ingest/portfolio/script-laden.html → docs/SYSTEM_DESIGN.md
- `check()` --calls--> `parseLocation()`  [EXTRACTED]
  tests/unit/sources/location.test.ts → src/main/pipeline/location.ts
- `make()` --indirect_call--> `redactor()`  [INFERRED]
  src/main/log/logger.ts → tests/security/m1-retestC/retestC.test.ts
- `log()` --calls--> `createRedactor()`  [EXTRACTED]
  tests/security/m1-retestB/redaction.test.ts → src/main/log/redact.ts
- `pdfOf()` --calls--> `compileTex()`  [EXTRACTED]
  tests/unit/resume/ats.test.ts → src/main/resume/compiler.ts

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Discovery-to-apply pipeline** — docs_system_design_scheduler, docs_system_design_discovery_service, docs_system_design_normalize_dedupe_filter, docs_system_design_match_scoring, docs_system_design_tailoring_engine, docs_system_design_latex_renderer, docs_system_design_ats_checker, docs_system_design_apply_orchestrator, docs_system_design_tracker_sync [EXTRACTED 1.00]
- **AI cannot add unsupported claims** — docs_security_pii_redaction, docs_security_prompt_injection_defense, docs_security_grounding_verifier, docs_system_design_llm_gateway, docs_system_design_tailoring_engine [INFERRED 0.85]
- **Local/private host rejection hardening** — docs_loop_m0_bugs_testera_b0_a10, docs_loop_m0_bugs_retesta_b0_ra03, docs_loop_m0_bugs_retesta_b0_ra04, docs_loop_m0_bugs_retestb_b0_rb01, docs_loop_m0_bugs_retesta_ispublichostname [INFERRED 0.85]
- **Brand/Employer Grounding Bug Chain (R01-F01-X01-E05-G03)** — docs_loop_m2_bugs_b2_r01, docs_loop_m2_bugs_b2_f01, docs_loop_m2_bugs_b2_x01, docs_loop_m2_bugs_b2_e05, docs_loop_m2_bugs_b2_g03, docs_loop_m2_notes_tailoring_brand_name_rule [EXTRACTED 1.00]
- **Cover Letter Hardening Rounds 3-6** — docs_loop_m2_bugs_round3_default_deny, docs_loop_m2_bugs_round4_structural, docs_loop_m2_bugs_round5_cited_sentences, docs_loop_m2_bugs_round6_content_word_budget, docs_loop_m2_notes_tailoring_letterframing, docs_loop_m2_notes_tailoring_cited_sentence_schema, docs_loop_m2_notes_tailoring_content_word_budget [INFERRED 0.85]
- **Packaged Launch Hardening** — docs_loop_m1_notes_security_core_launch_switch_allowlist, docs_loop_m1_notes_security_core_forbidden_packaged_env, docs_loop_m1_notes_security_core_electron_fuses, docs_loop_m1_notes_security_core_hardened_runtime [EXTRACTED 1.00]
- **Stop-before-submit enforcement** — docs_loop_m2_tasks_m2_3_apply_stop_before_submit_invariant, tests_fixtures_ats_readme_ats_mock_js, tests_fixtures_ats_greenhouse_hootsuite_submit_application_button, tests_fixtures_ats_lever_fullscript_btn_submit, tests_fixtures_ats_ashby_cohere_submit_application_button, docs_loop_m2_tasks_readme_never_submit_never_send_rule [INFERRED 0.85]
- **M2 prepare pipeline (score, tailor, ground, cover letter)** — docs_loop_m2_tasks_m2_5_application_flow_prepare, docs_loop_m2_tasks_m2_2_tailoring_match_scoring, docs_loop_m2_tasks_m2_2_tailoring_tailoring_engine, docs_loop_m2_tasks_m2_2_tailoring_grounding_verifier, docs_loop_m2_tasks_m2_2_tailoring_cover_letter_screening_answers, docs_loop_m2_tasks_m2_2_tailoring_createresumeservice [INFERRED 0.85]
- **Gmail draft connection flow** — docs_loop_m2_tasks_m2_4_gmail_keys_reauth_gmail_oauth, docs_loop_m2_tasks_m2_4_gmail_keys_reauth_createdraft, docs_loop_m2_tasks_m2_4_gmail_keys_reauth_reauthgate, docs_setup_gmail_gmail_compose_scope, docs_setup_gmail_desktop_oauth_client, docs_loop_m2_tasks_m2_4_gmail_keys_reauth_seven_day_refresh_expiry [INFERRED 0.85]

## Communities (147 total, 7 thin omitted)

### Community 0 - "Cited Letter Grounding"
Cohesion: 0.03
Nodes (125): LEXICON_KEYS, checkCitedParagraphs(), Cited, CitedParagraph, CitedSentence, clip(), createDraftChecker(), namedPosting() (+117 more)

### Community 1 - "ATS Form Filling"
Cohesion: 0.05
Nodes (71): playwright-core, AtsAdapter, clip(), comboboxOptions(), DEFAULT_FILL_TIMINGS, ESC(), FieldReport, FieldStatus (+63 more)

### Community 2 - "DB Schema & Repos"
Cohesion: 0.04
Nodes (41): RozgarOrm, boardBacklog, boardProbe, boardValidator, company, discoveryRun, job, jobSkills (+33 more)

### Community 3 - "Re-auth Gate"
Cohesion: 0.05
Nodes (56): main(), createWipeGate(), gateHandlers(), HandlerContext, createReauthGate(), MAX_REAUTH_GRACE_MS, REAUTH_ACTIONS, REAUTH_DENIED_MESSAGE (+48 more)

### Community 4 - "Hardened HTTP Client"
Cohesion: 0.05
Nodes (61): B1-B09 withAllowedHosts accepts URL-ish strings, HttpClient (hardened, DNS-rebinding safe), ALLOWED_PATHS, ALLOWED_QUERY_KEYS, ANTHROPIC_ORIGIN, checkUrl(), createAnthropicFetch(), DROPPED_RESPONSE_HEADERS (+53 more)

### Community 5 - "Job Pipeline & Dedupe"
Cohesion: 0.07
Nodes (60): B1-A03 Dedupe misses legal-suffix company names, dedupeJobs (prefers board over aggregator), classifyRoleFamily(), inferLevel(), canonicalUrl(), dedupeCompanyKey(), dedupeHash(), dedupeJobs() (+52 more)

### Community 6 - "Application Contracts"
Cohesion: 0.03
Nodes (67): Window, ANSWER_ORIGINS, AnswerOriginSchema, Application, APPLICATION_STATUSES, ApplicationDraftEdits, ApplicationDraftEditsSchema, ApplicationListItem (+59 more)

### Community 7 - "Contract Validation (M0)"
Cohesion: 0.04
Nodes (66): RFC-1918, M0 Retest A Findings, B0-RA02: JobRecord applyUrl/applyEmail optional vs nullable DB, B0-RA03: HttpsUrlSchema accepts LAN-only host names, B0-RA04: isPublicHostname fails open for unbracketed IPv6/shorthand IPv4, B0-RA05: Company name-key dedupe over-merges, isPublicHostname predicate (SSRF guard), B0-A01: Email-application jobs cannot be represented (+58 more)

### Community 8 - "TeX Compile Sandbox"
Cohesion: 0.06
Nodes (52): B1-RB2-07 Second instance sweep deletes live TeX dir, B1-RB05 TeX disk cap misses burst between polls, activeDirs, classify(), CompileError, CompileErrorCode, CompileResult, compileTex() (+44 more)

### Community 9 - "ATS Adapters & Confirmation"
Cohesion: 0.06
Nodes (50): automates(), ADAPTERS, ashby, ConfirmationRules, greenhouse, HealthAnchor, lever, inside() (+42 more)

### Community 10 - "Resume & Scoring Services"
Cohesion: 0.05
Nodes (49): StoredTemplate, ResumeService, ResumeSelection, ScoringService, AnswerDraft, classifyQuestion(), isMotivationQuestion(), isOpenEnded() (+41 more)

### Community 11 - "Tailoring Test Fixtures"
Cohesion: 0.08
Nodes (50): main(), BuildResult, createMemorySkillCache(), createScoringService(), createSkillCacheRepo(), redactionRulesFrom(), createTailoringService(), defaultProfile() (+42 more)

### Community 12 - "Design & Security Specs"
Cohesion: 0.05
Nodes (36): B0-02: Renderer can pass file paths for imports, B0-A06: Company registry does not dedupe slug-less employers, B0-A09: Renderer chooses Tracker.xlsx folder, M0 Foundation Task Card, LlmProvider interface, Shared contracts (job, company, content, tailoring, llm, application, ipc), Agent Workflow Rules, Rozgar Security & Privacy Design (+28 more)

### Community 13 - "Application Artifacts"
Cohesion: 0.08
Nodes (39): applicationDir(), ArtifactFile, displayFileName(), pruneRevisions(), sha256Hex(), writeRevision(), activityWindowStart(), checkLimits() (+31 more)

### Community 14 - "Board Registry & Discovery"
Cohesion: 0.06
Nodes (32): AppliedDropReason, adapterFor(), addBoardsWithinBudget(), ARCHIVED_BOARD_COOLDOWN_DAYS, compact(), createGrowthBudget(), drainBacklog(), growFromJobs() (+24 more)

### Community 15 - "Node Built-ins"
Cohesion: 0.07
Nodes (26): E2E_SEAMS_ENV, E2eSeams, E2eSeamsModule, loadE2eSeams(), LaunchPersistent, createHttpClient(), createNodeTransport(), fixedLookup() (+18 more)

### Community 16 - "Core Bootstrap & Secrets"
Cohesion: 0.07
Nodes (33): Core, CoreOptions, describeStartupError(), initCore(), StartupErrorMessage, WipeOptions, InitDatabaseOptions, createFieldCipher() (+25 more)

### Community 17 - "Tracker Columns"
Cohesion: 0.08
Nodes (48): columnForHeader(), EXCEL_LOCK_FILE_NAME, HEADER_LOOKUP, normalizeHeader(), parseTrackerStatus(), STATUS_LOOKUP, TRACKER_COLUMN_KEYS, TRACKER_SHEET_NAME (+40 more)

### Community 18 - "PII Redaction"
Cohesion: 0.06
Nodes (39): redactRequest(), Accept, COMMON_WORD_NAMES, commonWordAccept(), createPiiRedactor(), ensureGlobal(), escapeRegExp(), handleContext() (+31 more)

### Community 19 - "Apply Service Wiring"
Cohesion: 0.05
Nodes (25): registerApplicationHandlers(), FillTimings, ApplyServiceDeps, createApplyService(), GMAIL_TOKEN_FILE, call(), emailJob(), fill() (+17 more)

### Community 20 - "LLM Errors & Providers"
Cohesion: 0.08
Nodes (39): AnthropicFetchOptions, ClaudeProviderOptions, LLM_ERROR_CODES, LlmErrorCode, LlmErrorDetails, LlmOutputIssue, AiSettings, LLM_REQUEST_LIMITS (+31 more)

### Community 21 - "Application Repo Tests"
Cohesion: 0.09
Nodes (29): createApplicationRepo(), application, profile, DiscoveryDeps, IpcHandlers, AppliedHistory, createDiscoveryRepos(), DiscoveryRepos (+21 more)

### Community 22 - "Electron Hardening"
Cohesion: 0.07
Nodes (36): B0-B01: Renderer https URLs open in system browser unchecked (CSP exfiltration bypass), Electron + TypeScript architecture (sandboxed renderer, privileged main), rendererCsp(), createExternalLinkOpener(), createRateLimiter(), EXTERNAL_LINK_ALLOWLIST, EXTERNAL_LINK_MAX_PER_WINDOW, EXTERNAL_LINK_WINDOW_MS (+28 more)

### Community 23 - "IPC Router"
Cohesion: 0.06
Nodes (32): clip(), createIpcRouter(), dispatch(), dispatchUnsafe(), register(), reportInternal(), fail(), inputErrorMap() (+24 more)

### Community 24 - "Tracker utilityProcess Host"
Cohesion: 0.06
Nodes (34): Child, ChildEvents, ChildExit, ChildHandle, createExcelHost(), dispatch(), fail(), start() (+26 more)

### Community 25 - "E2E App Specs"
Cohesion: 0.10
Nodes (24): vite, appRoot, consoleProblems, MOCK_KEYCHAIN, appRoot, appRoot, Plan, appRoot (+16 more)

### Community 26 - "Source Test Fixtures"
Cohesion: 0.09
Nodes (24): BOARD_FIXTURES, discoverySettings(), FIXTURE_SECRETS, FixtureWeb, fixtureWeb(), JOBBANK_CSV_URL, resolve(), fetchAllRecorded() (+16 more)

### Community 27 - "Main Process Wiring"
Cohesion: 0.06
Nodes (29): wipeGmail(), clientCredentialsFromSecrets(), afterWindow(), appWebContents, chooseFile(), confirmWipe(), csp, FORBIDDEN_PACKAGED_SWITCHES (+21 more)

### Community 28 - "LLM Settings Tests"
Cohesion: 0.10
Nodes (30): zod, isLlmError(), LlmRequest, AiSettingsSchema, defaultSettings(), ALL, CANARY, INJECTION (+22 more)

### Community 29 - "Claude Provider"
Cohesion: 0.10
Nodes (30): ClaudeEffort, ClaudeProvider, ContentBlock, CreateParams, httpCause(), mapSdkError(), ProviderRequest, SILENT_LOGGER (+22 more)

### Community 30 - "Tracker Guard Findings"
Cohesion: 0.05
Nodes (44): M1 Retest A2 Findings, B1-RA2-01 Zip guard and JSZip disagree on entry names, B1-RA2-02 Guard ignores styles.xml and shared-string refs, B1-RA2-03 Whole-column Status dropdown makes tracker too large, B1-RA2-04 x14:dataValidation reported corrupt, B1-RA2-06 Free-text phrase before province becomes city, B1-B06 Tracker.xlsx zip bomb exhausts main memory, startTag() (+36 more)

### Community 31 - "Tracker File Safety"
Cohesion: 0.08
Nodes (34): B1-RA06 Hard-linked Tracker.xlsx copied to backup, B1-B07 Tracker.xlsx symlink copies target into backup, ROZGAR_ID_RE, TRACKER_FILE_NAME, TRACKER_NUMBERS_NAME, ExcelWorkerOptions, createNodeTrackerFs(), TrackerFileStat (+26 more)

### Community 32 - "Apply DOM Guard"
Cohesion: 0.06
Nodes (24): DomElement, DomEvent, DomWindow, armSubmitBlocker(), BlockerArgs, ClickPurpose, ClickVerdict, InspectArgs (+16 more)

### Community 33 - "Prose Check Tests"
Cohesion: 0.06
Nodes (35): SENSITIVE_STATEMENT, DraftCheckInput, GroundingIssue, anyCitationKeeps(), citableIds(), src, toInput(), WHOLE (+27 more)

### Community 34 - "Resume Service API"
Cohesion: 0.11
Nodes (40): CompileOptions, DetectOptions, ImportOptions, TexImport, createResumeService(), ResumeServiceOptions, accented(), ACCENTS (+32 more)

### Community 35 - "Wipe"
Cohesion: 0.08
Nodes (28): B1-RB2-06 close() throwing after wipe confirm leaves app stuck, B1-RB04 Secret written during wipe survives, WIPE_DESCRIPTION, wipeLocalData(), createWipeHandler(), WIPE_CANCELLED_MESSAGE, WIPE_RESETTING_MESSAGE, WipeGate (+20 more)

### Community 36 - "SQLCipher Client"
Cohesion: 0.12
Nodes (25): vitest, applyKey(), DatabaseOpenError, initDatabase(), openDatabase(), OpenDatabaseOptions, RozgarDb, SqliteConnection (+17 more)

### Community 37 - "Letter Framing"
Cohesion: 0.06
Nodes (36): assembleLetter(), CLAIM_TOKENS, CLOSINGS, DOT_ABBREVIATIONS, LEADING_ABBREVIATIONS, LetterFraming, letterFraming(), motivationParagraph() (+28 more)

### Community 38 - "Ingestion Cleaning"
Cohesion: 0.08
Nodes (37): B1-RA2-07 Cleaning deletes ZWNJ/ZWJ needed by Persian/Indic, B1-RA04 Default-ignorable code points survive cleaning, B1-A07 Unicode tag chars survive ingestion cleaning, decodeReadme(), fetchGithubCandidates(), GITHUB_API, isRateLimited(), languageShares() (+29 more)

### Community 39 - "TeX Importer"
Cohesion: 0.14
Nodes (39): Draft, classifyHeading(), EntryParse, findTopLevel(), HeaderResult, HeadingKind, headingKind(), HeadingParse (+31 more)

### Community 40 - "Zip Bomb Tests"
Cohesion: 0.08
Nodes (29): resolveTrackerWorker(), checkZipBomb(), CANONICAL, DvModel, editPart(), editZip(), FixtureOpts, realisticTracker() (+21 more)

### Community 41 - "Adzuna Source"
Cohesion: 0.10
Nodes (37): ADZUNA_API, AdzunaResultSchema, AdzunaSearch, AdzunaSourceOptions, createAdzunaSource(), normalizeAdzuna(), PageSchema, str (+29 more)

### Community 42 - "Aggregator Paging"
Cohesion: 0.10
Nodes (30): fetchPaged(), PagedOptions, PagedSpec, PageResult, BoardPayload, BoardRef, BoardSpec, fetchBoards() (+22 more)

### Community 43 - "Application Repo & Sync"
Cohesion: 0.06
Nodes (13): ApplicationRepo, Services, createTrackerSync(), STOP_REASONS, SUBMITTED, SyncReport, SyncTrigger, TrackerSync (+5 more)

### Community 44 - "ATS Text Check"
Cohesion: 0.08
Nodes (36): AtsOptions, check(), checkAts(), digits(), evaluate(), iconCodePoints(), normalizeText(), ExtractOptions (+28 more)

### Community 45 - "tailoring (45)"
Cohesion: 0.09
Nodes (38): allowedSkills(), bulletLine(), byOrder(), clipText(), headingLine(), HEADINGS, isSupplementary(), one() (+30 more)

### Community 46 - "ingest (46)"
Cohesion: 0.10
Nodes (26): ContentItemSchema, FakeRoute, services(), BELL, BIDI, ESC, FORBIDDEN, LRI (+18 more)

### Community 47 - "scheduler (47)"
Cohesion: 0.08
Nodes (17): RunTrigger, StartResult, createScheduler(), arm(), due(), launch(), runDue(), nextSlot() (+9 more)

### Community 48 - "pipeline (48)"
Cohesion: 0.08
Nodes (36): CanadaVerdict, classifyPhrase(), classifyToken(), CANADA_NAMES, CANADIAN_CITIES, CityEntry, FOREIGN_CITIES, FOREIGN_REGIONS (+28 more)

### Community 49 - "scoring (49)"
Cohesion: 0.12
Nodes (30): jobHash(), JobLike, jobPromptText(), MAX_JOB_DESCRIPTION_CHARS, cleanSkill(), computeMatch(), isStop(), MatchResult (+22 more)

### Community 50 - "keytest (50)"
Cohesion: 0.07
Nodes (30): ENV, main(), Smoke checks README, KeyTestHandlerDeps, registerKeyTestHandlers(), ADZUNA_SEARCH_URL, ANTHROPIC_MODELS_URL, ANTHROPIC_VERSION (+22 more)

### Community 51 - "sources (51)"
Cohesion: 0.09
Nodes (31): WorkplaceHint, workplaceHint(), assembleJob(), ASHBY_API, ashbyId(), AshbyPostingSchema, createAshbySource(), normalizeAshby() (+23 more)

### Community 52 - "content (52)"
Cohesion: 0.11
Nodes (22): ContentHandlerDeps, registerContentHandlers(), userError(), importMasterTex(), MAX_TEX_BYTES, mergeTexImport(), readTexFileCapped(), same() (+14 more)

### Community 53 - "contracts (53)"
Cohesion: 0.07
Nodes (27): CONTENT_SECTIONS, ContentFieldsSchema, ContentItem, ContentItemCreateInput, ContentItemCreateSchema, ContentItemId, ContentItemPatchSchema, ImportResultSchema (+19 more)

### Community 54 - "m1-fixer3 (54)"
Cohesion: 0.09
Nodes (27): newWorkbook(), bomb(), excelWorker, file, loose, noLimits, out, svc (+19 more)

### Community 55 - "ingest (55)"
Cohesion: 0.09
Nodes (24): RFC-9309, B1-RA2-05 robots budget stops ordinary large files, B1-RA02 robots rule cap fails open, B1-RA05 robots work budget too tight, B1-A08 robots.txt matching cost unbounded, looksLikeSpaShell(), ALLOW_ALL, compileRule() (+16 more)

### Community 56 - "discovery (56)"
Cohesion: 0.07
Nodes (8): AppliedIndex, SeedCompany, BOARD_FACTORIES, BOARD_SOURCES, Collected, CurrentRun, Progress, BoardAtsType

### Community 57 - "net-guard (57)"
Cohesion: 0.10
Nodes (31): CLOSE_WATCHDOG_MS, describeAttempts(), diagnoseAndKill(), ensureBrowserProxy(), ensureProxy(), guardedBrowserArgs(), guardedLaunchOptions(), INFO_KINDS (+23 more)

### Community 58 - "discovery (58)"
Cohesion: 0.10
Nodes (26): buildAppliedIndex(), SEED_COMPANIES, seedRegistry(), ADZUNA_CATEGORY, adzunaSearches(), expandSearches(), joobleSearches(), PROVINCE_NAMES (+18 more)

### Community 59 - "applications (59)"
Cohesion: 0.07
Nodes (7): ApplicationHandlerDeps, MAX_PENDING_CONFIRMATIONS, ApplicationService, ApplyService, FillContext, Harness, Wired

### Community 60 - "ingest (60)"
Cohesion: 0.14
Nodes (21): INGEST_ERROR_CODES, IngestError, IngestErrorCode, isIngestError(), GithubIngestOptions, MergeOptions, MergeOutcome, PortfolioIngestOptions (+13 more)

### Community 61 - "ingest (61)"
Cohesion: 0.13
Nodes (25): fromHttpError(), canonical(), groupKey(), IngestCandidates, isProtected(), mergeCandidates(), mergeSupplementary(), sameItem() (+17 more)

### Community 62 - "perf (62)"
Cohesion: 0.14
Nodes (25): MAX_ROBOTS_CHARS, CAL_TEXT, CALIBRATION_REFERENCE_MS, calibrationLoop(), expectDurationWithin(), expectWithinBudget(), expectWithinBudgetAsync(), factorOf() (+17 more)

### Community 63 - "tailoring (63)"
Cohesion: 0.09
Nodes (26): TailorDraft, close(), COUNT_END, COUNT_SKIP, extractNumbers(), kindAfter(), MAGNITUDES, MULT (+18 more)

### Community 64 - "packaged.spec (64)"
Cohesion: 0.07
Nodes (12): KEYCHAIN, Result, KEYCHAIN, Run, dir, GUARD, root, RFC-5737 (+4 more)

### Community 65 - "repos (65)"
Cohesion: 0.08
Nodes (5): DiscoveryHandlerDeps, registerDiscoveryHandlers(), DiscoveryService, JobRepo, Scheduler

### Community 66 - "gmail (66)"
Cohesion: 0.12
Nodes (25): RFC-7009, buildAuthUrl(), CLIENT_ID_PATTERN, CLIENT_SECRET_PATTERN, exchangeCode(), GMAIL_SCOPES, GOOGLE_AUTH_URL, GOOGLE_REVOKE_URL (+17 more)

### Community 67 - "m2-testerA-launch (67)"
Cohesion: 0.13
Nodes (16): targets(), launch(), launch(), queue(), r(), appRoot, clearGuardAttempts(), guardActive() (+8 more)

### Community 68 - "ats-mock-server (68)"
Cohesion: 0.10
Nodes (17): FORMS, appRoot, excel(), queue(), r(), TrackerRow, trackerRows(), ATS_FIXTURES (+9 more)

### Community 69 - "electron-builder.yml (69)"
Cohesion: 0.08
Nodes (26): afterPack, appId, asar, copyright, directories, buildResources, output, dmg (+18 more)

### Community 70 - "ingest (70)"
Cohesion: 0.14
Nodes (20): block(), dropCodeFences(), EM_AFTER, forwardFinder(), inline(), isTableSeparator(), isWs(), markdownToText() (+12 more)

### Community 71 - "contracts (71)"
Cohesion: 0.09
Nodes (21): isRemote(), patchEnablesCloudAi(), DISCOVERY_SOURCE_IDS, RoleFamilySchema, LLM_TASKS, CLAUDE_MODEL_IDS, ClaudeModelId, ClaudeModelIdSchema (+13 more)

### Community 72 - "gmail (72)"
Cohesion: 0.11
Nodes (22): RFC-8252, GMAIL_ERROR_CODES, GmailError, GmailErrorCode, CallbackResult, DEFAULT_CALLBACK_TIMEOUT_MS, LOOPBACK_HOST, LoopbackReceiver (+14 more)

### Community 73 - "ats (73)"
Cohesion: 0.16
Nodes (26): Greenhouse/Lever/Ashby fillers, Confirmation detection, Ashby Cohere application fixture, Cohere application limits notice, Ashby Submit Application button, Ashby work authorization/sponsorship questions, Ashby Wealthsimple application fixture, Interview Recording Consent field (+18 more)

### Community 74 - "fake-google (74)"
Cohesion: 0.14
Nodes (22): main(), memoryKeyWrapper(), createGmailTokenStore(), GMAIL_COMPOSE_SCOPE, BrowserOptions, createFakeGoogle(), browser(), FAKE_CLIENT (+14 more)

### Community 75 - "log (75)"
Cohesion: 0.09
Nodes (22): Accept, ADDRESS_PATTERNS, BARE_PHONE_PATTERNS, Classified, classify(), digitCache, EMAIL_PATTERN, genericSalary() (+14 more)

### Community 77 - "sources (77)"
Cohesion: 0.12
Nodes (21): RFC-4180, ApplyFilterOptions, FilterableJob, hintCountry(), fold(), foldWords(), hasPhrase(), collect() (+13 more)

### Community 78 - "M2 (78)"
Cohesion: 0.12
Nodes (23): M2 Bug Ledger, B2-06 Grounding False-Rejection Rate, B2-08 E2E Run Reached Real Internet, B2-11 Screening Questions Not Captured Before Prepare, B2-A01 Status Monotonic (Applied never reverts), B2-E05 Unlisted Brand Skills As Employer, B2-F01 Pool Skill As Employer Name, B2-FA04 Intermittent Startup Hang Under Load (+15 more)

### Community 79 - "contracts-m0-round2-fixes.test (79)"
Cohesion: 0.11
Nodes (14): drizzle-kit@0.31.11, drizzle-kit, schema, PreparedApplicationSchema, companyNameKey(), CompanyNameKeySchema, company(), Db (+6 more)

### Community 80 - "tracker (80)"
Cohesion: 0.15
Nodes (19): exceljs, TRACKER_COLUMNS, trackerRowIdFor(), defuseFormula(), EXCEL_MAX_CELL_CHARS, safeCellText(), safeHyperlink(), stripXmlInvalid() (+11 more)

### Community 81 - "resume (81)"
Cohesion: 0.08
Nodes (20): ParsedList, TexImportError, ContentSectionTemplate, ContentSectionTemplateSchema, EntryTemplateSchema, ListTemplate, ListTemplateSchema, raw (+12 more)

### Community 82 - "gmail (82)"
Cohesion: 0.11
Nodes (18): RFC-7636, OAuthClient, codeChallengeS256(), createCodeVerifier(), createState(), DraftSchema, GMAIL_API, GMAIL_DRAFTS_URL (+10 more)

### Community 83 - "log (83)"
Cohesion: 0.10
Nodes (10): KeyTesterDeps, Logger, LoggerOptions, Redactor, SecretsHandlerDeps, SecretsStore, SecretsWriter, SettingsHandlerDeps (+2 more)

### Community 84 - "M0 (84)"
Cohesion: 0.11
Nodes (21): M0 Bug Ledger, app.openExternal gated channel (rate-limited, confirm dialog), app://rozgar privileged custom scheme, B0-01: Content pool has no create/remove channels, M0 Retest B Findings, Allowlist breadth as silent exfiltration channel, B0-RB01: app.openExternal allows loopback/private/link-local hosts, M0 Tester B Findings (+13 more)

### Community 85 - "M1 (85)"
Cohesion: 0.14
Nodes (21): M1 Bug Ledger, B1-01 ai.claudeModelByTask Setting, B1-02 pdf.js Worker (deferred M3), B1-03 @napi-rs/canvas Exclusion (deferred M4), B1-04 Tracker Worker Isolation (utilityProcess), B1-06 TeX Compile Dir Sweep Race, B1-B06 Tracker XLSX Bomb (Normalize-then-Parse), Shared Perf Timing Helper (tests/helpers/perf.ts) (+13 more)

### Community 86 - "tracker (86)"
Cohesion: 0.23
Nodes (21): isLockError(), ConcurrentEdit, createTrackerService(), backUp(), checkNumbers(), corrupt(), currentPath(), fsCall() (+13 more)

### Community 87 - "launch-switches (87)"
Cohesion: 0.13
Nodes (14): refusedPackagedSwitch(), ALLOWED_PACKAGED_SWITCHES, AllowedSwitch, firstDisallowedSwitch(), firstForbiddenEnv(), FORBIDDEN_PACKAGED_ENV, isSwitchLike(), REVIEWED_HARMLESS_PACKAGED_ENV (+6 more)

### Community 88 - "tracker (88)"
Cohesion: 0.15
Nodes (20): Action, attributes(), Corrupt, decodeXmlText(), escapeXml(), isSpace(), MAX_TAG_CHARS, NO_HANDLER (+12 more)

### Community 89 - "tracker (89)"
Cohesion: 0.15
Nodes (16): TooLarge, canonicalTag(), CellReader, centralDirectory(), checkEntries(), checkName(), classify(), droppedContent() (+8 more)

### Community 90 - "tracker (90)"
Cohesion: 0.15
Nodes (10): Budget, inflateCounting(), PartWriter, repack(), inflate(), part(), resolve(), stylesHandler() (+2 more)

### Community 91 - "tracker (91)"
Cohesion: 0.10
Nodes (14): CellKind, RepackUsage, cellXml(), Gen, KIND, letters(), load(), originalLoads() (+6 more)

### Community 92 - "gmail (92)"
Cohesion: 0.18
Nodes (18): RFC-2045, RFC-2047, RFC-5322, base64Lines(), buildMimeMessage(), DraftAttachment, encodeHeaderValue(), invalid() (+10 more)

### Community 93 - "M2 (93)"
Cohesion: 0.13
Nodes (18): Rozgar Session Handoff, B2-03 HttpClient.postForm for OAuth, B2-07 applications.pendingConfirmations Channel, B2-A04 Fuzzy Answer Match Crosses Distinct Terms, B2-B07 Disconnect Forgets Unrevoked Token, M2-3 Apply Orchestrator Notes, Submit Confirmation Watcher, createApplyService (+10 more)

### Community 94 - "M2 (94)"
Cohesion: 0.14
Nodes (20): M2-0b Core carry-overs card, B1-08 wipe.spec DIPS flake, B1-RC03 script-aware name word boundaries, B1-RC04 phone separators and phrase inflections, B1-RC05 NODE_COMPILE_CACHE forbidden packaged env, FORBIDDEN_PACKAGED_ENV, M2-4 Gmail, key tests, re-auth card, Gmail OAuth (PKCE, loopback, gmail.compose) (+12 more)

### Community 95 - "resume (95)"
Cohesion: 0.13
Nodes (20): ACCENT_MARKS, bold(), commentStart(), DECLARATIONS, Decoded, decodeInner(), decodeMath(), DecodeState (+12 more)

### Community 96 - "contracts (96)"
Cohesion: 0.14
Nodes (16): B0-A08: IpcError.issues never reaches the renderer, IpcResult error envelope + parseIpcError, IpcRouter, buildApi(), clip(), formatIpcErrorMessage(), IPC_ERROR_CODES, IPC_ERROR_PREFIX (+8 more)

### Community 97 - "m2-testerA-final.spec (97)"
Cohesion: 0.12
Nodes (6): connectGmail(), pending(), queue(), r(), setLimits(), T

### Community 98 - "tsconfig.base.json (98)"
Cohesion: 0.10
Nodes (19): compilerOptions, esModuleInterop, exactOptionalPropertyTypes, forceConsistentCasingInFileNames, isolatedModules, module, moduleResolution, noEmit (+11 more)

### Community 99 - "llm (99)"
Cohesion: 0.17
Nodes (15): main(), createLlmGateway(), claudeProvider(), ollamaProvider(), record(), resolve(), isRemote(), CLAUDE_PRICING_USD_PER_MTOK (+7 more)

### Community 100 - "pipeline (100)"
Cohesion: 0.12
Nodes (17): ADMIN, classifyWords(), INTERN, JUNIOR, MID, NEW_GRAD, NOT_SENIOR, SALES (+9 more)

### Community 101 - "M0 (101)"
Cohesion: 0.12
Nodes (17): B0-RA01: Prepared application cannot be re-opened, M0 Tester A Findings, B0-A02: No IPC channel to save edits before fill, B0-A03: No contracts for observability screens and AI preview, B0-A04: LlmResponse does not report model or cache usage, B0-A05: JobSource cannot express Job Bank employer discovery, B0-A07: company->job cascade vs job->application restrict, B0-A11: HttpClient exposes only bodies (+9 more)

### Community 102 - "M1 (102)"
Cohesion: 0.15
Nodes (15): M1-6 Ingestion Notes, M1-2 Job Sources Notes, ReportingJobSource / SourceFetchReport, Verified Greenhouse/Lever/Ashby seed slugs, M1-3 Resume Pipeline Notes, ATS checks (9 checks), createResumeService().build, M1-1 Security Core Card (+7 more)

### Community 103 - "repos (103)"
Cohesion: 0.12
Nodes (8): match, createJobRepo(), getMany(), JobUpsertInput, JobUpsertResult, QueueCandidate, Row, toJobRecord()

### Community 104 - "M2 (104)"
Cohesion: 0.14
Nodes (15): Wipe Gate (B1-RB04), B2-02 Tracker Host to utilityProcess, B2-A03 Atomic Soft Cap Reservation (reserveFill), B2-B06 One Re-auth Approval Covers Different Action, B2-B11 Unbounded Registry Growth, M2-1 Discovery Notes, createDiscoveryService, createScheduler (+7 more)

### Community 105 - "package.json (105)"
Cohesion: 0.12
Nodes (16): devDependencies, @anthropic-ai/sdk@1.7.0, electron-builder@26.18.0, @electron/fuses@1.8.0, electron-vite@6.0.0, exceljs@4.4.0, @types/node@24.19.2, @types/react-dom@19.3.0 (+8 more)

### Community 106 - "apply.spec (106)"
Cohesion: 0.16
Nodes (8): expectNotSubmitted(), inPageSubmitClicks(), createHarness(), preparedContext(), syntheticProfile(), fakePage(), fillMock, rig()

### Community 107 - "package.json (107)"
Cohesion: 0.13
Nodes (14): author, description, @types/react@19.3.0, typescript@6.0.3, engines, node, license, main (+6 more)

### Community 108 - "ingest (108)"
Cohesion: 0.21
Nodes (14): firstParagraph(), MAX_REF, slug(), atxHeadingText(), classify(), decodeTextFile(), decodeUtf8(), Line (+6 more)

### Community 109 - "settings (109)"
Cohesion: 0.20
Nodes (12): drizzle-orm, appSetting, createSettingsStore(), get(), persist(), deleteStoredSettings(), rowKey(), Section (+4 more)

### Community 110 - "llm (110)"
Cohesion: 0.28
Nodes (11): B1-B02 Repair retry quotes model text outside fence, defOf(), expand(), issueMessage(), issuesOf(), num(), repairNote(), schemaPath() (+3 more)

### Community 111 - "M2 (111)"
Cohesion: 0.23
Nodes (9): B2-E01 Letter Framing Injection via Posting Values, B2-G02 Number + Unit Must Match, M2-2 Tailoring Notes, CitedSentenceSchema, Content-Word Budget (prose-words.ts), Draft Checker (draft-check.ts), Profile.letterMotivation, letterFraming / postingValue (+1 more)

### Community 112 - "M2 (112)"
Cohesion: 0.17
Nodes (12): M2-0a Tracker carry-overs card, B1-RC01 cell type canonicalization, B1-RC02 range element budget, buildRedactionRules(profile), buildRequest(applicationId, task), M2-5 Application flow card, M2 exit end-to-end test, Main wiring in src/main/index.ts (+4 more)

### Community 113 - "gmail (113)"
Cohesion: 0.23
Nodes (6): GmailHandlerDeps, registerGmailHandlers(), settingsGmailStatus(), toIpcError(), GmailService, GmailStatus

### Community 114 - "M2 (114)"
Cohesion: 0.23
Nodes (12): M2-1 Discovery card, Company registry, companyNameKey, Review queue capped by dailySoftCap, dedupeJobs, Discovery run pipeline, fetchWithReport, Repositories (companies, jobs, discovery runs, validators, quota) (+4 more)

### Community 115 - "M2 (115)"
Cohesion: 0.21
Nodes (8): M2-2 Tailoring card, ContentStore, Cover letter and screening answers, GroundingIssue, MockProvider, Tailoring (tailor task), prepare(jobId), PointClickCare MLOps screening questions

### Community 116 - "package.json (116)"
Cohesion: 0.17
Nodes (11): NO_GMAIL_SEND, eslint@10.14.0, @eslint/js@10.0.1, eslint-plugin-react-hooks@7.1.1, globals@17.14.0, typescript-eslint@8.72.2, eslint, @eslint/js (+3 more)

### Community 117 - "package.json (117)"
Cohesion: 0.17
Nodes (12): scripts, build, check, db:generate, dev, dist:mac, dist:win, lint (+4 more)

### Community 118 - "log (118)"
Cohesion: 0.17
Nodes (11): BUILTIN_PATTERNS, collapse(), CLOUD_PII_PATTERNS, currencyCodeAt(), digitValue(), foldDigit(), isDigitAt(), isWordAt() (+3 more)

### Community 119 - "tracker (119)"
Cohesion: 0.27
Nodes (3): localName(), TagHandler, XmlRewriter

### Community 120 - "ats (120)"
Cohesion: 0.33
Nodes (10): el(), init(), setupAshbySubmit(), setupCombobox(), close(), open(), show(), setupEnterManually() (+2 more)

### Community 121 - "M1 (121)"
Cohesion: 0.20
Nodes (11): M1 Retest A Findings, B1-RA01 Markdown line regexes O(n^2) on Unicode whitespace, B1-RA03 Canada / Remote US becomes remote_ca, M1 Tester A Findings, B1-A01 Portfolio SPA-shell regex quadratic, B1-A02 Text-file ATX heading regex O(n^2), B1-A04 Remote US/Canada loses remote type, B1-A05 Description-only supplementary items render empty (+3 more)

### Community 122 - "M1 (122)"
Cohesion: 0.22
Nodes (11): M1 Retest B Findings, B1-RB01 PII patterns quadratic on digit groups, B1-RB02 Redaction leaks salary/phone spellings, B1-RB03 Over-redaction strips achievements, B1-RB06 Packaged build accepts --gpu-launcher, M1 Tester B Findings, B1-B01 htmlToText quadratic on nested tags, B1-B03 Cloud redaction misses phone/salary spellings (+3 more)

### Community 123 - "src (123)"
Cohesion: 0.22
Nodes (8): react@19.3.1, react-dom@19.3.1, react, react-dom, App(), NAV_ITEMS, NavItem, container

### Community 124 - "m2-retestB (124)"
Cohesion: 0.20
Nodes (9): code(), e2e, PRELOAD, root, specs, src(), RFC-5737, RFC-6761 (+1 more)

### Community 125 - "M1 (125)"
Cohesion: 0.27
Nodes (9): B1-RC05 NODE_COMPILE_CACHE Honoured, M1-1 Security Core Notes, NODE_COMPILE_CACHE Residual Risk, Electron Fuses (after-pack.cjs), SQLCipher Encrypted DB, FORBIDDEN_PACKAGED_ENV, Hardened Runtime Ad-hoc Signature, Packaged Launch Switch Allowlist (+1 more)

### Community 126 - "M2 (126)"
Cohesion: 0.22
Nodes (8): M2-3 Apply orchestrator card, applications.fill handler, Browser host (playwright-core, system Chrome/Edge, dedicated profile), Prepare-only for Workday/LinkedIn/Indeed, Selector-health check, createDraft, Application service, markApplied

### Community 127 - "log (127)"
Cohesion: 0.33
Nodes (8): createLogger(), make(), rotate(), sanitize(), sanitizeFields(), write(), normKey(), ensurePrivateDir()

### Community 128 - "log (128)"
Cohesion: 0.27
Nodes (10): bareSmall(), findSalarySpans(), findWordAmountSpans(), isAmount(), kRangeEnd(), matchesAmount(), mergeSpans(), rangeEndLike() (+2 more)

### Community 129 - "log (129)"
Cohesion: 0.20
Nodes (7): PiiKind, replacePattern(), replacePii(), replaceSpans(), KEY_IN_PATH, PII_TAG, SECRET_PATTERNS

### Community 131 - "tsconfig.web.json (131)"
Cohesion: 0.20
Nodes (9): compilerOptions, composite, jsx, lib, tsBuildInfoFile, types, extends, include (+1 more)

### Community 132 - "net-guard (132)"
Cohesion: 0.22
Nodes (6): childProcess, dns, fs, MARK, net, { syncBuiltinESMExports }

### Community 133 - "tracker-worker.spec (133)"
Cohesion: 0.22
Nodes (6): appRoot, outMain, workerFile, hook, require, root

### Community 134 - "tsconfig.node.json (134)"
Cohesion: 0.22
Nodes (8): compilerOptions, composite, lib, tsBuildInfoFile, types, extends, include, ./tsconfig.base.json

### Community 135 - "tsconfig.test.json (135)"
Cohesion: 0.22
Nodes (8): compilerOptions, composite, lib, tsBuildInfoFile, types, extends, include, ./tsconfig.base.json

### Community 136 - "M1 (136)"
Cohesion: 0.32
Nodes (6): M1-4 LLM Gateway Notes, buildRedactionRules(profile), createLlmGateway, LlmError Codes, createScoringService, createTailoringService

### Community 137 - "ingest (137)"
Cohesion: 0.36
Nodes (8): Content pool (structured resume items with source refs), Ingestion (GitHub, portfolio fetch, text file), Portfolio Fixture index.html, Portfolio Fixture robots.txt, SPA Shell Portfolio Fixture, Weather Case Study Portfolio Fixture, Textfile Ingest Fixture (notes.md), Textfile Ingest Fixture (plain.txt)

### Community 138 - "package.json (138)"
Cohesion: 0.25
Nodes (8): dependencies, better-sqlite3-multiple-ciphers@13.0.3, drizzle-orm@0.45.4, pdfjs-dist@6.4.299, playwright-core@1.65.0, zod@4.6.7, better-sqlite3-multiple-ciphers, pdfjs-dist

### Community 139 - "M1 (139)"
Cohesion: 0.29
Nodes (7): after-pack.cjs (electron-builder afterPack hook), M1 Retest B2 Findings, B1-RB2-01 Phone patterns mask salary/date ranges, B1-RB2-02 Profile salary leaks in natural spellings, B1-RB2-03 Profile value substring of redaction tag breaks requests, B1-RB2-04 Profile values match exact whitespace only, B1-RB2-05 Env vars change packaged build behaviour

### Community 140 - "net-guard (140)"
Cohesion: 0.33
Nodes (5): electron@45.3.0, electron, fs, MARK, path

### Community 141 - "supply-chain.test (141)"
Cohesion: 0.33
Nodes (4): lock, LockPkg, pkg, root

## Ambiguous Edges - Review These
- `SQLCipher Encrypted DB` → `B2-B07 Disconnect Forgets Unrevoked Token`  [AMBIGUOUS]
  docs/loop/M2/bugs-testerB.md · relation: conceptually_related_to

## Knowledge Gaps
- **75 isolated node(s):** `RFC-9309`, `RFC-1918`, `RFC-4180`, `./tsconfig.base.json`, `./tsconfig.base.json` (+70 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 1623 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **7 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `vitest` connect `SQLCipher Client` to `Cited Letter Grounding`, `ATS Form Filling`, `Re-auth Gate`, `Hardened HTTP Client`, `tracker-worker.spec (133)`, `Job Pipeline & Dedupe`, `Contract Validation (M0)`, `TeX Compile Sandbox`, `ATS Adapters & Confirmation`, `Resume & Scoring Services`, `Tailoring Test Fixtures`, `Application Contracts`, `Application Artifacts`, `supply-chain.test (141)`, `Node Built-ins`, `Core Bootstrap & Secrets`, `gmail (145)`, `PII Redaction`, `Apply Service Wiring`, `Board Registry & Discovery`, `Application Repo Tests`, `Electron Hardening`, `IPC Router`, `Tracker utilityProcess Host`, `LLM Errors & Providers`, `Source Test Fixtures`, `LLM Settings Tests`, `Claude Provider`, `Tracker File Safety`, `Apply DOM Guard`, `Prose Check Tests`, `Resume Service API`, `Wipe`, `Letter Framing`, `Ingestion Cleaning`, `Zip Bomb Tests`, `Adzuna Source`, `Application Repo & Sync`, `ATS Text Check`, `ingest (46)`, `scheduler (47)`, `pipeline (48)`, `scoring (49)`, `keytest (50)`, `sources (51)`, `contracts (53)`, `m1-fixer3 (54)`, `ingest (55)`, `discovery (56)`, `discovery (58)`, `perf (62)`, `tailoring (63)`, `packaged.spec (64)`, `ingest (70)`, `fake-google (74)`, `contracts.test (76)`, `contracts-m0-round2-fixes.test (79)`, `tracker (80)`, `resume (81)`, `launch-switches (87)`, `tracker (91)`, `gmail (92)`, `llm (99)`, `pipeline (100)`, `package.json (105)`, `apply.spec (106)`, `package.json (107)`, `settings (109)`, `llm (110)`, `log (118)`, `m2-retestB (124)`?**
  _High betweenness centrality (0.163) - this node is a cross-community bridge._
- **What connects `RFC-9309`, `RFC-1918`, `RFC-4180` to the rest of the system?**
  _75 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Cited Letter Grounding` be split into smaller, more focused modules?**
  _Cohesion score 0.03416252072968491 - nodes in this community are weakly interconnected._
- **Why does `M0 Foundation Task Card` connect `Design & Security Specs` to `contracts (96)`, `M0 (101)`, `keytest (50)`, `M0 (84)`, `IPC Router`, `Main Process Wiring`?**
  _High betweenness centrality (0.054) - this node is a cross-community bridge._
- **Should `ATS Form Filling` be split into smaller, more focused modules?**
  _Cohesion score 0.04728317659352142 - nodes in this community are weakly interconnected._
- **Why does `zod` connect `LLM Settings Tests` to `Application Contracts`, `Contract Validation (M0)`, `package.json (138)`, `Board Registry & Discovery`, `Core Bootstrap & Secrets`, `PII Redaction`, `LLM Errors & Providers`, `IPC Router`, `Claude Provider`, `Tracker File Safety`, `SQLCipher Client`, `Adzuna Source`, `Aggregator Paging`, `ATS Text Check`, `tailoring (45)`, `scoring (49)`, `sources (51)`, `contracts (53)`, `gmail (66)`, `contracts (71)`, `contracts.test (76)`, `resume (81)`, `gmail (82)`, `llm (99)`, `package.json (107)`, `llm (110)`?**
  _High betweenness centrality (0.033) - this node is a cross-community bridge._

### Low-confidence Hints
_AMBIGUOUS edges — the extractor was unsure. Verify before acting on these._

- **What is the exact relationship between `SQLCipher Encrypted DB` and `B2-B07 Disconnect Forgets Unrevoked Token`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._