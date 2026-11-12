# M1-3 resume pipeline — notes for M2 (from builder report)
- `createResumeService().build(template, pool, selection)` → `{ ok, tex, pdf, report, warnings }`; use the PDF only if `ok && report.passed`. `ResumeSelection = Pick<TailoredResume, 'sections'|'skills'>`.
- Section order = `selection.sections`; empty sections omitted with heading; unknown ids skipped with warning (never throws); contact always from pool.
- Bullets render from `bullet.text`; `sourceItemId` must exist. Awards: section `award`, ids `<edu>.a<n>`.
- Skills must match `poolSkills(pool)` exactly (case-sensitive); unknown skills dropped with warning.
- Only inline markup: `**bold**`; everything else escaped. `_ ^ ~` rendered as typewriter ASCII so ATS extraction is correct.
- Item ids: `exp-<org-slug>-<year>`, `.b<n>` bullets, `contact.email`, `skills-frontend`; source refs `master.tex:<line>`.
- ATS checks: single_page, text_extractable, no_images, contact_line, headings_in_order, no_icon_glyphs, no_split_words, skills_verbatim, reading_order (+ pdf_readable on failure). Expectations from `render().expectations`.
- Templates stored via `ResumeTemplateSchema`; slot markers `\u0001name\u0002` are unforgeable.
- User's real resume (local check, nothing committed): 0 warnings, round-trip compiles, 9/9 ATS checks pass.
