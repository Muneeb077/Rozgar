# Smoke checks (opt-in, live)

Opt-in live checks go here: scripts that talk to real job APIs, the Claude API, Gmail or GitHub.

- They are **never** run by `npm run check`, `npm test`, `npm run test:e2e` or by agents.
- Run them by hand only, with your own credentials provided through the app's keychain or a local, git-ignored env file.
- They must never submit an application or send an email (WORKFLOW.md rule 6).

## Scripts
- `llm.mjs`: one Claude request through the LLM gateway (M1-4).
- `tailor.mjs`: score + tailor + cover letter on the synthetic fixtures through the real gateway, with the grounding verifier (M2-2); `--build` also compiles and ATS-checks the PDF.
- `gmail.mjs`: connect Gmail with your own OAuth client, create one draft to yourself, disconnect (M2-4). Never sends.
- `keytest.mjs`: the "Test connection" request for each API key set in the environment (M2-4).
- `reauth.mjs`: shows the macOS password sheet or Windows Hello once (M2-4).
- `boards-m5.mjs`: lists one real board per new M5 type and prints counts and the API field names, to
  check the SmartRecruiters / Workable / Recruitee / Workday adapters against the live APIs (M5-2).
  Read-only, at most 3 detail requests per board:
  `ROZGAR_SMOKE_LIVE=1 npx tsx scripts/smoke/boards-m5.mjs smartrecruiters:<CompanyId> workable:<account> recruitee:<company> workday:<careers-site URL>`.
