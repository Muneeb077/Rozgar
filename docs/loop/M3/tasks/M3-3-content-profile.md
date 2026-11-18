# M3-3 — Content pool, import, profile (builder card)

**Spec:** SYSTEM_DESIGN §5.1 (content, ingest, profile); `NOTES-*` for content/ingest (M1) and profile (M2). Reuse M3-1's `ui/`.

## Deliverables
1. **Content screen** (`screens/content/`): master resume import (`content.importTex`, native dialog in main) with import warnings; structured pool browser (summary, jobs, projects, education, skills) with source badges (resume / GitHub / portfolio / text file), lock/unlock, edit, add, remove (`content.*`); supplementary imports (`ingest.github(user)`, `ingest.portfolio(url)`, `ingest.textFile()`) with preview of what was found and merge results; untrusted-source badge on ingested items.
2. **Profile screen** (`screens/profile/`): identity/contact, links, location, work authorization, salary expectation, relocation (`willing`, `locations`), EEO/self-ID (default "prefer not to say"), saved screening answers (add/edit/remove), **`letterMotivation`** editor (≤ 1500 chars, with guidance: "used verbatim in cover letters; never sent to the AI"). Sensitive fields marked as encrypted and never sent to the AI.
3. Validation messages mirror the zod contracts; unsaved-changes guard on navigation.

## Acceptance
- e2e: import fixture `.tex` → pool shows entries → edit a bullet → lock it → GitHub import (local fake) merges without overwriting locked items → profile saved and re-read.
- Renderer tests for forms; keyboard + labels.

**Files owned:** `src/renderer/src/screens/{content,profile}/**`, tests, `tests/e2e/m3-3-*.spec.ts`.
