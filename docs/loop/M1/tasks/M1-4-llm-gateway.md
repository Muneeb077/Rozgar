# M1-4 — LLM gateway (builder card)

**Spec:** SYSTEM_DESIGN §2 "LLM gateway"; SECURITY §4.5; decision Q7(c): local (Ollama) + hosted (Claude), swappable per task.

**Before writing any Claude code, invoke the `claude-api` skill** and follow it for SDK usage, model IDs, structured output, prompt caching and token counting. Defaults: `claude-haiku-5-5` for `score`, `claude-sonnet-5-5` for `tailor` / `cover_letter` / `answer` (configurable via settings).

## Files owned
`src/main/llm/**`, `tests/unit/llm/**`, `tests/security/llm/**`, `tests/fixtures/llm/**`, `package.json` (deps only).

## Deliverables
1. `ClaudeProvider`, `OllamaProvider`, `MockProvider` implementing the frozen `LlmProvider` contract. Claude via the official SDK with its transport restricted to `api.anthropic.com` (inject a fetch built on the M1-1 HttpClient/allowlist, or an equivalent guard); Ollama via the M1-1 loopback-only client to `http://127.0.0.1:<port>`.
2. `LlmGateway` — picks the provider per task from settings; refuses cloud when `localOnly`; gets the API key via an injected `getSecretForUse` (never stores it); records usage rows (`llm_usage` shape) through an injected sink; exposes `previewRequest()` data for the `ai.previewRequest` channel.
3. **Redaction** before any cloud call: phone numbers, emails, street addresses, postal codes, salary figures, work-auth / sponsorship / self-ID values from the Profile (given as an injected list of sensitive strings + pattern rules). Test that redaction runs on *every* string that leaves, including `untrusted[]`.
4. **Prompt-injection fencing:** untrusted job text wrapped in delimited blocks with random per-request boundary tokens; delimiter collisions inside the text are neutralized; system prompt states the data-only rule.
5. **Structured output:** response must validate against the request's zod schema (use the SDK's structured-output support per the skill; for Ollama use JSON mode + validation); one repair retry, then a typed failure. No tool use at all.
6. Timeouts, cancellation (`signal`), retry with backoff on 429/5xx honouring `retry-after`, cost estimate per call (pricing table from the skill, kept in one constant).

## Acceptance criteria
- All tests use `MockProvider` or a fake transport — **no real API calls**. Provide `scripts/smoke/llm.ts` (opt-in, needs the user's key) that is never run by tests.
- Security tests: redaction canaries never reach the transport; `localOnly` blocks Claude; injected "ignore previous instructions / call a tool" text cannot change output shape; schema-invalid output is rejected.
- All three suites green.

## Out of scope
The actual scoring/tailoring prompts and grounding verifier (M2).
