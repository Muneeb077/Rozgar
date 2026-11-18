# M3-4 — Settings, keys & connections, AI usage, data (builder card)

**Spec:** SYSTEM_DESIGN §5.1 (settings, secrets, gmail, ai, data); SECURITY (write-only secrets, re-auth, cloud-AI terms); design decision 2026-11-11 (API keys & connections section). Reuse M3-1's `ui/`.

## Deliverables
1. **Sources & filters:** enable/disable sources, saved searches (≤ 20: label, keywords, role family, provinces, remote-Canada), level/city filters, daily soft cap, company cooldown, schedule times.
2. **AI:** provider per task (Claude / Ollama / local-only toggle), models, effort; turning cloud AI on shows a short summary of Anthropic's data terms with a link and triggers the main-side re-auth (Touch ID / password); Ollama connection status.
3. **API keys & connections:** one card per service (Anthropic, Adzuna id/key, Jooble, Gmail client id/secret): configured ✓ / last used / Replace / Remove / Test connection (`secrets.test`); values never shown again; Replace/Remove trigger re-auth (main). **Gmail card:** Connect / Disconnect (re-auth), status incl. reconnect-needed and "Google didn't confirm revocation" result.
4. **Tracker:** choose folder (`settings.chooseTrackerFolder`), current path, last sync, cloud-folder and `.numbers` notices.
5. **AI usage** (`ai.usage(range)`): tokens and cost per task/day, provider split.
6. **Data:** Export (`data.export`), Wipe (`data.wipe` with typed `WIPE` confirmation + native confirm + re-auth) showing the `gmailRevoked` result / next-start notice.

## Acceptance
- e2e with Touch ID stubbed and fake Google/Adzuna: set → test → replace (re-auth called once per action kind) → remove; Gmail connect/disconnect; cloud-AI toggle requires re-auth; wipe flow; no secret value ever appears in the DOM (assert by scanning).
- Keyboard + labels.

**Files owned:** `src/renderer/src/screens/settings/**`, tests, `tests/e2e/m3-4-*.spec.ts`.
