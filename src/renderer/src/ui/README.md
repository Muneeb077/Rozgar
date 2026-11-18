# Renderer UI kit (`src/renderer/src/ui/`)

Owned by M3-1. Later cards (M3-2 … M3-5) **reuse** it; they do not fork it. Need a new component or
token? Add it here in a small, separate commit and mention it in your report.

Import everything from the barrel: `import { Button, call, useIpc, Screen } from '../../ui';`

## Rules (SECURITY §4.4, M3 README)
- Talk to main only through `call(...)` / `bridge()` (wraps `window.rozgar`). No new channels.
- Import **types only** from `shared/contracts/*` (`import type …`). Value imports from `ipc.ts`,
  `job.ts`, … would bundle zod, whose JIT trips the strict CSP. `ipc-channels.ts` is the one
  dependency-free module you may import values from. Enum labels and option lists live in
  `labels.ts` as `Record<Enum, string>` so a new contract value fails the typecheck until labelled.
- Untrusted text (job descriptions, company names, answers) renders as React text only; HTML is
  reduced to paragraphs by `descriptionParagraphs()` (inert `DOMParser`, text only). Never
  `dangerouslySetInnerHTML` (lint error).
- No inline `<script>`, no remote fonts/styles/images, no `style="…"` strings (React `style={{}}`
  objects are fine: they go through CSSOM). External links: `openExternal(url)` (→ `app.openExternal`).
- Secrets are write-only: show "configured", never a value.

## IPC client (`ipc.ts`)
| API | Use |
|---|---|
| `call('ns.method', input?)` | Typed promise for one channel (input/output types come from the contract). |
| `useIpc(() => call(...), deps, { pollMs?, enabled? })` | Load on mount / when `deps` (JSON-serialisable) change. Returns `{ status: 'loading' \| 'ready' \| 'error', data, error, refreshing, reload, setData }`. Only the latest request wins. `pollMs` may be a function of the current data (fast while a run is going). |
| `useAction(fn, { onError? })` | User-triggered call: `{ run(...args), pending, error, reset }`. `run` never throws; it resolves to `undefined` on failure and calls `onError(UiError)`. |
| `toUiError(err)` → `UiError` | `code` (IPC code, `UNAVAILABLE`, `UNKNOWN`), user-facing `message` (main's own text for `FAILED`, a fixed friendly text otherwise), `issues` (field errors for `INVALID_INPUT`), `retryable`. |
| `useLatest(value)` | Ref that effects/handlers read (React 19 lint forbids writing refs in render). |

Typical screen:
```tsx
const toast = useToast();
const app = useIpc(() => call('applications.get', { applicationId }), [applicationId]);
const save = useAction((edits: ApplicationDraftEdits) => call('applications.saveDraft', { applicationId, edits }), {
  onError: (e) => toast({ tone: 'error', message: e.message }),
});
if (app.status === 'loading') return <Spinner label="Loading application" />;
if (app.status === 'error') return <ErrorState error={app.error!} onRetry={app.reload} />;
```

## Routing (`router.tsx` + `../routes.tsx`)
The renderer never changes its URL; a location is `{ id, params }`.
- **Register a screen:** create `screens/<name>/`, add `<name>: Params | undefined` to
  `RouteParamMap` in `src/renderer/src/routes.tsx`, and one entry to `ROUTES`
  (`{ id, title, nav?: { label, order, icon }, render: (params) => <YourScreen {...params} /> }`).
  Only entries with `nav` appear in the sidebar (sorted by `order`; Ctrl/⌘+1…5 follow that order).
  The typecheck fails until every id has an entry.
- `useRouter()` → `{ location, navigate(to, { replace? }), back(), canGoBack }`.
  `navigate({ id: 'application', params: { jobId } })`.
- `useNavigationGuard(dirty, message?)`: while `dirty`, navigating asks "Leave without saving?".
- Wrap each screen in `<Screen title description actions before testId layout>`: it renders the
  `h2#screen-title` and moves focus there after every navigation.

Current table: `review` (nav 10), `applications` (20), `content` (30), `profile` (40),
`settings` (50) — the last three are placeholders for M3-3/M3-4 — and `application`
(`{ jobId?, applicationId? }`, no nav; `screens/application/` belongs to M3-2, which replaces the
placeholder and keeps the export `ApplicationScreen`). Onboarding (M3-5) adds its own id.

## Components
| Component | Notes |
|---|---|
| `Button` | `variant` primary / secondary / ghost / danger, `size` sm / md, `icon`, `busy` (spinner + `aria-busy`, disabled). Defaults to `type="button"`. |
| `Field`, `TextInput`, `TextArea`, `Select`, `Checkbox` | Always labelled (`hideLabel` keeps it for screen readers). `hint` and `error` are wired with `aria-describedby` / `aria-invalid`. `Field` is a render prop for any control. Map `UiError.issues` to `error`. |
| `Badge`, `StatusBadge`, `Chip` | Tones `info progress waiting good teal neutral danger`; every badge has an icon and words (never colour alone). `Chip kind="matched" \| "missing"`. |
| `Card` | Panel with optional title/actions (`section` + heading). |
| `Table` | Dense, `caption` required. With `onSelect`: roving focus, ↑/↓/Home/End select rows, selected row has a left rule. |
| `Dialog`, `ConfirmDialog` | Native `<dialog>` + `showModal()` (focus trap, Esc). Focus returns to the opener. |
| `ToastProvider`, `useToast()` | `toast('Saved')`, `toast({ tone: 'error', message })` (errors stay until dismissed; announced assertively). |
| `EmptyState`, `ErrorState`, `Spinner` | Empty = what to do next; `ErrorState` shows `UiError` + issues + "Try again". |
| `Tabs` | WAI-ARIA tabs, arrow keys. |
| `ScoreMeter` | 0–100 as a ten-tick ruler + number + band word (`role="meter"`). |
| `Facts` | Label/value `dl` grid. |
| `NoticeBar` | In the shell; `app.notices()` / `app.dismissNotice()`; Gmail notice links to `GOOGLE_THIRD_PARTY_ACCESS_URL`. |
| `Icon` | Inline SVG set (`name`); decorative (`aria-hidden`). |

Helpers: `descriptionParagraphs`, `formatDate`, `formatDateTime`, `relativeTime`, `plural`,
`useDebouncedValue`, `openExternal`, label records (`STATUS_LABELS`, `CHANNEL_LABELS`, …, `keysOf`).

## Look ("lake ink")
Cool mist paper (`--bg`), white panels, deep indigo ink (`--accent`) for actions and the current
place; titles in the system serif (`--font-title`: Iowan / Palatino / Georgia), everything else in
the system sans at a dense 14 px. Status hues are quiet and always paired with an icon and a word.
Tokens are in `tokens.css` (light, dark via `prefers-color-scheme`, `data-theme` override on
`<html>`); component CSS in `components.css`; screen CSS next to the screens (`screens/*.css`).
Use the tokens (`var(--s-3)`, `var(--ink-2)`, `var(--r-panel)`…), not raw colours.
Layout must work at 1024×700 and up, keyboard-only, in light and dark.
