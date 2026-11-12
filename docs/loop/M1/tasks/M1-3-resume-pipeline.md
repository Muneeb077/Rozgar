# M1-3 — Resume pipeline (builder card)

**Spec:** SYSTEM_DESIGN §2 "Content pool", "LaTeX renderer + compiler", "ATS checker"; SECURITY §4.8; decision Q22(b): content is converted once to structured data and rendered into the user's fixed LaTeX layout.

## Goal
`.tex` → structured content items → (given a selection/ordering) → rendered `.tex` → sandboxed compile → PDF → ATS check. No AI here (tailoring is M2).

## Files owned
`src/main/resume/**`, `tests/unit/resume/**`, `tests/security/resume/**`, `tests/fixtures/resume/**`, `package.json` (deps only).

## Inputs
The user's master resume: `~/Desktop/Muneebs Resume.tex` (single-column; sections EDUCATION, WORK EXPERIENCE, PROJECTS, SKILLS; contact line on one row with `\href` links; uses `tabularx`, `enumitem`, `titlesec`, `hyphenat`). **Do not copy the real file into fixtures** — build a structurally identical fixture with fake name/contact/employer data. You may read the real file locally to validate the importer, but its content must not be committed.

## Deliverables
1. **Importer** `importTex(source: string): ContentItem[] + Template` — parses this layout family into contract `ContentItem`s (contact, education, experience → bullets, projects → bullets, skills groups, awards) with `source: { kind: 'tex', ref }` and stable ids; extracts the preamble + section skeleton into a **template** with named slots. Unknown constructs → a clear import warning, never silent data loss.
2. **Renderer** `render(template, selection) → string` — fills slots from content items; **every** value goes through a LaTeX escaper (`\ { } $ & # ^ _ ~ %` and control chars); raw LaTeX from content is impossible. Preserves the user's bold-keyword style via a safe markup (e.g. `**C++**` → `\textbf{C++}`).
3. **Compiler** — runs `pdflatex` if available, else bundled/installed Tectonic (detect; don't bundle in M1): child process, `-no-shell-escape` / `-interaction=nonstopmode`, env `openin_any=p`, `openout_any=p`, private temp dir, 30 s timeout, output size cap, cleanup. Clear error object on failure (log excerpt, no full paths of user dirs).
4. **ATS checker** → contract `AtsReport`: extract text with pdf.js (`pdfjs-dist`) and check: 1 page; contact line parses (email, phone, city); expected headings in order; no private-use/icon glyphs; no hyphen-split words at line ends; every selected skill appears verbatim; no text in images; reading order sane.
5. **Round-trip test:** fixture `.tex` → import → render (all items, original order) → compile → ATS report passes.

## Acceptance criteria
- Escaper tests with hostile strings (`\write18{...}`, `\input{/etc/passwd}`, `\immediate`, `%`, unbalanced braces, `\catcode`, `^^5c`) — compiled output never executes or reads files (test with a canary file).
- Importer tests on the fixture + edge cases (missing sections, extra sections, multiline items).
- ATS checker detects each failure class from purpose-built bad fixtures (icons, two pages, split keyword, missing email).
- Compile tests skip gracefully (marked) if no TeX engine is installed; on this Mac `pdflatex` exists, so they must run.
- All three suites green.
