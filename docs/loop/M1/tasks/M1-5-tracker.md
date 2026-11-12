# M1-5 — Tracker (builder card)

**Spec:** SYSTEM_DESIGN §2 "Tracker sync", §3.4; SECURITY §4.3; requirement R5.

## Files owned
`src/main/tracker/**`, `tests/unit/tracker/**`, `tests/fixtures/tracker/**`, `package.json` (deps only).

## Deliverables
1. `TrackerService` using **ExcelJS** on `Tracker.xlsx` in a folder passed in (the folder comes from settings, chosen via native dialog — never from the renderer):
   - Creates the workbook if missing: columns **Date, Company, Position, Job Link, Job Description, Status, Rozgar ID**; header styling, frozen header row, sensible widths, wrapped description.
   - Status column has a **data-validation dropdown** with `TRACKER_STATUSES` from the contracts.
   - `appendApplied(row)` sets Status = `Applied`; idempotent by Rozgar ID (no duplicate rows).
   - `readStatuses()` → map Rozgar ID → status; ignores unknown rows/values (reports them), tolerates user-added columns, reordered columns, blank rows, and rows the user typed by hand.
2. **Only allowed columns are ever written** (SECURITY §4.3) — enforce with a whitelist and a test using canary PII in the input object.
3. Robustness: file locked/open in Excel (retry, then a typed "busy" result), corrupt file (back up as `Tracker.backup-<date>.xlsx`, never overwrite silently), `.numbers` next to it (typed `numbers_detected` result so the UI can explain Export → Excel), atomic write (temp file + rename), job descriptions longer than Excel's 32,767-char cell limit truncated with a marker, formula-injection defence (cells starting with `= + - @` are prefixed with `'`).
4. `getTrackerStatus()` for the UI: path, row count, last sync, warnings.

## Acceptance criteria
- Round-trip tests: write → read back; user edits status in a copy (simulate with ExcelJS) → `readStatuses` sees it.
- Data-validation dropdown present (inspect workbook XML in a test).
- Formula-injection, PII-canary, long-description, locked-file, corrupt-file, `.numbers` tests.
- All three suites green.
