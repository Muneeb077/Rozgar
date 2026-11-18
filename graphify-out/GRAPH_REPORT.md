# Graph Report - Rozgar  (2026-11-18)

## Corpus Check
- 146 files · ~730,185 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 6799 nodes · 18745 edges · 204 communities (184 shown, 20 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 433 edges (avg confidence: 0.86)
- Token cost: 254,492 input · 0 output

## Community Hubs (Navigation)
- Main Startup & Data Export
- HTTP Client & Transport
- Grounding & Rewrite Checks
- Re-auth Gate & IPC Wiring
- UI Kit & IPC Client
- Tailoring Test Suites
- Wipe, Bootstrap & Logging
- PII Detection & Redaction
- Tailoring Service & Letter
- Review & Settings UI
- LLM Gateway & Providers
- Discovery Integration Tests
- DB Client & Field Crypto
- Onboarding Steps & Shared UI
- Content & Wipe E2E
- M3 Security Retests
- Job Source Adapters
- Review & Flow E2E
- Static Security Checks & CI
- Discovery Scheduler & Setup Gate
- Apply Service & Adapters
- Draft Prose Checks
- Company Registry
- Fake Anthropic & LLM Security
- Settings Model & Panels
- Discovery Repos
- Location & Dedupe
- Review Queue Screen
- Application Contracts
- Applications Service
- Form Field Matcher & Fill
- LaTeX Compiler
- Tracker Workbook
- Release Scripts & Checksums
- Posting Normalization & HTML
- M3 Tester A Harness
- Secrets Store & Last Used
- First-Run Onboarding
- Excel Worker Host
- No-Submit DOM Guard
- Renderer Test Helpers
- Content Screen
- DB Schema & Migrations
- Tracker Hardening Tests
- M2 Tester A E2E
- Tracker Zip Guard
- Tracker Service
- Ingest Hostile Input Tests
- Job & Company Contracts
- Content Contracts & Grounding Exit
- E2E Net Guard
- IPC Router
- TeX Resume Importer
- Number Grounding
- GitHub Import & Ollama
- Tracker Test Helpers
- Screening Question Capture
- Profile Screen
- Packaged Release Tests
- Packaged Flow & Startup Stress
- ATS Checker
- Job Bank & Board Slugs
- Tailoring Prompts & Context
- IPC Contracts
- Discovery Service
- Robots.txt & Parsers
- Rozgar Browser & Cleanup
- Content Pool Store
- Resume Renderer & Escaping
- Artifact Retention
- Security Scan & Audit Scripts
- PDF Host & Text
- Source Test Helpers
- Job Repo & Discovery Handlers
- Text File Import & Merge
- Answers
- SYSTEM DESIGN
- Electron Builder
- Ci
- Contracts M0 Round2 Fixes.test
- Keytest
- Oauth
- Tracker Service 2
- Sync Service
- Perf
- Scoring Service
- BUGS
- SECURITY
- Security
- Ingest Service
- M3 5 Flows.spec
- SYSTEM DESIGN 2
- BUGS 2
- Ashby Cohere
- Text
- Store
- Classify
- BUGS 3
- Retestc.test
- Bugs Retestb2
- Common
- Bugs Testerb
- Template
- Approval
- Loopback Server
- Applications Service 2
- Runs
- M4 Testerb.test
- Fake Google
- Xml Scan
- Zip Guard
- Zip Guard 2
- Repack Differential.test
- Answers 2
- Letter
- Ipc Channels
- BUGS 4
- GMAIL
- Readiness Index
- Markdown
- M3 4 Settings.spec
- Mime
- Gmail Service
- NOTES Startup
- Portfolio
- Tex Decode
- Resume Diff
- Tsconfig.base
- Package
- Tsconfig.web
- Repo
- Store 2
- Anthropic Fetch
- Issues
- Settings
- Package 2
- Package 3
- Discovery Service 2
- External Links
- M4 2 Install.spec
- Bugs Testerb 2
- NOTES Job Sources
- Applications Service 3
- Gmail Handlers
- Browser Cleanup.test
- NOTES Apply
- BUGS 5
- Rate Limit
- NOTES Tailoring
- Store 3
- Usage Store
- M2 5 Application Flow
- M2 2 Tailoring
- BUGS 6
- SECURITY 2
- M4 Testerb Ispackaged Spoof.spec
- WORKFLOW
- NOTES Wiring
- M2 1 Discovery
- USER CHECKLIST
- Package 4
- Xml Scan 2
- Ats Mock
- E2e Net Guard.test
- USER CHECKLIST 2
- Security Scripts.test
- Cloud
- Bugs Testera
- Bugs Testera 2
- NOTES Security Core
- M2 3 Apply
- Questions README
- Ui README
- Traceability.test
- M4 Exit Browser Profile.spec
- NOTES Browser
- App Notices Service
- Gmail Service 2
- Main Items.test
- Http
- Model Index
- Tsconfig.node
- REPORT
- REPORT 2
- Package 5
- Package 6
- SECURITY 3
- App Notices Service 2
- Store 4
- STATE
- Answer Crypto
- SYSTEM DESIGN 3
- Final Retest.test
- Package 7
- Worker
- Tsconfig
- Package 8
- Package 9
- Package 10
- Fixtures README
- SYSTEM DESIGN 4

## God Nodes (most connected - your core abstractions)
1. `vitest` - 235 edges
2. `ContentItem` - 59 edges
3. `Button()` - 56 edges
4. `test` - 53 edges
5. `IpcHandlers` - 51 edges
6. `call()` - 51 edges
7. `Logger` - 48 edges
8. `Icon()` - 47 edges
9. `zod` - 43 edges
10. `createTailoringService()` - 42 edges

## Surprising Connections (you probably didn't know these)
- `provider()` --calls--> `ClaudeProvider`  [EXTRACTED]
  tests/unit/llm/claude.test.ts → src/main/llm/claude.ts
- `pdfOf()` --calls--> `compileTex()`  [EXTRACTED]
  tests/unit/resume/ats.test.ts → src/main/resume/compiler.ts
- `bomb()` --calls--> `newWorkbook()`  [EXTRACTED]
  tests/e2e/tracker-worker-probe.ts → src/main/tracker/workbook.ts
- `make()` --indirect_call--> `redactor()`  [INFERRED]
  src/main/log/logger.ts → tests/security/m1-retestC/retestC.test.ts
- `accepted()` --calls--> `verifyTailoring()`  [EXTRACTED]
  tests/security/m2-exit/exit-tailoring.test.ts → src/main/tailoring/grounding.ts

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Packaged Launch Hardening** — docs_loop_m1_notes_security_core_launch_switch_allowlist, docs_loop_m1_notes_security_core_forbidden_packaged_env, docs_loop_m1_notes_security_core_electron_fuses, docs_loop_m1_notes_security_core_hardened_runtime [EXTRACTED 1.00]
- **Brand/Employer Grounding Bug Chain (R01-F01-X01-E05-G03)** — docs_loop_m2_bugs_b2_r01, docs_loop_m2_bugs_b2_f01, docs_loop_m2_bugs_b2_x01, docs_loop_m2_bugs_b2_e05, docs_loop_m2_bugs_b2_g03, docs_loop_m2_notes_tailoring_brand_name_rule [EXTRACTED 1.00]
- **M3 build waves A-D task cards** — docs_loop_m3_tasks_m3_0a_questions_tailoring, docs_loop_m3_tasks_m3_0b_main_carryover, docs_loop_m3_tasks_m3_0c_review_data, docs_loop_m3_tasks_m3_1_ui_foundation, docs_loop_m3_tasks_m3_2_application_review, docs_loop_m3_tasks_m3_3_content_profile, docs_loop_m3_tasks_m3_4_settings, docs_loop_m3_tasks_m3_5_onboarding_e2e [EXTRACTED 1.00]
- **Tester B round-1 security findings fixed by M3-F1** — docs_loop_m3_bugs_b3_b01, docs_loop_m3_bugs_b3_b02, docs_loop_m3_bugs_b3_b03, docs_loop_m3_bugs_b3_b04, docs_loop_m3_bugs_b3_b05, docs_loop_m3_bugs_b3_07 [EXTRACTED 1.00]
- **Gmail draft connection flow** — docs_loop_m2_tasks_m2_4_gmail_keys_reauth_gmail_oauth, docs_loop_m2_tasks_m2_4_gmail_keys_reauth_createdraft, docs_loop_m2_tasks_m2_4_gmail_keys_reauth_reauthgate, docs_setup_gmail_gmail_compose_scope, docs_setup_gmail_desktop_oauth_client, docs_loop_m2_tasks_m2_4_gmail_keys_reauth_seven_day_refresh_expiry [INFERRED 0.85]
- **Cover Letter Hardening Rounds 3-6** — docs_loop_m2_bugs_round3_default_deny, docs_loop_m2_bugs_round4_structural, docs_loop_m2_bugs_round5_cited_sentences, docs_loop_m2_bugs_round6_content_word_budget, docs_loop_m2_notes_tailoring_letterframing, docs_loop_m2_notes_tailoring_cited_sentence_schema, docs_loop_m2_notes_tailoring_content_word_budget [INFERRED 0.85]
- **M2 prepare pipeline (score, tailor, ground, cover letter)** — docs_loop_m2_tasks_m2_5_application_flow_prepare, docs_loop_m2_tasks_m2_2_tailoring_match_scoring, docs_loop_m2_tasks_m2_2_tailoring_tailoring_engine, docs_loop_m2_tasks_m2_2_tailoring_grounding_verifier, docs_loop_m2_tasks_m2_2_tailoring_cover_letter_screening_answers, docs_loop_m2_tasks_m2_2_tailoring_createresumeservice [INFERRED 0.85]
- **Human-in-the-loop safeguards (approval, no submit, user review)** — docs_loop_m3_report_approval_gate, docs_loop_workflow_never_click_submit, docs_loop_m3_bugs_user_edits_not_rechecked, docs_loop_m3_tasks_m3_2_application_review_application_review_screen [INFERRED 0.85]
- **Local/private host rejection hardening** — docs_loop_m0_bugs_testera_b0_a10, docs_loop_m0_bugs_retesta_b0_ra03, docs_loop_m0_bugs_retesta_b0_ra04, docs_loop_m0_bugs_retestb_b0_rb01, docs_loop_m0_bugs_retesta_ispublichostname [INFERRED 0.85]
- **Stop-before-submit enforcement** — docs_loop_m2_tasks_m2_3_apply_stop_before_submit_invariant, tests_fixtures_ats_readme_ats_mock_js, tests_fixtures_ats_greenhouse_hootsuite_submit_application_button, tests_fixtures_ats_lever_fullscript_btn_submit, tests_fixtures_ats_ashby_cohere_submit_application_button, docs_loop_m2_tasks_readme_never_submit_never_send_rule [INFERRED 0.85]
- **Discovery-to-apply pipeline** — docs_system_design_scheduler, docs_system_design_discovery_service, docs_system_design_normalize_dedupe_filter, docs_system_design_match_scoring, docs_system_design_tailoring_engine, docs_system_design_latex_renderer, docs_system_design_apply_orchestrator, docs_system_design_tracker_sync [EXTRACTED 1.00]
- **AI never acts: LLM safety controls** — docs_system_design_llm_gateway, docs_security_pii_redaction, docs_security_local_only_mode, docs_security_prompt_injection_defense, docs_security_grounding_verifier, docs_security_ai_request_preview [EXTRACTED 1.00]
- **macOS release integrity chain** — docs_security_electron_fuses, docs_setup_signing_adhoc_hardened_runtime, docs_setup_signing_entitlements, docs_setup_signing_asar_integrity, docs_setup_install_checksum_verification, docs_system_design_packaging_release [INFERRED 0.85]
- **Packaged-build integrity hardening against same-user tampering** — docs_loop_m4_bugs_b4_b01, docs_loop_m4_bugs_b4_b08, docs_loop_m4_bugs_b4_b07, docs_loop_m4_bugs_b4_x03, docs_loop_m4_bugs_build_time_e2e_constant, docs_loop_m4_tasks_m4_f1_integrity_lifecycle_asar_unpack_node_only [INFERRED 0.85]
- **Sensitive data at rest and in export (field encryption, export v3, browser scrub)** — docs_loop_m4_bugs_b4_03, docs_loop_m4_bugs_b4_04, docs_loop_m4_bugs_b4_x01, docs_loop_m4_report_export_v3, docs_loop_m4_report_answer_field_encryption, docs_loop_m4_tasks_m4_f2_privacy_tooling_docs_browser_profile_scrub [INFERRED 0.85]
- **M4 build, test and fix loop cards** — docs_loop_m4_tasks_m4_1_hardening_card, docs_loop_m4_tasks_m4_2_packaging_card, docs_loop_m4_tasks_m4_3_security_ci_card, docs_loop_m4_tasks_m4_4_release_flow_card, docs_loop_m4_tasks_m4_f1_integrity_lifecycle_card, docs_loop_m4_tasks_m4_f2_privacy_tooling_docs_card, docs_loop_m4_tasks_m4_f3_exit_fixes_card [EXTRACTED 1.00]

## Communities (204 total, 20 thin omitted)

### Community 0 - "Main Startup & Data Export"
Cohesion: 0.02
Nodes (61): drizzle-orm, StoredDraft, buildExportEntries(), buildExportZip(), collectExportSources(), dosTime(), EXPORT_FORMAT, EXPORT_JSON_NAME (+53 more)

### Community 1 - "HTTP Client & Transport"
Cohesion: 0.04
Nodes (69): E2E_SEAMS_ENV, E2eSeams, E2eSeamsModule, LaunchPersistent, DEFAULT_ALLOWED_HOSTS, HostAllowlist, normalizeAllowedHost(), HTTP_ERROR_CODES (+61 more)

### Community 2 - "Grounding & Rewrite Checks"
Cohesion: 0.04
Nodes (107): techTermsIn(), cleanSkill(), computeMatch(), isStop(), LEXICON_KEYS, PoolEvidence, poolEvidence(), STOP_WORDS (+99 more)

### Community 3 - "Re-auth Gate & IPC Wiring"
Cohesion: 0.04
Nodes (70): main(), MAX_PENDING_CONFIRMATIONS, registerApplicationHandlers(), createWipeGate(), gateHandlers(), HandlerContext, IpcHandler, IpcHandlers (+62 more)

### Community 4 - "UI Kit & IPC Client"
Cohesion: 0.04
Nodes (86): react, NAV_ITEMS, ReturnBar(), Shell(), RouteParamMap, ROUTES, ApplicationScreen(), ApplicationScreenProps (+78 more)

### Community 5 - "Tailoring Test Suites"
Cohesion: 0.05
Nodes (70): main(), createQuestionRepo(), createResumeService(), createMemorySkillCache(), createSkillCacheRepo(), questionHttp(), redactionRulesFrom(), createTailoringService() (+62 more)

### Community 6 - "Wipe, Bootstrap & Logging"
Cohesion: 0.04
Nodes (65): Core, CoreOptions, describeStartupError(), initCore(), StartupErrorMessage, WIPE_DESCRIPTION, wipeLocalData(), WipeOptions (+57 more)

### Community 7 - "PII Detection & Redaction"
Cohesion: 0.03
Nodes (83): Accept, BUILTIN_PATTERNS, collapse(), COMMON_WORD_NAMES, commonWordAccept(), createPiiRedactor(), ensureGlobal(), escapeRegExp() (+75 more)

### Community 8 - "Tailoring Service & Letter"
Cohesion: 0.04
Nodes (75): LlmGateway, LlmHandlerDeps, BuildResult, ResumeService, ResumeSelection, StructuredField, buildOnePage(), clone() (+67 more)

### Community 9 - "Review & Settings UI"
Cohesion: 0.04
Nodes (39): AiPreview(), Fixed(), LetterTab(), Sentence(), buildReview(), LABEL, OpenPdfButton(), AtsChecks() (+31 more)

### Community 10 - "LLM Gateway & Providers"
Cohesion: 0.05
Nodes (71): B1-B02 Repair retry quotes model text outside fence, Prompt-injection fencing with random boundary tokens, main(), ANTHROPIC_ORIGIN, ClaudeEffort, ClaudeProvider, ClaudeProviderOptions, ContentBlock (+63 more)

### Community 11 - "Discovery Integration Tests"
Cohesion: 0.05
Nodes (34): vitest, application, profile, createDiscoveryRepos(), DiscoveryRepos, makeJob(), openTestDb(), TestDb (+26 more)

### Community 12 - "DB Client & Field Crypto"
Cohesion: 0.04
Nodes (47): answerAad(), createAnswerCodec(), encryptPlaintextAnswers(), isBytes(), RawAnswerRow, sentencesAad(), applyKey(), DatabaseOpenError (+39 more)

### Community 13 - "Onboarding Steps & Shared UI"
Cohesion: 0.08
Nodes (78): prepareStatus(), formatElapsed(), ORDER_INDEX, PREPARE_RUN_ORDER, PrepareStep, stepIndex(), PrepareProgress(), SignOff() (+70 more)

### Community 14 - "Content & Wipe E2E"
Cohesion: 0.05
Nodes (38): appRoot, consoleProblems, appRoot, skipFirstRunSetup(), MOCK_KEYCHAIN, appRoot, appRoot, appRoot (+30 more)

### Community 15 - "M3 Security Retests"
Cohesion: 0.04
Nodes (38): artifact, opened(), MINIMAL_PDF, call(), emailJob(), fill(), Ctx, defaultProfileFor() (+30 more)

### Community 16 - "Job Source Adapters"
Cohesion: 0.06
Nodes (63): WorkplaceHint, workplaceHint(), AdzunaResultSchema, createAdzunaSource(), PageSchema, str, clampInt(), cleanTerm() (+55 more)

### Community 17 - "Review & Flow E2E"
Cohesion: 0.03
Nodes (38): playwright-core, FORMS, expectNotSubmitted(), inPageSubmitClicks(), appRoot, excel(), queue(), r() (+30 more)

### Community 18 - "Static Security Checks & CI"
Cohesion: 0.03
Nodes (43): dir, seen, startStartupTexSweep(), sweepOrphanedTexDirs(), KEYCHAIN, Result, KEYCHAIN, KEYCHAIN (+35 more)

### Community 19 - "Discovery Scheduler & Setup Gate"
Cohesion: 0.04
Nodes (29): RunTrigger, StartResult, createScheduler(), arm(), due(), isReady(), launch(), runDue() (+21 more)

### Community 20 - "Apply Service & Adapters"
Cohesion: 0.06
Nodes (45): ADAPTERS, ashby, AtsAdapter, ConfirmationRules, greenhouse, HealthAnchor, lever, inside() (+37 more)

### Community 21 - "Draft Prose Checks"
Cohesion: 0.04
Nodes (54): SENSITIVE_STATEMENT, checkCitedParagraphs(), Cited, CitedParagraph, CitedSentence, clip(), createDraftChecker(), namedPosting() (+46 more)

### Community 22 - "Company Registry"
Cohesion: 0.06
Nodes (38): adapterFor(), addBoardsWithinBudget(), ARCHIVED_BOARD_COOLDOWN_DAYS, compact(), createGrowthBudget(), drainBacklog(), growFromJobs(), GrowthBudget (+30 more)

### Community 23 - "Fake Anthropic & LLM Security"
Cohesion: 0.07
Nodes (40): zod, isLlmError(), createLlmGateway(), claudeProvider(), ollamaProvider(), record(), resolve(), isRemote() (+32 more)

### Community 24 - "Settings Model & Panels"
Cohesion: 0.07
Nodes (47): AiPanelProps, ANTHROPIC_TERMS_URL, MODEL_IDS, add(), AiSettings, CLAUDE_MODEL_LABELS, DEFAULT_MODEL_BY_TASK, DISCOVERY_SOURCES (+39 more)

### Community 25 - "Discovery Repos"
Cohesion: 0.05
Nodes (40): RozgarOrm, boardProbe, boardValidator, company, job, match, sourceQuota, AppliedHistory (+32 more)

### Community 26 - "Location & Dedupe"
Cohesion: 0.06
Nodes (54): B1-RA03 Canada / Remote US becomes remote_ca, B1-A03 Dedupe misses legal-suffix company names, B1-A04 Remote US/Canada loses remote type, dedupeJobs (prefers board over aggregator), dedupeCompanyKey(), dedupeHash(), dedupeJobs(), DedupeResult (+46 more)

### Community 27 - "Review Queue Screen"
Cohesion: 0.06
Nodes (49): AnswersTab(), Control(), SOURCE_TONE, isKnownChoice(), multiValues(), activeFilterCount(), DEFAULT_FILTERS, QUEUE_PAGE (+41 more)

### Community 28 - "Application Contracts"
Cohesion: 0.03
Nodes (58): ANSWER_ORIGINS, AnswerOriginSchema, Application, ApplicationDraftEdits, ApplicationDraftEditsSchema, ApplicationListItem, ApplicationListItemSchema, ApplicationSchema (+50 more)

### Community 29 - "Applications Service"
Cohesion: 0.07
Nodes (32): applicationDir(), ArtifactFile, displayFileName(), pruneRevisions(), sha256Hex(), writeRevision(), activityWindowStart(), checkLimits() (+24 more)

### Community 30 - "Form Field Matcher & Fill"
Cohesion: 0.06
Nodes (44): clip(), comboboxOptions(), DEFAULT_FILL_TIMINGS, ESC(), FieldReport, FieldStatus, fillApplicationForm(), fillChoice() (+36 more)

### Community 31 - "LaTeX Compiler"
Cohesion: 0.06
Nodes (46): activeDirs, classify(), CompileError, CompileErrorCode, CompileResult, compileTex(), createLockedDir(), DEFAULT_COMPILE_TIMEOUT_MS (+38 more)

### Community 32 - "Tracker Workbook"
Cohesion: 0.08
Nodes (49): columnForHeader(), EXCEL_LOCK_FILE_NAME, HEADER_LOOKUP, normalizeHeader(), parseTrackerStatus(), STATUS_LOOKUP, TRACKER_COLUMN_KEYS, TRACKER_SHEET_NAME (+41 more)

### Community 33 - "Release Scripts & Checksums"
Cohesion: 0.07
Nodes (46): extractAsar(), indexes, indexOf(), listAsar(), readAsarFile(), readAsarHeader(), asarProblems(), E2E_BUNDLE_MARKERS (+38 more)

### Community 34 - "Posting Normalization & HTML"
Cohesion: 0.09
Nodes (47): classifyRoleFamily(), inferLevel(), canonicalUrl(), asciiLower(), BLOCK_RE, decodeEntities(), DROP_OPEN_RE, DROP_WITH_CONTENT (+39 more)

### Community 35 - "M3 Tester A Harness"
Cohesion: 0.09
Nodes (28): detectTexEngine(), SETUP_STORAGE_KEY, messages(), messages(), AXE_SOURCE, checkBothThemes(), csp, settle() (+20 more)

### Community 36 - "Secrets Store & Last Used"
Cohesion: 0.07
Nodes (31): IpcHandlerError, KeyTesterDeps, registerSecretsHandlers(), SecretsHandlerDeps, createSecretsStore(), forgetUse(), read(), readLastUsed() (+23 more)

### Community 37 - "First-Run Onboarding"
Cohesion: 0.06
Nodes (36): container, advance(), AiLike, aiReady(), complete(), FRESH, isStep(), loadProgress() (+28 more)

### Community 38 - "Excel Worker Host"
Cohesion: 0.05
Nodes (34): Child, ChildEvents, ChildExit, ChildHandle, createExcelHost(), dispatch(), fail(), start() (+26 more)

### Community 39 - "No-Submit DOM Guard"
Cohesion: 0.06
Nodes (26): DomElement, DomEvent, DomWindow, armSubmitBlocker(), BlockerArgs, ClickPurpose, ClickVerdict, InspectArgs (+18 more)

### Community 40 - "Renderer Test Helpers"
Cohesion: 0.11
Nodes (36): @testing-library/react, App(), GITHUB_USER_RE, formatIpcErrorMessage(), application(), item(), LETTER, pool() (+28 more)

### Community 41 - "Content Screen"
Cohesion: 0.09
Nodes (44): ContentScreen(), focusLater(), SOURCE_OPTIONS, SourceFilter, TABS, bestTabFor(), boldSegments(), BULLET_FIELDS (+36 more)

### Community 42 - "DB Schema & Migrations"
Cohesion: 0.05
Nodes (12): B0-RA05: Company name-key dedupe over-merges, B0-A06: Company registry does not dedupe slug-less employers, MAX_STORED_QUESTIONS, QuestionRepo, answer, applicationQuestion, boardBacklog, jobSkills (+4 more)

### Community 43 - "Tracker Hardening Tests"
Cohesion: 0.07
Nodes (32): resolveTrackerWorker(), checkZipBomb(), CANONICAL, DvModel, editPart(), editZip(), FixtureOpts, realisticTracker() (+24 more)

### Community 44 - "M2 Tester A E2E"
Cohesion: 0.06
Nodes (20): vite, appRoot, Plan, connectGmail(), pending(), queue(), r(), setLimits() (+12 more)

### Community 45 - "Tracker Zip Guard"
Cohesion: 0.05
Nodes (44): M1 Retest A2 Findings, B1-RA2-01 Zip guard and JSZip disagree on entry names, B1-RA2-02 Guard ignores styles.xml and shared-string refs, B1-RA2-03 Whole-column Status dropdown makes tracker too large, B1-RA2-04 x14:dataValidation reported corrupt, B1-RA2-06 Free-text phrase before province becomes city, B1-B06 Tracker.xlsx zip bomb exhausts main memory, startTag() (+36 more)

### Community 46 - "Tracker Service"
Cohesion: 0.08
Nodes (34): B1-RA06 Hard-linked Tracker.xlsx copied to backup, B1-B07 Tracker.xlsx symlink copies target into backup, ROZGAR_ID_RE, TRACKER_FILE_NAME, TRACKER_NUMBERS_NAME, ExcelWorkerOptions, createNodeTrackerFs(), TrackerFileStat (+26 more)

### Community 47 - "Ingest Hostile Input Tests"
Cohesion: 0.09
Nodes (32): createIngestService(), ContentItemSchema, services(), BELL, BIDI, ESC, FORBIDDEN, LRI (+24 more)

### Community 48 - "Job & Company Contracts"
Cohesion: 0.05
Nodes (42): applyFilter(), ApplyFilterOptions, FilterableJob, fold(), IdSchema, ShortTextSchema, ATS_TYPES, AtsTypeSchema (+34 more)

### Community 49 - "Content Contracts & Grounding Exit"
Cohesion: 0.05
Nodes (33): CONTENT_SECTIONS, ContentFieldsSchema, ContentItem, ContentItemCreateInput, SOURCE_REF_KINDS, SourceRef, SourceRefKindSchema, SourceRefSchema (+25 more)

### Community 50 - "E2E Net Guard"
Cohesion: 0.07
Nodes (43): appRoot, targets(), RFC-5737, hostOf(), hostsTried(), BROWSER_EXIT_MS, browserAlive(), browserPidsSince() (+35 more)

### Community 51 - "IPC Router"
Cohesion: 0.06
Nodes (28): clip(), createIpcRouter(), dispatch(), dispatchUnsafe(), register(), reportInternal(), fail(), inputErrorMap() (+20 more)

### Community 52 - "TeX Resume Importer"
Cohesion: 0.13
Nodes (41): classifyHeading(), EntryParse, findTopLevel(), HeaderResult, HeadingKind, headingKind(), HeadingParse, ImportState (+33 more)

### Community 53 - "Number Grounding"
Cohesion: 0.06
Nodes (37): sourceContext(), TailorDraft, close(), COUNT_END, COUNT_SKIP, extractNumbers(), kindAfter(), MAGNITUDES (+29 more)

### Community 54 - "GitHub Import & Ollama"
Cohesion: 0.09
Nodes (39): B1-RA2-07 Cleaning deletes ZWNJ/ZWJ needed by Persian/Indic, B1-RA04 Default-ignorable code points survive cleaning, B1-A07 Unicode tag chars survive ingestion cleaning, fetchGithubCandidates(), GITHUB_API, isRateLimited(), languageShares(), nextPageUrl() (+31 more)

### Community 55 - "Tracker Test Helpers"
Cohesion: 0.09
Nodes (34): TRACKER_COLUMNS, trackerRowIdFor(), defuseFormula(), EXCEL_MAX_CELL_CHARS, safeCellText(), safeHyperlink(), stripXmlInvalid(), truncateCell() (+26 more)

### Community 56 - "Screening Question Capture"
Cohesion: 0.14
Nodes (35): ASHBY_GRAPHQL_URL, ashbyQuestionsRequest(), KINDS, parseAshbyQuestions(), fromDemographic(), fromQuestion(), greenhouseQuestionsUrl(), kindOf() (+27 more)

### Community 57 - "Profile Screen"
Cohesion: 0.08
Nodes (38): ProfileBasics, draftSignature(), ErrorMap, fromDraft(), fromTri(), Gender, GENDER_LABELS, issueKey() (+30 more)

### Community 58 - "Packaged Release Tests"
Cohesion: 0.05
Nodes (24): @electron/fuses, [input, electronVersion, outFile], issues, run, toolPkg, READINESS_MESSAGES, childProcess, dns (+16 more)

### Community 59 - "Packaged Flow & Startup Stress"
Cohesion: 0.06
Nodes (26): appCodeDigest(), bundleOf(), deleteKeychainItem(), foreignSockets(), KEYCHAIN_SERVICE, processesMatching(), processTree(), readAppLog() (+18 more)

### Community 60 - "ATS Checker"
Cohesion: 0.11
Nodes (36): AtsOptions, check(), checkAts(), checkLetterAts(), digits(), evaluate(), evaluateLetter(), iconCodePoints() (+28 more)

### Community 61 - "Job Bank & Board Slugs"
Cohesion: 0.09
Nodes (33): RFC-4180, ADZUNA_API, AdzunaSearch, AdzunaSourceOptions, BoardPayload, BoardRef, detectAtsType(), detectBoard() (+25 more)

### Community 62 - "Tailoring Prompts & Context"
Cohesion: 0.09
Nodes (37): entryText(), allowedSkills(), bulletLine(), byOrder(), clipText(), headingLine(), HEADINGS, isSupplementary() (+29 more)

### Community 63 - "IPC Contracts"
Cohesion: 0.06
Nodes (36): Window, APPLICATION_STATUSES, ProfilePatchSchema, IsoDateTimeSchema, ContentItemCreateSchema, ContentItemPatchSchema, ImportResultSchema, APP_NOTICE_KINDS (+28 more)

### Community 64 - "Discovery Service"
Cohesion: 0.06
Nodes (10): AppliedDropReason, AppliedIndex, buildAppliedIndex(), BOARD_FACTORIES, BOARD_SOURCES, BoardListing, Collected, CurrentRun (+2 more)

### Community 65 - "Robots.txt & Parsers"
Cohesion: 0.09
Nodes (27): RFC-9309, M1 Retest A Findings, B1-RA2-05 robots budget stops ordinary large files, B1-RA02 robots rule cap fails open, B1-RA05 robots work budget too tight, B1-A08 robots.txt matching cost unbounded, looksLikeSpaShell(), compileRule() (+19 more)

### Community 66 - "Rozgar Browser & Cleanup"
Cohesion: 0.09
Nodes (30): ACTION_TIMEOUT_MS, applyLaunchOptions(), applyPrivacyPrefs(), applyProfileDir(), BROWSER_CHANNELS, BrowserChannel, BrowserHostOptions, clearSiteData() (+22 more)

### Community 67 - "Content Pool Store"
Cohesion: 0.10
Nodes (23): ContentHandlerDeps, registerContentHandlers(), userError(), importMasterTex(), MAX_TEX_BYTES, mergeTexImport(), readTexFileCapped(), same() (+15 more)

### Community 68 - "Resume Renderer & Escaping"
Cohesion: 0.11
Nodes (31): accented(), ACCENTS, ASCII_SPECIALS, escapeLatex(), EscapeWarn, isInvisible(), isSpace(), latexUrl() (+23 more)

### Community 69 - "Artifact Retention"
Cohesion: 0.08
Nodes (23): createRetention(), arm(), runNow(), effectiveRetentionDays(), IN_PROGRESS_STATUSES, isExpired(), listOrEmpty(), lstatOrNull() (+15 more)

### Community 70 - "Security Scan & Audit Scripts"
Cohesion: 0.10
Nodes (29): ALLOW_FILE, main(), npmJson(), root, RUNTIME_PACKAGES, shippedDevDependencies(), ALLOW_FILE, downLevel() (+21 more)

### Community 71 - "PDF Host & Text"
Cohesion: 0.10
Nodes (27): createPdfHost(), run(), start(), DEFAULT_PDF_HEAP_MB, DEFAULT_PDF_TIMEOUT_MS, extractPdfTextOffThread(), PDF_WORKER_FILE, PdfHost (+19 more)

### Community 72 - "Source Test Helpers"
Cohesion: 0.12
Nodes (19): toDiscoveryErrors(), createGreenhouseSource(), normalizeGreenhouse(), boardsFromJobs(), FixtureWeb, fetchAndNormalize(), recordedClient(), FakeHttpClient (+11 more)

### Community 73 - "Job Repo & Discovery Handlers"
Cohesion: 0.06
Nodes (7): DiscoveryHandlerDeps, registerDiscoveryHandlers(), DiscoveryService, Services, JobRepo, Retention, Scheduler

### Community 74 - "Text File Import & Merge"
Cohesion: 0.11
Nodes (27): canonical(), groupKey(), IngestCandidates, isProtected(), mergeCandidates(), mergeSupplementary(), sameItem(), similarity() (+19 more)

### Community 75 - "Answers"
Cohesion: 0.09
Nodes (29): AnswerDraft, BOOLEAN_OPTIONS, CHOICE_KINDS, citizenshipIntent(), classifyQuestion(), isMotivationQuestion(), isOpenEnded(), LEAD_IN (+21 more)

### Community 76 - "SYSTEM DESIGN"
Cohesion: 0.07
Nodes (18): B0-A01: Email-application jobs cannot be represented, Lost or compromised device procedure, Residual risks (accepted), At-rest test after full mocked flow, Export format version 3 (rozgar-export.json, sensitive/profile.json, sensitive/answers.json), M4-3 bugs B4-02..B4-05 (fixed in M4-F2), Readiness notices (LaTeX, Chrome/Edge, Ollama), Apply orchestrator (+10 more)

### Community 77 - "Electron Builder"
Cohesion: 0.06
Nodes (33): afterPack, appId, asar, smartUnpack, asarUnpack, copyright, directories, buildResources (+25 more)

### Community 78 - "Ci"
Cohesion: 0.06
Nodes (33): name, runs-on, steps, timeout-minutes, concurrency, cancel-in-progress, group, name (+25 more)

### Community 79 - "Contracts M0 Round2 Fixes.test"
Cohesion: 0.08
Nodes (21): drizzle-kit@0.31.11, drizzle-kit, schema, ARTIFACT_KINDS, PreparedApplicationSchema, companyNameKey(), CompanyNameKeySchema, CompanySchema (+13 more)

### Community 80 - "Keytest"
Cohesion: 0.08
Nodes (26): ENV, main(), KeyTestHandlerDeps, registerKeyTestHandlers(), ADZUNA_SEARCH_URL, ANTHROPIC_MODELS_URL, ANTHROPIC_VERSION, createKeyTester() (+18 more)

### Community 81 - "Oauth"
Cohesion: 0.10
Nodes (28): RFC-7009, main(), memoryKeyWrapper(), buildAuthUrl(), CLIENT_ID_PATTERN, CLIENT_SECRET_PATTERN, clientCredentialsFromSecrets(), exchangeCode() (+20 more)

### Community 82 - "Tracker Service 2"
Cohesion: 0.14
Nodes (28): isLockError(), ConcurrentEdit, createTrackerService(), backUp(), checkNumbers(), corrupt(), currentPath(), fsCall() (+20 more)

### Community 83 - "Sync Service"
Cohesion: 0.09
Nodes (14): exceljs, createTrackerSync(), realTimers, STOP_REASONS, SUBMITTED, SyncReport, SyncTrigger, TrackerSync (+6 more)

### Community 84 - "Perf"
Cohesion: 0.14
Nodes (25): MAX_ROBOTS_CHARS, CAL_TEXT, CALIBRATION_REFERENCE_MS, calibrationLoop(), expectDurationWithin(), expectWithinBudget(), expectWithinBudgetAsync(), factorOf() (+17 more)

### Community 85 - "Scoring Service"
Cohesion: 0.14
Nodes (21): jobHash(), JobLike, jobPromptText(), MAX_JOB_DESCRIPTION_CHARS, MatchResult, buildScoreRequest(), SCORE_MAX_TOKENS, SCORE_SYSTEM_PROMPT (+13 more)

### Community 86 - "BUGS"
Cohesion: 0.10
Nodes (27): M3 Bug Ledger, B2-FA04 Startup hang at will-finish-launching, B3-01 gmail.disconnect revoked:false raises no notice, B3-02 Identical scores in screenshot (seam artefact), B3-08 Accommodation questions classified as disability, B3-09 ATS-failed resume PDF cannot be opened for viewing, B3-A01 Empty queue misleads when postings unscored, B3-A04 Catch-up search runs before setup finished (+19 more)

### Community 87 - "SECURITY"
Cohesion: 0.10
Nodes (19): Milestone loop (plan, build, merge, test, fix, retest), Protected assets, CI workflow (GitHub Actions on macOS, ci.yml), Electronegativity scan with counted allowlist, npm audit gate with expiring allowlist, npm run test:security suite, Threat model T1-T11, Installing Rozgar on a Mac (INSTALL.md) (+11 more)

### Community 88 - "Security"
Cohesion: 0.11
Nodes (20): E2E_MODES, AppProtocolOptions, createAppProtocolHandler(), isInside(), MIME_TYPES, mimeTypeFor(), resolveAppPath(), textResponse() (+12 more)

### Community 89 - "Ingest Service"
Cohesion: 0.15
Nodes (20): fromHttpError(), INGEST_ERROR_CODES, IngestError, IngestErrorCode, isIngestError(), GithubIngestOptions, MergeOptions, MergeOutcome (+12 more)

### Community 90 - "M3 5 Flows.spec"
Cohesion: 0.09
Nodes (20): launch(), appRoot, axe(), AXE_SOURCE, checkBothThemes(), consoleErrors, cspViolations, env() (+12 more)

### Community 91 - "SYSTEM DESIGN 2"
Cohesion: 0.09
Nodes (24): B0-A04: LlmResponse does not report model or cache usage, B0-A05: JobSource cannot express Job Bank employer discovery, LlmProvider interface, B3-A03 No way back to setup (Back to setup bar), Preview AI request, First run guide (FIRST-RUN.md), Back to setup bar, First-run privacy summary (+16 more)

### Community 92 - "BUGS 2"
Cohesion: 0.11
Nodes (25): Profile.letterMotivation, ai.ollamaStatus channel, B3-03 Duplicated cited-paragraph checker, B3-04 Rozgar Chrome update check leaks into next e2e spec, B3-A05 Queue titles truncated at 1024x700, B3-A09 Setup motivation wording misleads, M3 final test state (6631 check / 4177 security / 189 e2e), M3-0c Review Data Card (+17 more)

### Community 93 - "Ashby Cohere"
Cohesion: 0.16
Nodes (26): Greenhouse/Lever/Ashby fillers, Confirmation detection, Ashby Cohere application fixture, Cohere application limits notice, Ashby Submit Application button, Ashby work authorization/sponsorship questions, Ashby Wealthsimple application fixture, Interview Recording Consent field (+18 more)

### Community 94 - "Text"
Cohesion: 0.13
Nodes (24): locationMatch(), ANSWER_HINT, canonSpellings(), contentTokens(), distinctTerms(), FUZZY_MAX, labelSimilarity(), NEGATING_PREFIXES (+16 more)

### Community 95 - "Store"
Cohesion: 0.11
Nodes (9): Logger, LoggerOptions, Redactor, ProfileHandlerDeps, registerProfileHandlers(), createProfileStore(), PROFILE_FIELDS, ProfileStore (+1 more)

### Community 96 - "Classify"
Cohesion: 0.09
Nodes (21): ADMIN, classifyWords(), INTERN, JUNIOR, MID, NEW_GRAD, NOT_SENIOR, SALES (+13 more)

### Community 97 - "BUGS 3"
Cohesion: 0.13
Nodes (20): M2 Bug Ledger, B2-08 E2E Run Reached Real Internet, B2-11 Screening Questions Not Captured Before Prepare, B2-A01 Status Monotonic (Applied never reverts), B2-E01 Letter Framing Injection via Posting Values, B2-E05 Unlisted Brand Skills As Employer, B2-F01 Pool Skill As Employer Name, B2-FA04 Intermittent Startup Hang Under Load (+12 more)

### Community 98 - "Retestc.test"
Cohesion: 0.13
Nodes (17): ALLOWED_PACKAGED_SWITCHES, AllowedSwitch, firstDisallowedSwitch(), firstForbiddenEnv(), FORBIDDEN_PACKAGED_ENV, isSwitchLike(), REVIEWED_HARMLESS_PACKAGED_ENV, switchName() (+9 more)

### Community 99 - "Bugs Retestb2"
Cohesion: 0.10
Nodes (24): after-pack.cjs (electron-builder afterPack hook), M1 Retest B Findings, M1 Retest B2 Findings, B1-RB2-01 Phone patterns mask salary/date ranges, B1-RB2-02 Profile salary leaks in natural spellings, B1-RB2-03 Profile value substring of redaction tag breaks requests, B1-RB2-04 Profile values match exact whitespace only, B1-RB2-05 Env vars change packaged build behaviour (+16 more)

### Community 100 - "Common"
Cohesion: 0.11
Nodes (23): RFC-1918, M0 Retest A Findings, B0-RA02: JobRecord applyUrl/applyEmail optional vs nullable DB, B0-RA03: HttpsUrlSchema accepts LAN-only host names, B0-RA04: isPublicHostname fails open for unbracketed IPv6/shorthand IPv4, isPublicHostname predicate (SSRF guard), B0-A10: HttpsUrlSchema accepts credentials and private hosts, HttpsUrl (+15 more)

### Community 101 - "Bugs Testerb"
Cohesion: 0.12
Nodes (23): M0 Bug Ledger, app.openExternal gated channel (rate-limited, confirm dialog), app://rozgar privileged custom scheme, B0-01: Content pool has no create/remove channels, M0 Retest B Findings, Allowlist breadth as silent exfiltration channel, B0-RB01: app.openExternal allows loopback/private/link-local hosts, M0 Tester B Findings (+15 more)

### Community 102 - "Template"
Cohesion: 0.09
Nodes (19): ContentSectionTemplate, ContentSectionTemplateSchema, EntryTemplateSchema, fillSlots(), ListTemplateSchema, raw, ResumeTemplateSchema, SECTION_LAYOUTS (+11 more)

### Community 103 - "Approval"
Cohesion: 0.16
Nodes (19): ActionId, ActionInputs, actionsFor(), ActionView, CHANNEL_HELP, FillSummary, parseFillDetail(), ApprovalInputs (+11 more)

### Community 104 - "Loopback Server"
Cohesion: 0.13
Nodes (20): RFC-8252, GmailError, CallbackResult, DEFAULT_CALLBACK_TIMEOUT_MS, LOOPBACK_HOST, LoopbackReceiver, page(), PAGE_DENIED (+12 more)

### Community 106 - "Runs"
Cohesion: 0.09
Nodes (7): discoveryRun, AcquireResult, createRunRepo(), RunFinish, RunRepo, RunState, RunTrigger

### Community 107 - "M4 Testerb.test"
Cohesion: 0.12
Nodes (17): LABEL, MISSING, OpenArtifactOptions, openArtifactWith(), resolveOpenableArtifact(), revisionWrittenAt(), DAY_MS, removedAfterMessage() (+9 more)

### Community 108 - "Fake Google"
Cohesion: 0.17
Nodes (19): createGmailTokenStore(), GMAIL_COMPOSE_SCOPE, BrowserOptions, createFakeGoogle(), browser(), FakeGoogle, FakeGoogleOptions, hitLoopback() (+11 more)

### Community 109 - "Xml Scan"
Cohesion: 0.15
Nodes (20): Action, attributes(), Corrupt, decodeXmlText(), escapeXml(), isSpace(), MAX_TAG_CHARS, NO_HANDLER (+12 more)

### Community 110 - "Zip Guard"
Cohesion: 0.15
Nodes (16): TooLarge, canonicalTag(), CellReader, centralDirectory(), checkEntries(), checkName(), classify(), droppedContent() (+8 more)

### Community 111 - "Zip Guard 2"
Cohesion: 0.15
Nodes (10): Budget, inflateCounting(), PartWriter, repack(), inflate(), part(), resolve(), stylesHandler() (+2 more)

### Community 112 - "Repack Differential.test"
Cohesion: 0.10
Nodes (14): CellKind, RepackUsage, cellXml(), Gen, KIND, letters(), load(), originalLoads() (+6 more)

### Community 113 - "Answers 2"
Cohesion: 0.12
Nodes (19): answerEdits(), AnswerInput, AnswerRow, AnswerSource, answerSource(), blankRequired(), buildAnswers(), FileQuestion (+11 more)

### Community 114 - "Letter"
Cohesion: 0.22
Nodes (19): assembleLetterText(), ClosestSource, closestSource(), letterChanged(), LetterSentence, Match, motivationKey(), OPENINGS (+11 more)

### Community 115 - "Ipc Channels"
Cohesion: 0.13
Nodes (18): B0-A08: IpcError.issues never reaches the renderer, IpcResult error envelope + parseIpcError, buildApi(), errorMessage(), ErrorNext, ExplainedError, explainError(), Rule (+10 more)

### Community 116 - "BUGS 4"
Cohesion: 0.16
Nodes (19): M1 Bug Ledger, B1-01 ai.claudeModelByTask Setting, B1-02 pdf.js Worker (deferred M3), B1-03 @napi-rs/canvas Exclusion (deferred M4), B1-04 Tracker Worker Isolation (utilityProcess), B1-06 TeX Compile Dir Sweep Race, B1-B06 Tracker XLSX Bomb (Normalize-then-Parse), Shared Perf Timing Helper (tests/helpers/perf.ts) (+11 more)

### Community 117 - "GMAIL"
Cohesion: 0.14
Nodes (20): M2-0b Core carry-overs card, B1-08 wipe.spec DIPS flake, B1-RC03 script-aware name word boundaries, B1-RC04 phone separators and phrase inflections, B1-RC05 NODE_COMPILE_CACHE forbidden packaged env, FORBIDDEN_PACKAGED_ENV, M2-4 Gmail, key tests, re-auth card, Gmail OAuth (PKCE, loopback, gmail.compose) (+12 more)

### Community 118 - "Readiness Index"
Cohesion: 0.13
Nodes (14): checkDiskEncryption(), checkReadiness(), DISK_ENCRYPTION_MESSAGE, DISK_ENCRYPTION_NOTICE_ID, DiskEncryptionDeps, DiskEncryptionNotices, DiskEncryptionState, parseFdesetupStatus() (+6 more)

### Community 119 - "Markdown"
Cohesion: 0.18
Nodes (17): decodeReadme(), block(), dropCodeFences(), EM_AFTER, forwardFinder(), inline(), isTableSeparator(), isWs() (+9 more)

### Community 120 - "M3 4 Settings.spec"
Cohesion: 0.11
Nodes (12): appRoot, axe(), AXE_SOURCE, consoleProblems, launch(), launchEnv(), openSettings(), SCREENS_DIR (+4 more)

### Community 121 - "Mime"
Cohesion: 0.19
Nodes (17): RFC-2045, RFC-2047, RFC-5322, base64Lines(), buildMimeMessage(), encodeHeaderValue(), invalid(), MAX_ATTACHMENT_BYTES (+9 more)

### Community 122 - "Gmail Service"
Cohesion: 0.13
Nodes (17): RFC-7636, codeChallengeS256(), createCodeVerifier(), createState(), CreatedDraft, DraftSchema, GMAIL_API, GMAIL_DRAFTS_URL (+9 more)

### Community 123 - "NOTES Startup"
Cohesion: 0.16
Nodes (18): B4-01 Scheduled runs gated on a proxy for setup finished, B4-B03 security:audit never gates advisories on shipped Electron, M4 bug ledger, B2-FA04 start-up hang under load, B2-FA04 start-up hang investigation, security.spec.ts fixed out/e2e-path-probe directory, m4-4-startup-stress.spec.ts (opt-in), macOS window restoration disabled (ApplePersistenceIgnoreState) (+10 more)

### Community 124 - "Portfolio"
Cohesion: 0.15
Nodes (16): basePathOf(), fetchPortfolioCandidates(), HEADING, inScope(), loadRobots(), MARKERS, pageKey(), ParsedPage (+8 more)

### Community 125 - "Tex Decode"
Cohesion: 0.14
Nodes (19): ACCENT_MARKS, bold(), commentStart(), DECLARATIONS, Decoded, decodeInner(), decodeMath(), DecodeState (+11 more)

### Community 126 - "Resume Diff"
Cohesion: 0.17
Nodes (15): BulletChange, BulletDiff, byOrder(), diffResume(), diffSkills(), Heading, isMaster(), ItemDiff (+7 more)

### Community 127 - "Tsconfig.base"
Cohesion: 0.10
Nodes (19): compilerOptions, esModuleInterop, exactOptionalPropertyTypes, forceConsistentCasingInFileNames, isolatedModules, module, moduleResolution, noEmit (+11 more)

### Community 128 - "Package"
Cohesion: 0.11
Nodes (19): devDependencies, axe-core@4.14.0, electron-builder@26.18.0, @electron/fuses@1.8.0, exceljs@4.4.0, jsdom@30.1.3, react@19.3.1, react-dom@19.3.1 (+11 more)

### Community 129 - "Tsconfig.web"
Cohesion: 0.11
Nodes (17): compilerOptions, composite, jsx, lib, tsBuildInfoFile, types, extends, include (+9 more)

### Community 131 - "Store 2"
Cohesion: 0.18
Nodes (11): appSetting, createSettingsStore(), get(), persist(), deleteStoredSettings(), rowKey(), Section, SECTIONS (+3 more)

### Community 132 - "Anthropic Fetch"
Cohesion: 0.15
Nodes (14): IngestHttpClient, ALLOWED_PATHS, ALLOWED_QUERY_KEYS, AnthropicFetchOptions, checkUrl(), createAnthropicFetch(), DROPPED_RESPONSE_HEADERS, FetchLike (+6 more)

### Community 133 - "Issues"
Cohesion: 0.16
Nodes (14): areaOf(), clip(), explainIssue(), groupIssues(), IssueArea, IssueGroups, issueReason(), OUTCOME (+6 more)

### Community 134 - "Settings"
Cohesion: 0.11
Nodes (17): DISCOVERY_SOURCE_IDS, RoleFamilySchema, LlmProviderIdSchema, CLAUDE_MODEL_IDS, ClaudeModelId, ClaudeModelIdSchema, DiscoverySettingsSchema, MAX_SAVED_SEARCHES (+9 more)

### Community 135 - "Package 2"
Cohesion: 0.12
Nodes (16): author, description, electron-vite@6.0.0, @testing-library/dom@10.4.2, typescript@6.0.3, engines, node, license (+8 more)

### Community 136 - "Package 3"
Cohesion: 0.12
Nodes (17): scripts, build, check, db:generate, dev, dist:mac, dist:win, lint (+9 more)

### Community 137 - "Discovery Service 2"
Cohesion: 0.19
Nodes (17): createDiscoveryService(), execute(), fillQueue(), knownBoard(), loadAppliedIndex(), markClosed(), normalizeAll(), resolveCompany() (+9 more)

### Community 138 - "External Links"
Cohesion: 0.21
Nodes (13): createExternalLinkOpener(), createRateLimiter(), EXTERNAL_LINK_ALLOWLIST, EXTERNAL_LINK_MAX_PER_WINDOW, EXTERNAL_LINK_WINDOW_MS, ExternalLinkDeps, isAllowlistedHost(), isSafeExternalUrl() (+5 more)

### Community 139 - "M4 2 Install.spec"
Cohesion: 0.16
Nodes (11): appRoot, AsarEntry, binary(), bundleProcesses(), foreignSockets(), launch(), processTree(), quitWith() (+3 more)

### Community 140 - "Bugs Testerb 2"
Cohesion: 0.14
Nodes (16): Wipe Gate (B1-RB04), B2-03 HttpClient.postForm for OAuth, B2-06 Grounding False-Rejection Rate, M2 Tester B Findings, B2-05 Random Boundary Test Flake, B2-B06 One Re-auth Approval Covers Different Action, B2-B07 Disconnect Forgets Unrevoked Token, B2-B10 Match Score Inflation (+8 more)

### Community 141 - "NOTES Job Sources"
Cohesion: 0.16
Nodes (15): M1-2 Job Sources Notes, ReportingJobSource / SourceFetchReport, Verified Greenhouse/Lever/Ashby seed slugs, M1-3 Resume Pipeline Notes, ATS checks (9 checks), createResumeService().build, M1-1 Security Core Card, M1-2 Job Sources Card (+7 more)

### Community 142 - "Applications Service 3"
Cohesion: 0.20
Nodes (15): automates(), createApplicationService(), captureQuestions(), draftOf(), keepStoredFiles(), letterFiles(), limitsCheck(), requireApproved() (+7 more)

### Community 143 - "Gmail Handlers"
Cohesion: 0.20
Nodes (10): GMAIL_ERROR_CODES, GmailErrorCode, GmailHandlerDeps, registerGmailHandlers(), settingsGmailStatus(), toIpcError(), DraftAttachment, OAuthClient (+2 more)

### Community 145 - "NOTES Apply"
Cohesion: 0.18
Nodes (11): Rozgar Session Handoff, B2-07 applications.pendingConfirmations Channel, B2-A04 Fuzzy Answer Match Crosses Distinct Terms, M2-3 Apply Orchestrator Notes, Submit Confirmation Watcher, createApplyService, createBrowserHost, playwright-core 1.65.0 Dependency (+3 more)

### Community 146 - "BUGS 5"
Cohesion: 0.18
Nodes (14): B4-02 Export chmods the user's chosen folder to 0700, B4-03 Export does not mark sensitive fields, B4-04 Rozgar browser keeps filled form values in plaintext session files, B4-A02 Docs say macOS 12, app needs macOS 13, B4-A05 README script table is incomplete, B4-B02 security:scan allowlist entries cover unlimited findings, B4-X01 Sensitive Profile values copied unencrypted into screening answers and export, Screening answers field-encrypted (migration 0008_m4_f3_answer_crypto) (+6 more)

### Community 147 - "Rate Limit"
Cohesion: 0.16
Nodes (8): abortReason(), createRateLimiter(), DEFAULT_BUCKET, RateLimiter, RateLimiterOptions, sleep(), onAbort(), TokenBucketConfig

### Community 148 - "NOTES Tailoring"
Cohesion: 0.20
Nodes (12): M1-4 LLM Gateway Notes, buildRedactionRules(profile), createLlmGateway, LlmError Codes, B2-G02 Number + Unit Must Match, M2-2 Tailoring Notes, CitedSentenceSchema, Content-Word Budget (prose-words.ts) (+4 more)

### Community 149 - "Store 3"
Cohesion: 0.20
Nodes (9): registerNoticeHandlers(), createNoticeStore(), MAX_NOTICES, NoticeKind, NoticeStoreDeps, PENDING_NOTICES_FILE, PendingFileSchema, writePendingNotices() (+1 more)

### Community 150 - "Usage Store"
Cohesion: 0.19
Nodes (10): llmUsage, LlmUsageRecord, createLlmUsageStore(), LlmUsageStore, LlmUsageStoreOptions, pad(), processLocalDay(), AiUsageRange (+2 more)

### Community 151 - "M2 5 Application Flow"
Cohesion: 0.17
Nodes (12): M2-0a Tracker carry-overs card, B1-RC01 cell type canonicalization, B1-RC02 range element budget, buildRedactionRules(profile), buildRequest(applicationId, task), M2-5 Application flow card, M2 exit end-to-end test, Main wiring in src/main/index.ts (+4 more)

### Community 152 - "M2 2 Tailoring"
Cohesion: 0.19
Nodes (9): M2-2 Tailoring card, ContentStore, Cover letter and screening answers, GroundingIssue, MockProvider, Tailoring (tailor task), prepare(jobId), Smoke checks README (+1 more)

### Community 153 - "BUGS 6"
Cohesion: 0.22
Nodes (11): B4-A04 checksums.mjs --verify throws on a directory entry, B4-B01 Renamed shipped binary loads e2e seams (isPackaged spoof), B4-B04 make-test-build release/ guard bypassed by case and symlinks, B4-B05 Wipe and signals leave retention timer and trailing sync armed, B4-B06 SIGTERM/SIGINT during a wipe exits half-way, B4-B07 Unneeded allow-unsigned-executable-memory entitlement, B4-B08 JS in app.asar.unpacked is not integrity-checked, npm run release:flow-test (test-only copy) (+3 more)

### Community 154 - "SECURITY 2"
Cohesion: 0.21
Nodes (10): Content pool, Ingestion (GitHub, portfolio, text file), Tailoring engine, Portfolio Fixture index.html, Portfolio Fixture robots.txt, Hostile Script-Laden Portfolio Fixture, SPA Shell Portfolio Fixture, Weather Case Study Portfolio Fixture (+2 more)

### Community 155 - "M4 Testerb Ispackaged Spoof.spec"
Cohesion: 0.18
Nodes (6): foreignSockets(), listAsar, processTree(), readAsarHeader, Run, start()

### Community 156 - "WORKFLOW"
Cohesion: 0.27
Nodes (12): M0 Foundation Task Card, Shared contracts (job, company, content, tailoring, llm, application, ipc), Agent workflow rules (WORKFLOW.md), Agent roles (builder, tester, fixer), Bug ledger format and severity guide, Security & Privacy Design (SECURITY.md), Security testing plan, Security test traceability (SECURITY-TESTS.md) (+4 more)

### Community 157 - "NOTES Wiring"
Cohesion: 0.20
Nodes (11): B2-02 Tracker Host to utilityProcess, B2-A03 Atomic Soft Cap Reservation (reserveFill), B2-B11 Unbounded Registry Growth, M2-1 Discovery Notes, createDiscoveryService, createScheduler, Seed Companies List, M2-5 Main-Process Wiring Notes (+3 more)

### Community 158 - "M2 1 Discovery"
Cohesion: 0.23
Nodes (12): M2-1 Discovery card, Company registry, companyNameKey, Review queue capped by dailySoftCap, dedupeJobs, Discovery run pipeline, fetchWithReport, Repositories (companies, jobs, discovery runs, validators, quota) (+4 more)

### Community 159 - "USER CHECKLIST"
Cohesion: 0.18
Nodes (11): Preview what is sent to the AI, Approve version N then Fill the application form, M3 User Checklist (own-data run-through), B4-05 No FileVault / BitLocker recommendation, B4-A03 Checksum step stops on harmless FAILED blockmap line, B4-X02 Docs: security:audit level and FileVault notice, shasum -a 256 -c --ignore-missing SHA256SUMS, FileVault recommendation notice (+3 more)

### Community 160 - "Package 4"
Cohesion: 0.17
Nodes (11): NO_GMAIL_SEND, eslint@10.14.0, @eslint/js@10.0.1, eslint-plugin-react-hooks@7.1.1, globals@17.14.0, typescript-eslint@8.72.2, eslint, @eslint/js (+3 more)

### Community 161 - "Xml Scan 2"
Cohesion: 0.27
Nodes (3): localName(), TagHandler, XmlRewriter

### Community 162 - "Ats Mock"
Cohesion: 0.33
Nodes (10): el(), init(), setupAshbySubmit(), setupCombobox(), close(), open(), show(), setupEnterManually() (+2 more)

### Community 163 - "E2e Net Guard.test"
Cohesion: 0.20
Nodes (9): RFC-6761, code(), e2e, PRELOAD, root, specs, src(), RFC-5737 (+1 more)

### Community 164 - "USER CHECKLIST 2"
Cohesion: 0.18
Nodes (10): Gmail gmail.compose scope (drafts only), Set up Rozgar first-run wizard, Tracker read-back within ~1 minute (30 s throttle), Tracker.xlsx, B4-A01 Approving an old draft does not protect its files from retention, 90-day artifact retention, B3-05/B3-06 secretsLastUsed and tracker lastSyncedAt, B3-09 open failed-ATS PDF for viewing (+2 more)

### Community 165 - "Security Scripts.test"
Cohesion: 0.20
Nodes (8): Advisory, AuditEntry, Finding, Lib, lib(), root, ScanEntry, script()

### Community 166 - "Cloud"
Cohesion: 0.24
Nodes (9): CloudCheckEnv, CloudProvider, cloudProviderOf(), eq(), fileProvider(), SEGMENT_RULES, NoticeServiceDeps, mac (+1 more)

### Community 167 - "Bugs Testera"
Cohesion: 0.22
Nodes (9): B0-02: Renderer can pass file paths for imports, B0-RA01: Prepared application cannot be re-opened, M0 Tester A Findings, B0-A02: No IPC channel to save edits before fill, B0-A03: No contracts for observability screens and AI preview, B0-A07: company->job cascade vs job->application restrict, B0-A09: Renderer chooses Tracker.xlsx folder, B0-A11: HttpClient exposes only bodies (+1 more)

### Community 168 - "Bugs Testera 2"
Cohesion: 0.22
Nodes (9): B1-RA01 Markdown line regexes O(n^2) on Unicode whitespace, M1 Tester A Findings, B1-A01 Portfolio SPA-shell regex quadratic, B1-A02 Text-file ATX heading regex O(n^2), B1-A05 Description-only supplementary items render empty, B1-A06 readTextFileCapped hangs on FIFO, M1-6 Ingestion Notes, createIngestService (+1 more)

### Community 169 - "NOTES Security Core"
Cohesion: 0.27
Nodes (9): B1-RC05 NODE_COMPILE_CACHE Honoured, M1-1 Security Core Notes, NODE_COMPILE_CACHE Residual Risk, Electron Fuses (after-pack.cjs), SQLCipher Encrypted DB, FORBIDDEN_PACKAGED_ENV, Hardened Runtime Ad-hoc Signature, Packaged Launch Switch Allowlist (+1 more)

### Community 170 - "M2 3 Apply"
Cohesion: 0.22
Nodes (8): M2-3 Apply orchestrator card, applications.fill handler, Browser host (playwright-core, system Chrome/Edge, dedicated profile), Prepare-only for Workday/LinkedIn/Indeed, Selector-health check, createDraft, Application service, markApplied

### Community 171 - "Questions README"
Cohesion: 0.29
Nodes (10): Ashby non-user GraphQL question source, B3-07 Profile answers not mapped to form options, B3-B01 Invisible characters bypass sensitive-question classification, M3-0a Questions + Tailoring Card, questionsFor(job), Screening question capture (B2-11), Screening-Question Fixtures README, Ashby Wealthsimple fixture (+2 more)

### Community 172 - "Ui README"
Cohesion: 0.24
Nodes (7): B3-A12 Unsaved edits lost on window close / skip, Repository layout (src/main, preload, renderer, shared/contracts, build, scripts, tests), Renderer UI Kit README, descriptionParagraphs (untrusted HTML to text), Typed IPC client (call / useIpc / useAction), Renderer route table (ROUTES / RouteParamMap), useNavigationGuard

### Community 173 - "Traceability.test"
Cohesion: 0.22
Nodes (5): root, security, srcText(), trace, walk()

### Community 174 - "M4 Exit Browser Profile.spec"
Cohesion: 0.22
Nodes (3): appRoot, leaks(), walk()

### Community 175 - "NOTES Browser"
Cohesion: 0.22
Nodes (9): Chrome component updater (kept on), Rozgar browser background requests (gstatic investigation), Offline Chrome net-log measurement method, clients1.google.com RLZ promotion ping, ROZGAR_BROWSER_BACKGROUND_HOSTS documented list, SafeBrowsingHashPrefixRealTimeLookups (disabled), Start-up watchdog (startup-watchdog.cjs), e2e net-guard enforcement test (UNGUARDED_LAUNCHERS) (+1 more)

### Community 176 - "App Notices Service"
Cohesion: 0.28
Nodes (6): createNoticeService(), defaultCloudEnv(), defaultStat(), FileStat, gmailNotRevokedNotice(), NOTICE_MESSAGES

### Community 177 - "Gmail Service 2"
Cohesion: 0.22
Nodes (3): DraftInput, GmailService, GmailStatus

### Community 178 - "Main Items.test"
Cohesion: 0.25
Nodes (4): OLLAMA_STATUS_TIMEOUT_MS, browserCandidates(), findInstalledBrowser(), NO_ENGINE_MESSAGE

### Community 179 - "Http"
Cohesion: 0.33
Nodes (9): build(), checkUrl(), request(), resolve(), encodePayload(), prepareHeaders(), createLoopbackHttpClient(), checkUrl() (+1 more)

### Community 180 - "Model Index"
Cohesion: 0.25
Nodes (7): AnswersModel, PREVIEW_TASKS, ReviewModel, ExplainedIssue, LetterModel, ResumeDiff, SkillsDiff

### Community 181 - "Tsconfig.node"
Cohesion: 0.22
Nodes (8): compilerOptions, composite, lib, tsBuildInfoFile, types, extends, include, ./tsconfig.base.json

### Community 182 - "REPORT"
Cohesion: 0.29
Nodes (6): B3-B02 saveDraft races a running fill, M3 Milestone Report, M3 contracts and migrations 0005-0007, M3 Loop State, m3-work internal branch, M3 pre-approved contract changes

### Community 183 - "REPORT 2"
Cohesion: 0.25
Nodes (7): B4-X03 No-e2e-bundle guard runs only in dist-mac.mjs, npm run dist:mac (.dmg + SHA256SUMS), npm run release:install-test, B1-03 exclude @napi-rs/canvas from package, B2-09 graceful SIGTERM/SIGINT shutdown with hard-exit timer, M4-2 Packaging card (.dmg, ad-hoc signing, checksums, install test), Gatekeeper right-click -> Open first launch

### Community 184 - "Package 5"
Cohesion: 0.25
Nodes (8): dependencies, better-sqlite3-multiple-ciphers@13.0.3, drizzle-orm@0.45.4, pdfjs-dist@6.4.299, playwright-core@1.65.0, zod@4.6.7, better-sqlite3-multiple-ciphers, pdfjs-dist

### Community 185 - "Package 6"
Cohesion: 0.29
Nodes (7): @doyensec/electronegativity, dependencies, @doyensec/electronegativity@1.10.3, description, license, name, private

### Community 190 - "STATE"
Cohesion: 0.50
Nodes (4): Shared rozgar Safe Storage keychain item collisions, M4 state log, m4-work milestone branch, rozgar Safe Storage keychain item

## Ambiguous Edges - Review These
- `B2-B07 Disconnect Forgets Unrevoked Token` → `SQLCipher Encrypted DB`  [AMBIGUOUS]
  docs/loop/M2/bugs-testerB.md · relation: conceptually_related_to

## Knowledge Gaps
- **97 isolated node(s):** `RFC-2045`, `RFC-2047`, `RFC-5322`, `RFC-7636`, `RFC-6749` (+92 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 2441 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **20 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `vitest` connect `Discovery Integration Tests` to `Main Startup & Data Export`, `HTTP Client & Transport`, `Grounding & Rewrite Checks`, `Re-auth Gate & IPC Wiring`, `Tailoring Test Suites`, `Wipe, Bootstrap & Logging`, `PII Detection & Redaction`, `Tailoring Service & Letter`, `LLM Gateway & Providers`, `DB Client & Field Crypto`, `Content & Wipe E2E`, `M3 Security Retests`, `Static Security Checks & CI`, `Discovery Scheduler & Setup Gate`, `Apply Service & Adapters`, `Draft Prose Checks`, `Company Registry`, `Fake Anthropic & LLM Security`, `Settings Model & Panels`, `Location & Dedupe`, `Review Queue Screen`, `Form Field Matcher & Fill`, `LaTeX Compiler`, `Release Scripts & Checksums`, `Posting Normalization & HTML`, `Secrets Store & Last Used`, `First-Run Onboarding`, `Excel Worker Host`, `No-Submit DOM Guard`, `Renderer Test Helpers`, `DB Schema & Migrations`, `Tracker Hardening Tests`, `Tracker Service`, `Ingest Hostile Input Tests`, `Content Contracts & Grounding Exit`, `IPC Router`, `Number Grounding`, `GitHub Import & Ollama`, `Tracker Test Helpers`, `Screening Question Capture`, `Packaged Release Tests`, `ATS Checker`, `Job Bank & Board Slugs`, `IPC Contracts`, `Discovery Service`, `Robots.txt & Parsers`, `Rozgar Browser & Cleanup`, `Resume Renderer & Escaping`, `Artifact Retention`, `PDF Host & Text`, `Source Test Helpers`, `Text File Import & Merge`, `Answers`, `Contracts M0 Round2 Fixes.test`, `Sync Service`, `Perf`, `Security`, `Text`, `Classify`, `Retestc.test`, `Template`, `Approval`, `M4 Testerb.test`, `Fake Google`, `Repack Differential.test`, `Answers 2`, `Letter`, `Readiness Index`, `Markdown`, `Mime`, `Resume Diff`, `Package`, `Store 2`, `Package 2`, `External Links`, `Rate Limit`, `E2e Net Guard.test`, `Security Scripts.test`, `Cloud`, `Traceability.test`, `Main Items.test`, `Applications.test`?**
  _High betweenness centrality (0.156) - this node is a cross-community bridge._
- **What connects `RFC-2045`, `RFC-2047`, `RFC-5322` to the rest of the system?**
  _97 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Main Startup & Data Export` be split into smaller, more focused modules?**
  _Cohesion score 0.02372384379581501 - nodes in this community are weakly interconnected._
- **Why does `M0 Foundation Task Card` connect `WORKFLOW` to `Main Startup & Data Export`, `Re-auth Gate & IPC Wiring`, `Bugs Testerb`, `Ipc Channels`, `M2 2 Tailoring`, `SYSTEM DESIGN 2`?**
  _High betweenness centrality (0.058) - this node is a cross-community bridge._
- **Should `HTTP Client & Transport` be split into smaller, more focused modules?**
  _Cohesion score 0.04096669613910993 - nodes in this community are weakly interconnected._
- **Why does `First run guide (FIRST-RUN.md)` connect `SYSTEM DESIGN 2` to `SYSTEM DESIGN`, `REPORT`, `SECURITY`, `BUGS`, `WORKFLOW`?**
  _High betweenness centrality (0.023) - this node is a cross-community bridge._

### Low-confidence Hints
_AMBIGUOUS edges — the extractor was unsure. Verify before acting on these._

- **What is the exact relationship between `B2-B07 Disconnect Forgets Unrevoked Token` and `SQLCipher Encrypted DB`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._