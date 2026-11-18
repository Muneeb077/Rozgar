# Graph Report - Rozgar  (2026-11-17)

## Corpus Check
- 217 files · ~655,645 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 6009 nodes · 17270 edges · 173 communities (160 shown, 13 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 381 edges (avg confidence: 0.85)
- Token cost: 89,464 input · 0 output

## Community Hubs (Navigation)
- Tailoring Test Suites
- Resume Rendering & PDF
- Grounding & Rewrite Checks
- Discovery DB Schema & Repos
- Application Review UI
- Main Startup & Data Export
- Re-auth Gate & Prompts
- UI Kit & IPC Client
- Bootstrap, DB & Secrets
- Review Data Model
- Settings Screens
- LLM Gateway & Usage
- Company Registry
- Tailoring Service & Letter
- Content Ingest Contracts
- Job Source Adapters
- M3 Review E2E Flows
- Job & Common Contracts
- Form Field Matcher & Fill
- Renderer Unit Tests
- E2E Net Guard Expectations
- Applications Service
- LaTeX Compiler
- Posting Pipeline Classify
- Key Wrapping & Logging
- Profile Screen
- App Notices & Readiness
- PII Detection
- M2 Integration Retests
- Draft Prose Checks
- Discovery Integration Tests
- GitHub & Portfolio Import
- Screening Answers
- Apply Service & Adapters
- Fake Anthropic & LLM Security
- LLM Redaction
- IPC Router
- Number Grounding
- Excel Worker Host
- System & Security Design Docs
- Source Test Helpers
- Tracker Workbook
- Content Screen
- M2 Tester A E2E
- M3 Security Retests
- First-Run Onboarding
- M3 Tester A Harness
- Tracker Zip Guard
- No-Submit DOM Guard
- Discovery Service
- TeX Resume Importer
- Application Contracts
- Location Parsing
- Tracker Service
- Tailoring Prompts & Context
- Tracker Test Helpers
- Screening Question Capture
- E2E Net Guard
- IPC Contracts
- HTTP Client & Allowlist
- Tracker Sync
- Packaged App E2E
- Content Pool Store
- Discovery Scheduler
- Window Security & Protocol
- Ingest Service & Merge
- API Key Testing
- HTML to Text
- Review Queue Screen
- Robots.txt Parsing
- Approval
- Tracker Repack.test
- Board
- Settings
- Retestc.test
- Fake Transport
- Oauth
- Contracts M0 Round2 Fixes.test
- Applications Service 2
- BUGS
- Jobs
- M3 5 Flows.spec
- Logger
- Claude
- Electron Builder
- Scoring Service
- Ashby Cohere
- Ipc Channels
- Template
- Grounding False Rejection.test
- Contracts.test
- Jobbank
- Text
- Loopback Server
- BUGS 2
- E2e Seams
- Browser
- Sanitize
- Transport
- Fake Google
- Tex Decode
- Tracker Service 2
- Xml Scan
- Zip Guard
- Zip Guard 2
- Repack Differential.test
- M3 4 Settings.spec
- Perf
- Bugs Testerb
- GMAIL
- M3 3 Content Profile.spec
- Mime
- Gmail Service
- BUGS 3
- Tsconfig.base
- Markdown
- Tsconfig.web
- Package
- Store
- Bugs Testera
- Worker Protocol
- Bugs Testerb 2
- BUGS 4
- Output
- Applications Service 3
- Gmail Handlers
- NOTES Apply
- NOTES Job Sources
- Package 2
- Job
- M2 5 Application Flow
- SYSTEM DESIGN
- NOTES Wiring
- M2 1 Discovery
- M2 2 Tailoring
- M3 0b Main Carryover
- REPORT
- Package 3
- Package 4
- Textfile
- Xml Scan 2
- Ats Mock
- Tracker Bombs.test
- E2e Net Guard.test
- NOTES Security Core
- M2 3 Apply
- Questions README
- Text 2
- Tracker Worker Probe
- Applied Filter
- Gmail Service 2
- Logger 2
- Tsconfig.node
- NOTES Llm Gateway
- M3 0c Review Data
- WORKFLOW
- SYSTEM DESIGN 2
- Package 5
- Http
- Ui README
- Ollama
- Wipe
- Supply Chain.test
- Package 6
- Wipe 2
- No Send.test
- Tsconfig
- Package 7
- Package 8
- Package 9
- Package 10
- Package 11
- Fixtures README

## God Nodes (most connected - your core abstractions)
1. `vitest` - 210 edges
2. `Button()` - 72 edges
3. `call()` - 70 edges
4. `Icon()` - 63 edges
5. `ContentItem` - 59 edges
6. `Logger` - 48 edges
7. `IpcHandlers` - 47 edges
8. `createTailoringService()` - 45 edges
9. `useAction()` - 45 edges
10. `zod` - 43 edges

## Surprising Connections (you probably didn't know these)
- `Hostile Script-Laden Portfolio Fixture` --conceptually_related_to--> `Ingestion (GitHub, portfolio fetch, text file)`  [INFERRED]
  tests/fixtures/ingest/portfolio/script-laden.html → docs/SYSTEM_DESIGN.md
- `accepted()` --calls--> `verifyTailoring()`  [EXTRACTED]
  tests/security/m2-exit/exit-tailoring.test.ts → src/main/tailoring/grounding.ts
- `accepted()` --calls--> `verifyTailoring()`  [EXTRACTED]
  tests/unit/tailoring/employer-context.test.ts → src/main/tailoring/grounding.ts
- `run()` --calls--> `verifyTailoring()`  [EXTRACTED]
  tests/unit/tailoring/skill-addition.test.ts → src/main/tailoring/grounding.ts
- `make()` --indirect_call--> `redactor()`  [INFERRED]
  src/main/log/logger.ts → tests/security/m1-retestC/retestC.test.ts

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Discovery-to-apply pipeline** — docs_system_design_scheduler, docs_system_design_discovery_service, docs_system_design_normalize_dedupe_filter, docs_system_design_match_scoring, docs_system_design_tailoring_engine, docs_system_design_latex_renderer, docs_system_design_ats_checker, docs_system_design_apply_orchestrator, docs_system_design_tracker_sync [EXTRACTED 1.00]
- **Packaged Launch Hardening** — docs_loop_m1_notes_security_core_launch_switch_allowlist, docs_loop_m1_notes_security_core_forbidden_packaged_env, docs_loop_m1_notes_security_core_electron_fuses, docs_loop_m1_notes_security_core_hardened_runtime [EXTRACTED 1.00]
- **Brand/Employer Grounding Bug Chain (R01-F01-X01-E05-G03)** — docs_loop_m2_bugs_b2_r01, docs_loop_m2_bugs_b2_f01, docs_loop_m2_bugs_b2_x01, docs_loop_m2_bugs_b2_e05, docs_loop_m2_bugs_b2_g03, docs_loop_m2_notes_tailoring_brand_name_rule [EXTRACTED 1.00]
- **AI cannot add unsupported claims** — docs_security_pii_redaction, docs_security_prompt_injection_defense, docs_security_grounding_verifier, docs_system_design_llm_gateway, docs_system_design_tailoring_engine [INFERRED 0.85]
- **Gmail draft connection flow** — docs_loop_m2_tasks_m2_4_gmail_keys_reauth_gmail_oauth, docs_loop_m2_tasks_m2_4_gmail_keys_reauth_createdraft, docs_loop_m2_tasks_m2_4_gmail_keys_reauth_reauthgate, docs_setup_gmail_gmail_compose_scope, docs_setup_gmail_desktop_oauth_client, docs_loop_m2_tasks_m2_4_gmail_keys_reauth_seven_day_refresh_expiry [INFERRED 0.85]
- **Cover Letter Hardening Rounds 3-6** — docs_loop_m2_bugs_round3_default_deny, docs_loop_m2_bugs_round4_structural, docs_loop_m2_bugs_round5_cited_sentences, docs_loop_m2_bugs_round6_content_word_budget, docs_loop_m2_notes_tailoring_letterframing, docs_loop_m2_notes_tailoring_cited_sentence_schema, docs_loop_m2_notes_tailoring_content_word_budget [INFERRED 0.85]
- **M2 prepare pipeline (score, tailor, ground, cover letter)** — docs_loop_m2_tasks_m2_5_application_flow_prepare, docs_loop_m2_tasks_m2_2_tailoring_match_scoring, docs_loop_m2_tasks_m2_2_tailoring_tailoring_engine, docs_loop_m2_tasks_m2_2_tailoring_grounding_verifier, docs_loop_m2_tasks_m2_2_tailoring_cover_letter_screening_answers, docs_loop_m2_tasks_m2_2_tailoring_createresumeservice [INFERRED 0.85]
- **Local/private host rejection hardening** — docs_loop_m0_bugs_testera_b0_a10, docs_loop_m0_bugs_retesta_b0_ra03, docs_loop_m0_bugs_retesta_b0_ra04, docs_loop_m0_bugs_retestb_b0_rb01, docs_loop_m0_bugs_retesta_ispublichostname [INFERRED 0.85]
- **Stop-before-submit enforcement** — docs_loop_m2_tasks_m2_3_apply_stop_before_submit_invariant, tests_fixtures_ats_readme_ats_mock_js, tests_fixtures_ats_greenhouse_hootsuite_submit_application_button, tests_fixtures_ats_lever_fullscript_btn_submit, tests_fixtures_ats_ashby_cohere_submit_application_button, docs_loop_m2_tasks_readme_never_submit_never_send_rule [INFERRED 0.85]
- **Tester B round-1 security findings fixed by M3-F1** — docs_loop_m3_bugs_b3_b01, docs_loop_m3_bugs_b3_b02, docs_loop_m3_bugs_b3_b03, docs_loop_m3_bugs_b3_b04, docs_loop_m3_bugs_b3_b05, docs_loop_m3_bugs_b3_07 [EXTRACTED 1.00]
- **M3 build waves A-D task cards** — docs_loop_m3_tasks_m3_0a_questions_tailoring, docs_loop_m3_tasks_m3_0b_main_carryover, docs_loop_m3_tasks_m3_0c_review_data, docs_loop_m3_tasks_m3_1_ui_foundation, docs_loop_m3_tasks_m3_2_application_review, docs_loop_m3_tasks_m3_3_content_profile, docs_loop_m3_tasks_m3_4_settings, docs_loop_m3_tasks_m3_5_onboarding_e2e [EXTRACTED 1.00]
- **Human-in-the-loop safeguards (approval, no submit, user review)** — docs_loop_m3_report_approval_gate, docs_loop_m3_user_checklist_never_submits_never_sends, docs_loop_workflow_never_click_submit, docs_loop_m3_bugs_user_edits_not_rechecked, docs_loop_m3_tasks_m3_2_application_review_application_review_screen [INFERRED 0.85]

## Communities (173 total, 13 thin omitted)

### Community 0 - "Tailoring Test Suites"
Cohesion: 0.03
Nodes (92): vitest, main(), createQuestionRepo(), BuildResult, createMemorySkillCache(), createScoringService(), extraction(), getEvidence() (+84 more)

### Community 1 - "Resume Rendering & PDF"
Cohesion: 0.04
Nodes (104): stopServices(), AtsOptions, check(), checkAts(), checkLetterAts(), digits(), evaluate(), evaluateLetter() (+96 more)

### Community 2 - "Grounding & Rewrite Checks"
Cohesion: 0.04
Nodes (108): cleanSkill(), computeMatch(), isStop(), LEXICON_KEYS, PoolEvidence, poolEvidence(), STOP_WORDS, BRAND_ROLE_NOUNS (+100 more)

### Community 3 - "Discovery DB Schema & Repos"
Cohesion: 0.03
Nodes (55): application, applicationQuestion, boardBacklog, boardProbe, boardValidator, company, discoveryRun, job (+47 more)

### Community 4 - "Application Review UI"
Cohesion: 0.08
Nodes (95): AiPreview(), AnswersTab(), ApplicationScreen(), ApplicationScreenProps, Phase, PhaseError(), Fixed(), LetterTab() (+87 more)

### Community 5 - "Main Startup & Data Export"
Cohesion: 0.03
Nodes (54): after-pack.cjs (electron-builder afterPack hook), B1-RB2-05 Env vars change packaged build behaviour, B1-RB2-06 close() throwing after wipe confirm leaves app stuck, B1-RB04 Secret written during wipe survives, B1-RB06 Packaged build accepts --gpu-launcher, B1-B04 Wipe leaves temp files and Chromium profile data, registerNoticeHandlers(), gmailNotRevokedNotice() (+46 more)

### Community 6 - "Re-auth Gate & Prompts"
Cohesion: 0.05
Nodes (62): main(), WIPE_DESCRIPTION, createWipeGate(), gateHandlers(), WipeOutcome, WipeResult, IpcHandlers, IpcSenderEvent (+54 more)

### Community 7 - "UI Kit & IPC Client"
Cohesion: 0.04
Nodes (78): react, FOCUS_RESYNC_MS, GROUP_HINT, GROUP_ORDER, groupByStatus(), LIST_POLL_MS, REASON, PENDING_POLL_MS (+70 more)

### Community 8 - "Bootstrap, DB & Secrets"
Cohesion: 0.05
Nodes (51): drizzle-orm, MAX_STORED_QUESTIONS, Core, CoreOptions, initCore(), StartupErrorMessage, WipeOptions, applyKey() (+43 more)

### Community 9 - "Review Data Model"
Cohesion: 0.05
Nodes (70): AnswerInput, AnswerRow, AnswersModel, AnswerSource, answerSource(), buildAnswers(), FileQuestion, HELP (+62 more)

### Community 10 - "Settings Screens"
Cohesion: 0.05
Nodes (59): RouteParamMap, AiPanelProps, ANTHROPIC_TERMS_URL, MODEL_IDS, add(), AiSettings, CLAUDE_MODEL_LABELS, DEFAULT_MODEL_BY_TASK (+51 more)

### Community 11 - "LLM Gateway & Usage"
Cohesion: 0.06
Nodes (53): ProviderRequest, LLM_ERROR_CODES, LlmError, LlmErrorCode, LlmErrorDetails, LlmOutputIssue, AiSettings, LLM_REQUEST_LIMITS (+45 more)

### Community 12 - "Company Registry"
Cohesion: 0.05
Nodes (40): adapterFor(), addBoardsWithinBudget(), ARCHIVED_BOARD_COOLDOWN_DAYS, compact(), createGrowthBudget(), drainBacklog(), growFromJobs(), GrowthBudget (+32 more)

### Community 13 - "Tailoring Service & Letter"
Cohesion: 0.05
Nodes (58): ResumeService, StructuredField, buildOnePage(), clone(), MAX_TRIM_ATTEMPTS, onlyPageOverflow(), TrimmedBuild, trimOnce() (+50 more)

### Community 14 - "Content Ingest Contracts"
Cohesion: 0.06
Nodes (47): selectAll(), CONTENT_SECTIONS, ContentFieldsSchema, ContentItemCreateInput, ContentItemId, ContentItemIdSchema, ContentItemSchema, ImportResultSchema (+39 more)

### Community 15 - "Job Source Adapters"
Cohesion: 0.07
Nodes (57): ADZUNA_API, AdzunaResultSchema, AdzunaSearch, AdzunaSourceOptions, createAdzunaSource(), normalizeAdzuna(), PageSchema, str (+49 more)

### Community 16 - "M3 Review E2E Flows"
Cohesion: 0.04
Nodes (32): playwright-core, FORMS, expectNotSubmitted(), inPageSubmitClicks(), appRoot, excel(), queue(), r() (+24 more)

### Community 17 - "Job & Common Contracts"
Cohesion: 0.04
Nodes (60): RFC-1918, M0 Retest A Findings, B0-RA02: JobRecord applyUrl/applyEmail optional vs nullable DB, B0-RA03: HttpsUrlSchema accepts LAN-only host names, B0-RA04: isPublicHostname fails open for unbracketed IPv6/shorthand IPv4, B0-RA05: Company name-key dedupe over-merges, isPublicHostname predicate (SSRF guard), B0-A01: Email-application jobs cannot be represented (+52 more)

### Community 18 - "Form Field Matcher & Fill"
Cohesion: 0.06
Nodes (50): clip(), comboboxOptions(), DEFAULT_FILL_TIMINGS, ESC(), FieldReport, FieldStatus, fillApplicationForm(), fillChoice() (+42 more)

### Community 19 - "Renderer Unit Tests"
Cohesion: 0.09
Nodes (46): @testing-library/react, App(), NAV_ITEMS, ReturnBar(), Shell(), ROUTES, PendingConfirmationsProvider(), usePendingConfirmations() (+38 more)

### Community 20 - "E2E Net Guard Expectations"
Cohesion: 0.08
Nodes (29): appRoot, consoleProblems, appRoot, MOCK_KEYCHAIN, KEYCHAIN, Result, appRoot, appRoot (+21 more)

### Community 21 - "Applications Service"
Cohesion: 0.07
Nodes (37): applicationDir(), ArtifactFile, displayFileName(), pruneRevisions(), sha256Hex(), writeRevision(), activityWindowStart(), checkLimits() (+29 more)

### Community 22 - "LaTeX Compiler"
Cohesion: 0.06
Nodes (46): B1-RB2-07 Second instance sweep deletes live TeX dir, B1-RB05 TeX disk cap misses burst between polls, activeDirs, classify(), CompileError, CompileErrorCode, CompileOptions, CompileResult (+38 more)

### Community 23 - "Posting Pipeline Classify"
Cohesion: 0.07
Nodes (53): B1-A03 Dedupe misses legal-suffix company names, dedupeJobs (prefers board over aggregator), ADMIN, classifyRoleFamily(), classifyWords(), inferLevel(), INTERN, JUNIOR (+45 more)

### Community 24 - "Key Wrapping & Logging"
Cohesion: 0.07
Nodes (37): wipeLocalData(), createFieldCipher(), decrypt(), FieldCryptoError, createWipeHandler(), WIPE_CANCELLED_MESSAGE, WIPE_RESETTING_MESSAGE, IpcHandlerError (+29 more)

### Community 25 - "Profile Screen"
Cohesion: 0.06
Nodes (51): Control(), SOURCE_TONE, isKnownChoice(), multiValues(), ProfileBasics, draftSignature(), ErrorMap, fromDraft() (+43 more)

### Community 26 - "App Notices & Readiness"
Cohesion: 0.06
Nodes (30): CloudCheckEnv, CloudProvider, cloudProviderOf(), eq(), fileProvider(), SEGMENT_RULES, createNoticeService(), defaultCloudEnv() (+22 more)

### Community 27 - "PII Detection"
Cohesion: 0.05
Nodes (53): M1 Retest B Findings, M1 Retest B2 Findings, B1-RB2-01 Phone patterns mask salary/date ranges, B1-RB2-02 Profile salary leaks in natural spellings, B1-RB2-03 Profile value substring of redaction tag breaks requests, B1-RB2-04 Profile values match exact whitespace only, B1-RB01 PII patterns quadratic on digit groups, B1-RB02 Redaction leaks salary/phone spellings (+45 more)

### Community 28 - "M2 Integration Retests"
Cohesion: 0.06
Nodes (29): registerApplicationHandlers(), createApplicationRepo(), nowIso(), BrowserHost, BrowserUnavailableError, call(), emailJob(), fill() (+21 more)

### Community 29 - "Draft Prose Checks"
Cohesion: 0.05
Nodes (45): checkCitedParagraphs(), Cited, CitedParagraph, CitedSentence, clip(), createDraftChecker(), namedPosting(), DraftChecker (+37 more)

### Community 30 - "Discovery Integration Tests"
Cohesion: 0.07
Nodes (29): profile, DiscoveryDeps, ScoreJobs, createProfileStore(), DiscoveryRepos, makeJob(), openTestDb(), TestDb (+21 more)

### Community 31 - "GitHub & Portfolio Import"
Cohesion: 0.09
Nodes (41): decodeReadme(), fetchGithubCandidates(), GITHUB_API, isRateLimited(), languageShares(), nextPageUrl(), parseRepo(), RateState (+33 more)

### Community 32 - "Screening Answers"
Cohesion: 0.06
Nodes (45): AnswerDraft, BOOLEAN_OPTIONS, CHOICE_KINDS, citizenshipIntent(), classifyQuestion(), isMotivationQuestion(), isOpenEnded(), LEAD_IN (+37 more)

### Community 33 - "Apply Service & Adapters"
Cohesion: 0.09
Nodes (36): ADAPTERS, ashby, AtsAdapter, ConfirmationRules, greenhouse, HealthAnchor, lever, inside() (+28 more)

### Community 34 - "Fake Anthropic & LLM Security"
Cohesion: 0.09
Nodes (35): isLlmError(), createLlmGateway(), claudeProvider(), ollamaProvider(), resolve(), isRemote(), createLoopbackHttpClient(), LlmRequest (+27 more)

### Community 35 - "LLM Redaction"
Cohesion: 0.06
Nodes (39): Accept, BUILTIN_PATTERNS, collapse(), COMMON_WORD_NAMES, commonWordAccept(), createPiiRedactor(), ensureGlobal(), escapeRegExp() (+31 more)

### Community 36 - "IPC Router"
Cohesion: 0.06
Nodes (32): clip(), createIpcRouter(), dispatch(), dispatchUnsafe(), register(), reportInternal(), fail(), HandlerContext (+24 more)

### Community 37 - "Number Grounding"
Cohesion: 0.06
Nodes (39): sourceContext(), TailorDraft, close(), COUNT_END, COUNT_SKIP, extractNumbers(), kindAfter(), MAGNITUDES (+31 more)

### Community 38 - "Excel Worker Host"
Cohesion: 0.06
Nodes (34): Child, ChildEvents, ChildExit, ChildHandle, createExcelHost(), dispatch(), fail(), start() (+26 more)

### Community 39 - "System & Security Design Docs"
Cohesion: 0.06
Nodes (28): B0-A06: Company registry does not dedupe slug-less employers, Rozgar Security & Privacy Design, Rozgar System Design, Apply orchestrator (Playwright form fillers), ATS checker (pdf.js text extraction), Company registry (auto-growing), Cover letter + screening answers, Data model (COMPANY, JOB, MATCH, APPLICATION, ARTIFACT, ANSWER, CONTENT_ITEM, PROFILE) (+20 more)

### Community 40 - "Source Test Helpers"
Cohesion: 0.10
Nodes (23): JobSchema, BOARD_FIXTURES, FIXTURE_SECRETS, FixtureWeb, fixtureWeb(), JOBBANK_CSV_URL, resolve(), call() (+15 more)

### Community 41 - "Tracker Workbook"
Cohesion: 0.09
Nodes (46): columnForHeader(), EXCEL_LOCK_FILE_NAME, HEADER_LOOKUP, normalizeHeader(), parseTrackerStatus(), STATUS_LOOKUP, TRACKER_COLUMN_KEYS, TRACKER_COLUMNS (+38 more)

### Community 42 - "Content Screen"
Cohesion: 0.09
Nodes (44): ContentScreen(), focusLater(), SOURCE_OPTIONS, SourceFilter, TABS, bestTabFor(), boldSegments(), BULLET_FIELDS (+36 more)

### Community 43 - "M2 Tester A E2E"
Cohesion: 0.07
Nodes (20): vite, targets(), connectGmail(), pending(), queue(), r(), setLimits(), T (+12 more)

### Community 44 - "M3 Security Retests"
Cohesion: 0.06
Nodes (29): createNoticeStore(), PENDING_NOTICES_FILE, artifact, cleanLabel(), cleanText(), normalizeQuestions(), opened(), MINIMAL_PDF (+21 more)

### Community 45 - "First-Run Onboarding"
Cohesion: 0.07
Nodes (35): container, advance(), AiLike, aiReady(), complete(), FRESH, isStep(), loadProgress() (+27 more)

### Community 46 - "M3 Tester A Harness"
Cohesion: 0.10
Nodes (27): SETUP_STORAGE_KEY, messages(), messages(), AXE_SOURCE, checkBothThemes(), csp, settle(), appRoot (+19 more)

### Community 47 - "Tracker Zip Guard"
Cohesion: 0.05
Nodes (44): M1 Retest A2 Findings, B1-RA2-01 Zip guard and JSZip disagree on entry names, B1-RA2-02 Guard ignores styles.xml and shared-string refs, B1-RA2-03 Whole-column Status dropdown makes tracker too large, B1-RA2-04 x14:dataValidation reported corrupt, B1-RA2-06 Free-text phrase before province becomes city, B1-B06 Tracker.xlsx zip bomb exhausts main memory, startTag() (+36 more)

### Community 48 - "No-Submit DOM Guard"
Cohesion: 0.06
Nodes (23): DomElement, DomEvent, DomWindow, armSubmitBlocker(), BlockerArgs, ClickPurpose, ClickVerdict, InspectArgs (+15 more)

### Community 49 - "Discovery Service"
Cohesion: 0.06
Nodes (23): BOARD_FACTORIES, BOARD_SOURCES, BoardListing, Collected, createDiscoveryService(), execute(), fillQueue(), knownBoard() (+15 more)

### Community 50 - "TeX Resume Importer"
Cohesion: 0.12
Nodes (41): Draft, classifyHeading(), EntryParse, findTopLevel(), HeaderResult, HeadingKind, headingKind(), HeadingParse (+33 more)

### Community 51 - "Application Contracts"
Cohesion: 0.05
Nodes (45): ANSWER_ORIGINS, AnswerOriginSchema, Application, APPLICATION_STATUSES, ApplicationDraftEdits, ApplicationDraftEditsSchema, ApplicationListItem, ApplicationStatus (+37 more)

### Community 52 - "Location Parsing"
Cohesion: 0.07
Nodes (42): B1-RA03 Canada / Remote US becomes remote_ca, B1-A04 Remote US/Canada loses remote type, isPlaceOrIdQualifier(), locationKey(), CanadaVerdict, classifyPhrase(), classifyToken(), CANADA_NAMES (+34 more)

### Community 53 - "Tracker Service"
Cohesion: 0.08
Nodes (34): B1-RA06 Hard-linked Tracker.xlsx copied to backup, B1-B07 Tracker.xlsx symlink copies target into backup, ROZGAR_ID_RE, TRACKER_FILE_NAME, TRACKER_NUMBERS_NAME, ExcelWorkerOptions, createNodeTrackerFs(), TrackerFileStat (+26 more)

### Community 54 - "Tailoring Prompts & Context"
Cohesion: 0.09
Nodes (40): stripMarkup(), poolSkills(), skillGroups(), splitSkills(), entryText(), allowedSkills(), bulletLine(), byOrder() (+32 more)

### Community 55 - "Tracker Test Helpers"
Cohesion: 0.10
Nodes (25): exceljs, resolveTrackerWorker(), defuseFormula(), EXCEL_MAX_CELL_CHARS, safeCellText(), stripXmlInvalid(), truncateCell(), TRUNCATION_MARKER (+17 more)

### Community 56 - "Screening Question Capture"
Cohesion: 0.14
Nodes (32): ASHBY_GRAPHQL_URL, ashbyQuestionsRequest(), KINDS, parseAshbyQuestions(), fromDemographic(), fromQuestion(), greenhouseQuestionsUrl(), kindOf() (+24 more)

### Community 57 - "E2E Net Guard"
Cohesion: 0.08
Nodes (39): RFC-5737, BROWSER_EXIT_MS, browserAlive(), browserPidsSince(), CLOSE_WATCHDOG_MS, closeLeftovers(), describeAttempts(), diagnoseAndKill() (+31 more)

### Community 58 - "IPC Contracts"
Cohesion: 0.05
Nodes (39): B0-RA01: Prepared application cannot be re-opened, B0-A02: No IPC channel to save edits before fill, Assisted apply flow (3.2), Window, ApplicationListItemSchema, ApplicationSchema, ApplicationStatusSchema, ContentItemCreateSchema (+31 more)

### Community 59 - "HTTP Client & Allowlist"
Cohesion: 0.08
Nodes (30): B1-B09 withAllowedHosts accepts URL-ish strings, HttpClient (hardened, DNS-rebinding safe), DEFAULT_ALLOWED_HOSTS, HostAllowlist, normalizeAllowedHost(), HTTP_ERROR_CODES, HttpErrorCode, CREDENTIAL_HEADERS (+22 more)

### Community 60 - "Tracker Sync"
Cohesion: 0.06
Nodes (13): ApplicationRepo, createTrackerSync(), STOP_REASONS, SUBMITTED, SyncReport, SyncTrigger, TrackerSync, TrackerSyncDeps (+5 more)

### Community 61 - "Packaged App E2E"
Cohesion: 0.05
Nodes (18): KEYCHAIN, KEYCHAIN, Result, childProcess, dns, fs, MARK, net (+10 more)

### Community 62 - "Content Pool Store"
Cohesion: 0.10
Nodes (23): ContentHandlerDeps, registerContentHandlers(), userError(), importMasterTex(), MAX_TEX_BYTES, mergeTexImport(), readTexFileCapped(), same() (+15 more)

### Community 63 - "Discovery Scheduler"
Cohesion: 0.08
Nodes (17): RunTrigger, StartResult, createScheduler(), arm(), due(), launch(), runDue(), nextSlot() (+9 more)

### Community 64 - "Window Security & Protocol"
Cohesion: 0.10
Nodes (30): createExternalLinkOpener(), createRateLimiter(), EXTERNAL_LINK_ALLOWLIST, EXTERNAL_LINK_MAX_PER_WINDOW, EXTERNAL_LINK_WINDOW_MS, ExternalLinkDeps, isAllowlistedHost(), AppProtocolOptions (+22 more)

### Community 65 - "Ingest Service & Merge"
Cohesion: 0.12
Nodes (30): fromHttpError(), INGEST_ERROR_CODES, IngestError, IngestErrorCode, isIngestError(), GithubIngestOptions, canonical(), groupKey() (+22 more)

### Community 66 - "API Key Testing"
Cohesion: 0.08
Nodes (30): ENV, main(), KeyTestHandlerDeps, registerKeyTestHandlers(), ADZUNA_SEARCH_URL, ANTHROPIC_MODELS_URL, ANTHROPIC_VERSION, createKeyTester() (+22 more)

### Community 67 - "HTML to Text"
Cohesion: 0.09
Nodes (30): looksLikeSpaShell(), parsePortfolioHtml(), resolveHref(), MAX_ROBOTS_RULES, MAX_TEXT_FILE_BYTES, asciiLower(), BLOCK_RE, decodeEntities() (+22 more)

### Community 68 - "Review Queue Screen"
Cohesion: 0.08
Nodes (29): options(), activeFilterCount(), DEFAULT_FILTERS, QUEUE_PAGE, QueueFilters, QueueView, sortItems(), time() (+21 more)

### Community 69 - "Robots.txt Parsing"
Cohesion: 0.08
Nodes (29): RFC-9309, M1 Retest A Findings, B1-RA2-05 robots budget stops ordinary large files, B1-RA01 Markdown line regexes O(n^2) on Unicode whitespace, B1-RA02 robots rule cap fails open, B1-RA05 robots work budget too tight, B1-A02 Text-file ATX heading regex O(n^2), B1-A08 robots.txt matching cost unbounded (+21 more)

### Community 70 - "Approval"
Cohesion: 0.10
Nodes (26): ActionId, ActionInputs, actionsFor(), ActionView, CHANNEL_HELP, FillSummary, parseFillDetail(), ApprovalInputs (+18 more)

### Community 71 - "Tracker Repack.test"
Cohesion: 0.09
Nodes (26): CANONICAL, DvModel, editPart(), editZip(), FixtureOpts, realisticTracker(), STATUSES, x14List() (+18 more)

### Community 72 - "Board"
Cohesion: 0.11
Nodes (28): WorkplaceHint, workplaceHint(), assembleJob(), ASHBY_API, ashbyId(), AshbyPostingSchema, createAshbySource(), normalizeAshby() (+20 more)

### Community 73 - "Settings"
Cohesion: 0.08
Nodes (27): main(), CLAUDE_PRICING_USD_PER_MTOK, DEFAULT_CLAUDE_MODEL_BY_TASK, estimateCostUsd(), ModelPricing, SERVER_FALLBACK_BETA, SERVER_FALLBACK_MODELS, TokenRates (+19 more)

### Community 74 - "Retestc.test"
Cohesion: 0.10
Nodes (23): ALLOWED_PACKAGED_SWITCHES, AllowedSwitch, firstDisallowedSwitch(), firstForbiddenEnv(), FORBIDDEN_PACKAGED_ENV, isSwitchLike(), REVIEWED_HARMLESS_PACKAGED_ENV, switchName() (+15 more)

### Community 75 - "Fake Transport"
Cohesion: 0.12
Nodes (15): Transport, TransportRequest, FakeReply, fakeResolver(), FakeRoute, FakeTransport, fakeTransport(), PUBLIC_IP (+7 more)

### Community 76 - "Oauth"
Cohesion: 0.10
Nodes (28): RFC-7009, main(), memoryKeyWrapper(), buildAuthUrl(), CLIENT_ID_PATTERN, CLIENT_SECRET_PATTERN, clientCredentialsFromSecrets(), exchangeCode() (+20 more)

### Community 77 - "Contracts M0 Round2 Fixes.test"
Cohesion: 0.08
Nodes (20): drizzle-kit@0.31.11, drizzle-kit, schema, ARTIFACT_KINDS, PreparedApplicationSchema, CompanyCandidateSchema, companyNameKey(), CompanyNameKeySchema (+12 more)

### Community 78 - "Applications Service 2"
Cohesion: 0.07
Nodes (7): ApplicationHandlerDeps, MAX_PENDING_CONFIRMATIONS, ApplicationService, ApplyService, Services, withAutoApprove(), Wired

### Community 79 - "BUGS"
Cohesion: 0.11
Nodes (26): M2 Bug Ledger, B2-08 E2E Run Reached Real Internet, B2-11 Screening Questions Not Captured Before Prepare, B2-A01 Status Monotonic (Applied never reverts), B2-E01 Letter Framing Injection via Posting Values, B2-E05 Unlisted Brand Skills As Employer, B2-F01 Pool Skill As Employer Name, B2-FA04 Intermittent Startup Hang Under Load (+18 more)

### Community 80 - "Jobs"
Cohesion: 0.07
Nodes (5): DiscoveryHandlerDeps, registerDiscoveryHandlers(), DiscoveryService, JobRepo, Scheduler

### Community 81 - "M3 5 Flows.spec"
Cohesion: 0.09
Nodes (20): launch(), appRoot, axe(), AXE_SOURCE, checkBothThemes(), consoleErrors, cspViolations, env() (+12 more)

### Community 82 - "Logger"
Cohesion: 0.10
Nodes (11): KeyTesterDeps, Logger, LoggerOptions, Redactor, SecretsHandlerDeps, SecretsWriter, SettingsHandlerDeps, SettingsStore (+3 more)

### Community 83 - "Claude"
Cohesion: 0.10
Nodes (21): ALLOWED_PATHS, ALLOWED_QUERY_KEYS, ANTHROPIC_ORIGIN, checkUrl(), createAnthropicFetch(), DROPPED_RESPONSE_HEADERS, FetchLike, FORWARDED_HEADERS (+13 more)

### Community 84 - "Electron Builder"
Cohesion: 0.08
Nodes (26): afterPack, appId, asar, copyright, directories, buildResources, output, dmg (+18 more)

### Community 85 - "Scoring Service"
Cohesion: 0.16
Nodes (17): jobHash(), JobLike, jobPromptText(), MAX_JOB_DESCRIPTION_CHARS, MatchResult, buildScoreRequest(), SCORE_MAX_TOKENS, SCORE_SYSTEM_PROMPT (+9 more)

### Community 86 - "Ashby Cohere"
Cohesion: 0.16
Nodes (26): Greenhouse/Lever/Ashby fillers, Confirmation detection, Ashby Cohere application fixture, Cohere application limits notice, Ashby Submit Application button, Ashby work authorization/sponsorship questions, Ashby Wealthsimple application fixture, Interview Recording Consent field (+18 more)

### Community 87 - "Ipc Channels"
Cohesion: 0.10
Nodes (21): B0-A08: IpcError.issues never reaches the renderer, IpcResult error envelope + parseIpcError, buildApi(), errorMessage(), ErrorNext, ExplainedError, explainError(), Rule (+13 more)

### Community 88 - "Template"
Cohesion: 0.08
Nodes (20): TexImportError, ContentSectionTemplate, ContentSectionTemplateSchema, EntryTemplateSchema, fillSlots(), ListTemplateSchema, raw, ResumeTemplateSchema (+12 more)

### Community 89 - "Grounding False Rejection.test"
Cohesion: 0.10
Nodes (16): ContentItem, SyncStore, CORPUS, CorpusCase, CorpusCategory, judge(), legit, poolFor() (+8 more)

### Community 91 - "Jobbank"
Cohesion: 0.13
Nodes (19): RFC-4180, record(), fold(), foldWords(), hasPhrase(), classifyThrown(), safeMessage(), collect() (+11 more)

### Community 92 - "Text"
Cohesion: 0.13
Nodes (22): ANSWER_HINT, canonSpellings(), contentTokens(), distinctTerms(), FUZZY_MAX, NEGATING_PREFIXES, negationCounts(), NEGATIONS (+14 more)

### Community 93 - "Loopback Server"
Cohesion: 0.13
Nodes (20): RFC-8252, GmailError, CallbackResult, DEFAULT_CALLBACK_TIMEOUT_MS, LOOPBACK_HOST, LoopbackReceiver, page(), PAGE_DENIED (+12 more)

### Community 94 - "BUGS 2"
Cohesion: 0.14
Nodes (21): M1 Bug Ledger, B1-01 ai.claudeModelByTask Setting, B1-02 pdf.js Worker (deferred M3), B1-03 @napi-rs/canvas Exclusion (deferred M4), B1-04 Tracker Worker Isolation (utilityProcess), B1-06 TeX Compile Dir Sweep Race, B1-B06 Tracker XLSX Bomb (Normalize-then-Parse), Shared Perf Timing Helper (tests/helpers/perf.ts) (+13 more)

### Community 95 - "E2e Seams"
Cohesion: 0.16
Nodes (13): E2E_SEAMS_ENV, E2eSeams, E2eSeamsModule, LaunchPersistent, createSeams(), json(), PREPARE_ONLY_POSTING, createSeams() (+5 more)

### Community 96 - "Browser"
Cohesion: 0.14
Nodes (19): ACTION_TIMEOUT_MS, applyLaunchOptions(), applyPrivacyPrefs(), applyProfileDir(), BROWSER_CHANNELS, BrowserChannel, BrowserHostOptions, createBrowserHost() (+11 more)

### Community 97 - "Sanitize"
Cohesion: 0.12
Nodes (20): B1-RA2-07 Cleaning deletes ZWNJ/ZWJ needed by Persian/Indic, B1-RA04 Default-ignorable code points survive cleaning, M1 Tester A Findings, B1-A01 Portfolio SPA-shell regex quadratic, B1-A05 Description-only supplementary items render empty, B1-A06 readTextFileCapped hangs on FIFO, B1-A07 Unicode tag chars survive ingestion cleaning, M1-6 Ingestion Notes (+12 more)

### Community 98 - "Transport"
Cohesion: 0.14
Nodes (14): HttpClientError, RequestPayload, LOOPBACK_ADDRESS, LoopbackHttpClientOptions, createNodeTransport(), fixedLookup(), NodeTransportOptions, normalizeHeaders() (+6 more)

### Community 99 - "Fake Google"
Cohesion: 0.17
Nodes (19): createGmailTokenStore(), GMAIL_COMPOSE_SCOPE, BrowserOptions, createFakeGoogle(), browser(), FakeGoogle, FakeGoogleOptions, hitLoopback() (+11 more)

### Community 100 - "Tex Decode"
Cohesion: 0.14
Nodes (21): ACCENT_MARKS, bold(), commentStart(), DECLARATIONS, Decoded, decodeInner(), decodeMath(), DecodeState (+13 more)

### Community 101 - "Tracker Service 2"
Cohesion: 0.25
Nodes (20): isLockError(), ConcurrentEdit, createTrackerService(), backUp(), checkNumbers(), corrupt(), currentPath(), fsCall() (+12 more)

### Community 102 - "Xml Scan"
Cohesion: 0.15
Nodes (20): Action, attributes(), Corrupt, decodeXmlText(), escapeXml(), isSpace(), MAX_TAG_CHARS, NO_HANDLER (+12 more)

### Community 103 - "Zip Guard"
Cohesion: 0.15
Nodes (16): TooLarge, canonicalTag(), CellReader, centralDirectory(), checkEntries(), checkName(), classify(), droppedContent() (+8 more)

### Community 104 - "Zip Guard 2"
Cohesion: 0.15
Nodes (10): Budget, inflateCounting(), PartWriter, repack(), inflate(), part(), resolve(), stylesHandler() (+2 more)

### Community 105 - "Repack Differential.test"
Cohesion: 0.10
Nodes (14): CellKind, RepackUsage, cellXml(), Gen, KIND, letters(), load(), originalLoads() (+6 more)

### Community 106 - "M3 4 Settings.spec"
Cohesion: 0.11
Nodes (13): skipFirstRunSetup(), appRoot, axe(), AXE_SOURCE, consoleProblems, launch(), launchEnv(), openSettings() (+5 more)

### Community 107 - "Perf"
Cohesion: 0.23
Nodes (17): CAL_TEXT, CALIBRATION_REFERENCE_MS, calibrationLoop(), expectDurationWithin(), expectElapsedWithin(), expectWithinBudget(), expectWithinBudgetAsync(), factorOf() (+9 more)

### Community 108 - "Bugs Testerb"
Cohesion: 0.11
Nodes (17): app://rozgar privileged custom scheme, M0 Tester B Findings, B0-B01: Renderer https URLs open in system browser unchecked (CSP exfiltration bypass), B0-B02: DevTools reachable in packaged app, B0-B03: Special-char install paths break sender check, B0-B04: Blank error page when install path contains %, B0-B05: INVALID_INPUT issues echo attacker keys unbounded, B0-B06: Router can throw raw across IPC (+9 more)

### Community 109 - "GMAIL"
Cohesion: 0.14
Nodes (20): M2-0b Core carry-overs card, B1-08 wipe.spec DIPS flake, B1-RC03 script-aware name word boundaries, B1-RC04 phone separators and phrase inflections, B1-RC05 NODE_COMPILE_CACHE forbidden packaged env, FORBIDDEN_PACKAGED_ENV, M2-4 Gmail, key tests, re-auth card, Gmail OAuth (PKCE, loopback, gmail.compose) (+12 more)

### Community 110 - "M3 3 Content Profile.spec"
Cohesion: 0.10
Nodes (14): appRoot, AXE_SOURCE, byId(), consoleProblems, dismissToasts(), FIXTURES, NOTES, pool() (+6 more)

### Community 111 - "Mime"
Cohesion: 0.19
Nodes (17): RFC-2045, RFC-2047, RFC-5322, base64Lines(), buildMimeMessage(), encodeHeaderValue(), invalid(), MAX_ATTACHMENT_BYTES (+9 more)

### Community 112 - "Gmail Service"
Cohesion: 0.13
Nodes (17): RFC-7636, codeChallengeS256(), createCodeVerifier(), createState(), CreatedDraft, DraftSchema, GMAIL_API, GMAIL_DRAFTS_URL (+9 more)

### Community 113 - "BUGS 3"
Cohesion: 0.14
Nodes (20): Profile.letterMotivation, ai.ollamaStatus channel, B3-04 Rozgar Chrome update check leaks into next e2e spec, B3-A03 No way back to setup (Back to setup bar), B3-A09 Setup motivation wording misleads, M3 final test state (6631 check / 4177 security / 189 e2e), M3-1 UI Foundation Card, Applications list screen (+12 more)

### Community 114 - "Tsconfig.base"
Cohesion: 0.10
Nodes (19): compilerOptions, esModuleInterop, exactOptionalPropertyTypes, forceConsistentCasingInFileNames, isolatedModules, module, moduleResolution, noEmit (+11 more)

### Community 115 - "Markdown"
Cohesion: 0.19
Nodes (15): block(), dropCodeFences(), EM_AFTER, forwardFinder(), inline(), isTableSeparator(), isWs(), MAX_MARKDOWN_INPUT (+7 more)

### Community 116 - "Tsconfig.web"
Cohesion: 0.11
Nodes (17): compilerOptions, composite, jsx, lib, tsBuildInfoFile, types, extends, include (+9 more)

### Community 117 - "Package"
Cohesion: 0.11
Nodes (18): devDependencies, axe-core@4.14.0, electron-vite@6.0.0, exceljs@4.4.0, jsdom@30.1.3, react@19.3.1, react-dom@19.3.1, @testing-library/react@16.3.3 (+10 more)

### Community 118 - "Store"
Cohesion: 0.17
Nodes (6): FieldCipher, ProfileHandlerDeps, registerProfileHandlers(), PROFILE_FIELDS, ProfileStore, ProfileValidationError

### Community 119 - "Bugs Testera"
Cohesion: 0.15
Nodes (15): M0 Bug Ledger, app.openExternal gated channel (rate-limited, confirm dialog), B0-01: Content pool has no create/remove channels, B0-02: Renderer can pass file paths for imports, M0 Retest B Findings, Allowlist breadth as silent exfiltration channel, B0-RB01: app.openExternal allows loopback/private/link-local hosts, M0 Tester A Findings (+7 more)

### Community 120 - "Worker Protocol"
Cohesion: 0.13
Nodes (11): TrackerRowData, limitArg, ParentPortLike, ExcelRequest, ExcelResponse, ModifyOutcome, ReadOutcome, WorkerEnvelope (+3 more)

### Community 121 - "Bugs Testerb 2"
Cohesion: 0.14
Nodes (16): Wipe Gate (B1-RB04), B2-03 HttpClient.postForm for OAuth, B2-06 Grounding False-Rejection Rate, M2 Tester B Findings, B2-05 Random Boundary Test Flake, B2-B06 One Re-auth Approval Covers Different Action, B2-B07 Disconnect Forgets Unrevoked Token, B2-B10 Match Score Inflation (+8 more)

### Community 122 - "BUGS 4"
Cohesion: 0.19
Nodes (14): M3 Bug Ledger, B2-FA04 Startup hang at will-finish-launching, B3-02 Identical scores in screenshot (seam artefact), B3-08 Accommodation questions classified as disability, B3-09 ATS-failed resume PDF cannot be opened for viewing, B3-A01 Empty queue misleads when postings unscored, B3-A04 Catch-up search runs before setup finished, B3-A05 Queue titles truncated at 1024x700 (+6 more)

### Community 123 - "Output"
Cohesion: 0.26
Nodes (12): zod, defOf(), expand(), issueMessage(), issuesOf(), num(), parseStructuredOutput(), repairNote() (+4 more)

### Community 124 - "Applications Service 3"
Cohesion: 0.20
Nodes (15): automates(), createApplicationService(), captureQuestions(), draftOf(), keepStoredFiles(), letterFiles(), limitsCheck(), requireApproved() (+7 more)

### Community 125 - "Gmail Handlers"
Cohesion: 0.20
Nodes (10): GMAIL_ERROR_CODES, GmailErrorCode, GmailHandlerDeps, registerGmailHandlers(), settingsGmailStatus(), toIpcError(), DraftAttachment, OAuthClient (+2 more)

### Community 126 - "NOTES Apply"
Cohesion: 0.18
Nodes (11): Rozgar Session Handoff, B2-07 applications.pendingConfirmations Channel, B2-A04 Fuzzy Answer Match Crosses Distinct Terms, M2-3 Apply Orchestrator Notes, Submit Confirmation Watcher, createApplyService, createBrowserHost, playwright-core 1.65.0 Dependency (+3 more)

### Community 127 - "NOTES Job Sources"
Cohesion: 0.17
Nodes (14): M1-2 Job Sources Notes, ReportingJobSource / SourceFetchReport, Verified Greenhouse/Lever/Ashby seed slugs, M1-3 Resume Pipeline Notes, ATS checks (9 checks), createResumeService().build, M1-1 Security Core Card, M1-2 Job Sources Card (+6 more)

### Community 128 - "Package 2"
Cohesion: 0.13
Nodes (14): author, description, @electron/fuses@1.8.0, typescript@6.0.3, engines, node, license, main (+6 more)

### Community 129 - "Job"
Cohesion: 0.15
Nodes (12): applyFilter(), ApplyFilterOptions, FilterableJob, normalizeRawJob(), DEFAULT_JOB_LANGUAGES, Job, JobFilter, JobFilterSchema (+4 more)

### Community 130 - "M2 5 Application Flow"
Cohesion: 0.17
Nodes (12): M2-0a Tracker carry-overs card, B1-RC01 cell type canonicalization, B1-RC02 range element budget, buildRedactionRules(profile), buildRequest(applicationId, task), M2-5 Application flow card, M2 exit end-to-end test, Main wiring in src/main/index.ts (+4 more)

### Community 131 - "SYSTEM DESIGN"
Cohesion: 0.18
Nodes (12): B0-A05: JobSource cannot express Job Bank employer discovery, M0 Foundation Task Card, LlmProvider interface, Shared contracts (job, company, content, tailoring, llm, application, ipc), Adzuna adapter, Ashby adapter, Greenhouse adapter, Job Bank CSV source (+4 more)

### Community 132 - "NOTES Wiring"
Cohesion: 0.20
Nodes (11): B2-02 Tracker Host to utilityProcess, B2-A03 Atomic Soft Cap Reservation (reserveFill), B2-B11 Unbounded Registry Growth, M2-1 Discovery Notes, createDiscoveryService, createScheduler, Seed Companies List, M2-5 Main-Process Wiring Notes (+3 more)

### Community 133 - "M2 1 Discovery"
Cohesion: 0.23
Nodes (12): M2-1 Discovery card, Company registry, companyNameKey, Review queue capped by dailySoftCap, dedupeJobs, Discovery run pipeline, fetchWithReport, Repositories (companies, jobs, discovery runs, validators, quota) (+4 more)

### Community 134 - "M2 2 Tailoring"
Cohesion: 0.21
Nodes (8): M2-2 Tailoring card, ContentStore, Cover letter and screening answers, GroundingIssue, MockProvider, Tailoring (tailor task), prepare(jobId), PointClickCare MLOps screening questions

### Community 135 - "M3 0b Main Carryover"
Cohesion: 0.17
Nodes (12): B3-01 gmail.disconnect revoked:false raises no notice, B3-A08 Notice bar shows notices late, B3-B03 pending-notices.json blocking read, B3-B04 Leading star lost in cover-letter PDF, B3-B05 data.export without re-auth, M3-0b Main Carry-overs + Approval Gate Card, App notices (app.notices / dismissNotice), Closed postings (B2-04) (+4 more)

### Community 136 - "REPORT"
Cohesion: 0.21
Nodes (9): B3-A11 Docs wording mismatches app (gmail.compose, AI preview), B3-B02 saveDraft races a running fill, M3 Milestone Report, M3 contracts and migrations 0005-0007, M3 pre-approved contract changes, M3 User Checklist, First-Run Setup Guide, gmail.compose permission (+1 more)

### Community 137 - "Package 3"
Cohesion: 0.17
Nodes (11): NO_GMAIL_SEND, eslint@10.14.0, @eslint/js@10.0.1, eslint-plugin-react-hooks@7.1.1, globals@17.14.0, typescript-eslint@8.72.2, eslint, @eslint/js (+3 more)

### Community 138 - "Package 4"
Cohesion: 0.17
Nodes (12): scripts, build, check, db:generate, dev, dist:mac, dist:win, lint (+4 more)

### Community 139 - "Textfile"
Cohesion: 0.21
Nodes (11): MAX_REF, atxHeadingText(), classify(), decodeTextFile(), decodeUtf8(), Line, SECTION_HEADINGS, sectionFor() (+3 more)

### Community 140 - "Xml Scan 2"
Cohesion: 0.27
Nodes (3): localName(), TagHandler, XmlRewriter

### Community 141 - "Ats Mock"
Cohesion: 0.33
Nodes (10): el(), init(), setupAshbySubmit(), setupCombobox(), close(), open(), show(), setupEnterManually() (+2 more)

### Community 142 - "Tracker Bombs.test"
Cohesion: 0.27
Nodes (10): bigSheet(), Bomb, BOMBS, NO_LIMITS, once(), sheetWith(), SMALL_WORKER, stillWorks() (+2 more)

### Community 143 - "E2e Net Guard.test"
Cohesion: 0.20
Nodes (9): code(), e2e, PRELOAD, root, specs, src(), RFC-5737, RFC-6761 (+1 more)

### Community 144 - "NOTES Security Core"
Cohesion: 0.27
Nodes (9): B1-RC05 NODE_COMPILE_CACHE Honoured, M1-1 Security Core Notes, NODE_COMPILE_CACHE Residual Risk, Electron Fuses (after-pack.cjs), SQLCipher Encrypted DB, FORBIDDEN_PACKAGED_ENV, Hardened Runtime Ad-hoc Signature, Packaged Launch Switch Allowlist (+1 more)

### Community 145 - "M2 3 Apply"
Cohesion: 0.22
Nodes (8): M2-3 Apply orchestrator card, applications.fill handler, Browser host (playwright-core, system Chrome/Edge, dedicated profile), Prepare-only for Workday/LinkedIn/Indeed, Selector-health check, createDraft, Application service, markApplied

### Community 146 - "Questions README"
Cohesion: 0.29
Nodes (10): Ashby non-user GraphQL question source, B3-07 Profile answers not mapped to form options, B3-B01 Invisible characters bypass sensitive-question classification, M3-0a Questions + Tailoring Card, questionsFor(job), Screening question capture (B2-11), Screening-Question Fixtures README, Ashby Wealthsimple fixture (+2 more)

### Community 147 - "Text 2"
Cohesion: 0.29
Nodes (9): BLOCK_TAGS, DATE, DATE_TIME, decodeEntities(), descriptionParagraphs(), finish(), looksEscapedHtml(), looksLikeHtml() (+1 more)

### Community 148 - "Tracker Worker Probe"
Cohesion: 0.20
Nodes (8): bomb(), excelWorker, file, loose, noLimits, out, svc, [workerPath, dir]

### Community 149 - "Applied Filter"
Cohesion: 0.25
Nodes (7): AppliedDropReason, AppliedIndex, buildAppliedIndex(), dedupeCompanyKey(), dedupeHash(), normalizeTitle(), AppliedEntry

### Community 150 - "Gmail Service 2"
Cohesion: 0.22
Nodes (3): DraftInput, GmailService, GmailStatus

### Community 151 - "Logger 2"
Cohesion: 0.36
Nodes (7): createLogger(), make(), rotate(), sanitize(), sanitizeFields(), write(), normKey()

### Community 152 - "Tsconfig.node"
Cohesion: 0.22
Nodes (8): compilerOptions, composite, lib, tsBuildInfoFile, types, extends, include, ./tsconfig.base.json

### Community 153 - "NOTES Llm Gateway"
Cohesion: 0.32
Nodes (6): M1-4 LLM Gateway Notes, buildRedactionRules(profile), createLlmGateway, LlmError Codes, createScoringService, createTailoringService

### Community 154 - "M3 0c Review Data"
Cohesion: 0.36
Nodes (7): B3-03 Duplicated cited-paragraph checker, M3-0c Review Data Card, Grounding issue area field, Citations to renderer (letterSentences / answer sentences), applications.prepareStatus / cancelPrepare, M3-2 Application Review Card, Application review screen

### Community 155 - "WORKFLOW"
Cohesion: 0.25
Nodes (5): M3 Loop State, m3-work internal branch, Agent Workflow Rules, Bug ledger format and severity guide, Typed IPC client (call / useIpc / useAction)

### Community 156 - "SYSTEM DESIGN 2"
Cohesion: 0.36
Nodes (8): Content pool (structured resume items with source refs), Ingestion (GitHub, portfolio fetch, text file), Portfolio Fixture index.html, Portfolio Fixture robots.txt, SPA Shell Portfolio Fixture, Weather Case Study Portfolio Fixture, Textfile Ingest Fixture (notes.md), Textfile Ingest Fixture (plain.txt)

### Community 157 - "Package 5"
Cohesion: 0.25
Nodes (8): dependencies, better-sqlite3-multiple-ciphers@13.0.3, drizzle-orm@0.45.4, pdfjs-dist@6.4.299, playwright-core@1.65.0, zod@4.6.7, better-sqlite3-multiple-ciphers, pdfjs-dist

### Community 158 - "Http"
Cohesion: 0.32
Nodes (8): build(), checkUrl(), request(), resolve(), encodePayload(), prepareHeaders(), checkUrl(), request()

### Community 159 - "Ui README"
Cohesion: 0.38
Nodes (5): B3-A12 Unsaved edits lost on window close / skip, Renderer UI Kit README, descriptionParagraphs (untrusted HTML to text), Renderer route table (ROUTES / RouteParamMap), useNavigationGuard

### Community 162 - "Supply Chain.test"
Cohesion: 0.33
Nodes (4): lock, LockPkg, pkg, root

## Ambiguous Edges - Review These
- `SQLCipher Encrypted DB` → `B2-B07 Disconnect Forgets Unrevoked Token`  [AMBIGUOUS]
  docs/loop/M2/bugs-testerB.md · relation: conceptually_related_to

## Knowledge Gaps
- **81 isolated node(s):** `RFC-5737`, `RFC-6761`, `./tsconfig.base.json`, `RFC-5737`, `RFC-5737` (+76 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 2071 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **13 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `vitest` connect `Tailoring Test Suites` to `Package 2`, `Job`, `Grounding & Rewrite Checks`, `Discovery DB Schema & Repos`, `Resume Rendering & PDF`, `Main Startup & Data Export`, `Re-auth Gate & Prompts`, `Bootstrap, DB & Secrets`, `Review Data Model`, `Settings Screens`, `LLM Gateway & Usage`, `Company Registry`, `Content Ingest Contracts`, `Tracker Bombs.test`, `E2e Net Guard.test`, `Job Source Adapters`, `Form Field Matcher & Fill`, `Renderer Unit Tests`, `Applications Service`, `LaTeX Compiler`, `Posting Pipeline Classify`, `Key Wrapping & Logging`, `Profile Screen`, `App Notices & Readiness`, `M2 Integration Retests`, `Draft Prose Checks`, `Discovery Integration Tests`, `GitHub & Portfolio Import`, `Screening Answers`, `Apply Service & Adapters`, `Fake Anthropic & LLM Security`, `LLM Redaction`, `IPC Router`, `No Send.test`, `Excel Worker Host`, `Number Grounding`, `Source Test Helpers`, `Supply Chain.test`, `M3 Security Retests`, `First-Run Onboarding`, `No-Submit DOM Guard`, `Discovery Service`, `Application Contracts`, `Location Parsing`, `Tracker Test Helpers`, `Screening Question Capture`, `Tracker Sync`, `Packaged App E2E`, `Content Pool Store`, `Discovery Scheduler`, `Window Security & Protocol`, `API Key Testing`, `HTML to Text`, `Robots.txt Parsing`, `Approval`, `Tracker Repack.test`, `Settings`, `Retestc.test`, `Fake Transport`, `Contracts M0 Round2 Fixes.test`, `Template`, `Grounding False Rejection.test`, `Contracts.test`, `Text`, `Browser`, `Transport`, `Fake Google`, `Repack Differential.test`, `Perf`, `M3 3 Content Profile.spec`, `Mime`, `Markdown`, `Package`, `Output`?**
  _High betweenness centrality (0.157) - this node is a cross-community bridge._
- **What connects `RFC-5737`, `RFC-6761`, `./tsconfig.base.json` to the rest of the system?**
  _81 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Tailoring Test Suites` be split into smaller, more focused modules?**
  _Cohesion score 0.03171476410913031 - nodes in this community are weakly interconnected._
- **Why does `M0 Foundation Task Card` connect `SYSTEM DESIGN` to `IPC Router`, `Main Startup & Data Export`, `System & Security Design Docs`, `Bugs Testerb`, `Ipc Channels`, `WORKFLOW`?**
  _High betweenness centrality (0.030) - this node is a cross-community bridge._
- **Should `Resume Rendering & PDF` be split into smaller, more focused modules?**
  _Cohesion score 0.03587096774193548 - nodes in this community are weakly interconnected._
- **Why does `Agent Workflow Rules` connect `WORKFLOW` to `REPORT`, `BUGS 3`, `SYSTEM DESIGN`, `System & Security Design Docs`?**
  _High betweenness centrality (0.025) - this node is a cross-community bridge._

### Low-confidence Hints
_AMBIGUOUS edges — the extractor was unsure. Verify before acting on these._

- **What is the exact relationship between `SQLCipher Encrypted DB` and `B2-B07 Disconnect Forgets Unrevoked Token`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._