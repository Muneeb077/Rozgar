# M1-6 — Ingestion (builder card)

**Spec:** SYSTEM_DESIGN §2 "Ingestion", "Content pool"; Q16: resume is the primary source, GitHub (public repos), portfolio URL and a text file are supplementary.

## Files owned
`src/main/ingest/**`, `tests/unit/ingest/**`, `tests/fixtures/ingest/**`, `package.json` (deps only).

## Deliverables
All ingestors produce **supplementary** contract `ContentItem`s with the right `source` (`github` / `portfolio` / `textfile`), never overwrite user-locked or tex-sourced items, and return a typed import report (added / updated / skipped / warnings).
1. **GitHub** — via the M1-1 `HttpClient` to `api.github.com`: public repos of a user (skip forks and archived by default), per repo: name, description, topics, primary languages (bytes → %), stars, last push, README (base64 → markdown → plain text, size-capped). Optional fine-grained token passed in by the caller. Handle rate-limit headers (`x-ratelimit-*`) and pagination.
2. **Portfolio** — fetch the user's portfolio URL (host added to the allowlist by the caller), same-origin pages only, max N pages / bytes, HTML → text with scripts/styles removed, extract project-like sections (headings + paragraphs + links). Respect `robots.txt` disallow. Note: `muneeb077.github.io/my-portfolio` may be a JS-rendered SPA — detect "no meaningful text" and return a clear warning rather than garbage.
3. **Text file** — plain `.txt`/`.md` given as **content** (the main process reads the file chosen in a native dialog; your function takes the string), size cap, encoding detection (UTF-8/UTF-16 BOM), split into items by headings / bullet lists.
4. Dedupe against existing items (normalized text similarity) so re-imports update instead of duplicating.
5. All untrusted text (READMEs, pages, files) treated as data: stripped of control chars, length-capped; never interpreted.

## Acceptance criteria
- Tests with a fake `HttpClient` and recorded fixtures (you may record from the **public** GitHub API for a public test account once; trim; no tokens). Include hostile fixtures: huge README, binary README, script-laden HTML, redirect to another host, SPA shell page.
- Re-import idempotency test.
- All three suites green.
