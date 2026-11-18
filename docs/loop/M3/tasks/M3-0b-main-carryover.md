# M3-0b — Main-side carry-overs + approval gate (builder card)

**Spec:** SYSTEM_DESIGN §3.2–3.4, §5.1; SECURITY; M2 `REPORT.md` open items.

## Deliverables
1. **Approval gate (grounding backstop).** New channel `applications.approve({ applicationId, revision })`; `Application.approvedRevision`. Any `saveDraft` edit or re-prepare creates a new revision and clears approval. `applications.fill` (all channels incl. Gmail draft) is refused with a clear message unless `approvedRevision === currentRevision`. Prepare-only (open link) does not need approval. Migration `0005_m3_0b_approval`.
2. **Cover-letter PDF.** Render the assembled letter through a small fixed LaTeX letter template (same escaping and sandboxed compile as the resume; same contact header as the master resume), ATS-text-check it, store artifact `cover_letter_pdf`; the apply service already uploads it when present; Gmail draft attaches the resume PDF and puts the letter in the body (unchanged).
3. **B2-04 closed postings:** `JobReviewState` gains `closed`; discovery marks postings closed when their board no longer lists them for 2 consecutive successful runs; closed jobs leave the review queue; an open application on a closed job shows a warning (don't block).
4. **App notices (B2-12 and friends):** `app.notices()` / `app.dismissNotice()`; persist notices in the DB (or a small JSON in userData if the DB is gone, e.g. after wipe → `gmail_not_revoked` notice shown on next start with a link to Google's third-party access page via `app.openExternal`). Also emit notices for tracker re-saved as `.numbers` and tracker folder inside a cloud-synced folder (SECURITY §4: iCloud Drive / OneDrive / Dropbox / Google Drive paths).
5. **`data.export`** (contract exists, unimplemented): native save dialog in main; writes a zip/JSON of content pool, profile (decrypted for the user), applications, settings (no secrets, no tokens), tracker copy; never includes keys.
6. **B1-02 pdf.js worker** for the ATS check (no main-thread parsing of large PDFs), verified in the packaged app.

## Acceptance
- Fill/draft refused without approval and after any edit; approved current revision fills (integration + e2e through IPC).
- Cover-letter PDF passes the ATS check and is uploaded on the mock Greenhouse form; never attached when absent.
- Closed-posting, notices, export: integration tests; export contains no secret/token strings (scan the output).

**Files owned:** `src/main/applications/**` (except the `questionsFor` call site owned by M3-0a), `src/main/resume/**` (letter template + pdf.js worker), `src/main/discovery/**` (closed marking), `src/main/db/**` (migration, export), `src/main/app-notices/**` (new), `src/shared/contracts/` (pre-approved items only), the matching wiring blocks of `src/main/index.ts`, tests.
