# M3-1 — UI foundation, review queue, applications list (builder card)

**Spec:** SYSTEM_DESIGN §2, §3.1, §5.1; SECURITY (renderer rules). Load the `frontend-design` skill before designing.

## Deliverables
1. **Foundation** in `src/renderer/src/`:
   - Typed IPC client over `window.rozgar` (`ui/ipc.ts`): one hook pattern for calls (loading / error / retry), error mapping from `IpcHandlerError` codes to friendly messages, no `any`.
   - Small design system in `ui/` (tokens for colour/spacing/type, light + dark via `prefers-color-scheme`, Button, Field, Select, Checkbox, Badge, Card, Table, Dialog, Toast, EmptyState, Spinner, Tabs). Local fonts only (system font stack), CSP-safe.
   - Shell + route table (`App.tsx`): Review · Applications · Content · Profile · Settings, keyboard-navigable, focus management on route change, a global notice bar fed by `app.notices()` (M3-0b) with dismiss.
2. **Review queue screen:** `jobs.list` with filters (role family, level, city/province, remote-Canada, source, score), sort by score/date, job detail panel (description rendered as sanitised text, never HTML), score + matched/missing skills, French/closed flags, actions: Prepare (→ M3-2 screen), Skip, Open posting (`app.openExternal`). Discovery controls: Run now, live status, last runs (`discovery.*`).
3. **Applications list:** `applications.list` grouped by status (prepared / filled / applied / interview / rejected …), tracker-synced statuses shown, the **"Did you submit?"** prompt from `applications.pendingConfirmations` (Yes → `markApplied`, No → `dismissConfirmation`), link to open each application in the review screen.
4. Renderer unit tests (Vitest + Testing Library in jsdom; add `@testing-library/react` + `jsdom` as pinned dev deps, justified) and e2e specs for these screens through the real app with fixture data.

## Acceptance
- Keyboard-only walkthrough of all three screens; axe-style checks for labels/roles (add a pinned dev dep only if needed, justify).
- e2e: discovery (fixtures) → queue shows jobs → skip removes one → "Did you submit?" flow marks Applied.
- No CSP violations in the console during e2e (assert).

**Files owned:** `src/renderer/src/**` (shell, `ui/`, `screens/review/`, `screens/applications/`), `src/renderer/index.html` (no CSP loosening), renderer tests, `tests/e2e/m3-1-*.spec.ts`, `package.json` (dev deps above).
