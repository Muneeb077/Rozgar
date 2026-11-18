# M3-0a — Screening questions capture + tailoring carry-overs (builder card)

**Spec:** SYSTEM_DESIGN §3.2; M2 `REPORT.md` open items; `NOTES-tailoring.md` (Round 4–6).

## Deliverables
1. **Capture screening questions before prepare (B2-11).** Today `prepare` gets `questions: []`.
   - Greenhouse: board API job endpoint with `questions=true`; Ashby: posting API application form fields; Lever: no public API → parse the public apply page HTML (fetched through the hardened `HttpClient`, exact hosts `jobs.lever.co`) for question labels/kinds/options. Record fixtures from public postings (trimmed, no personal data).
   - Normalise to `{ label, kind: 'text'|'textarea'|'select'|'multiselect'|'boolean'|'file'|'number', required, options? }`; drop standard identity fields (name, email, phone, resume, cover letter, links) that the filler already handles.
   - Wire into `applications.prepare` via `questionsFor(job)` so answers are drafted (Profile/saved answers first; AI only for allow-listed open-ended, cited).
   - Fallback: if capture fails or the host is unsupported, prepare proceeds with `[]` and the review screen shows "questions will be matched at fill time".
2. **Tailoring carry-overs:** B2-H01 (neighbourhood / financial situation / body type → Profile/manual), B2-H02 (people-count sub-classes: team-size nouns vs users/customers vs analysts/staff — "12 analysts" must not ground "12 engineers"), B2-H03 (add neutral words like "using", "login" to the generic list, with the excluded-category test still green), B2-14 (title cleaner: keep the part before ` - `, `,`, `(`, `|` when the full title fails the strict framing format; the cleaned value must itself pass).
3. Convert the 3 `it.fails` in `tests/security/m2-prehandoff/prehandoff.test.ts` to passing tests.

## Acceptance
- Fixture Greenhouse/Ashby/Lever postings yield the expected question lists; prepare stores them and drafts answers; sensitive ones never reach the AI (assert on MockProvider calls).
- B2-H01–H03, B2-14 regression tests; false-rejection ≤ 10 %; letter fixtures keep all legitimate sentences.

**Files owned:** `src/main/tailoring/**`, `src/main/sources/**` (question fetchers only), `src/main/applications/service.ts` (the `questionsFor` call site only), `src/shared/contracts/` (the pre-approved `questions` field only), `tests/fixtures/questions/**`, tests.
