# M4-1 — Rozgar browser background requests (gstatic investigation)

The Rozgar browser is the user's installed Google Chrome, driven by `playwright-core` with a
dedicated profile (`src/main/apply/browser.ts`). M2's net guard saw it try `update.googleapis.com`,
`content-autofill.googleapis.com` (turned off in M2) and an unexplained `www.gstatic.com`.

## How it was measured
- Google Chrome 157.0.8103.79 (macOS arm64), playwright-core 1.65.0, Rozgar's exact switches and
  profile prefs, a fresh temp profile.
- Nothing could leave the machine: `--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1` plus
  `--proxy-server=http://127.0.0.1:9` (a dead loopback port). The job page was served by a Playwright
  route. Requests were read from Chrome's own `--log-net-log` file (the URLs Chrome tried).
- Headed and headless runs give the same background requests. Runs of 25 s and 90 s.

## Finding: what the `www.gstatic.com` request is
`https://www.gstatic.com/ohttp_gateway/hpke_public_keys/v1/sbc_prod` (with an API key in the query).
In Chrome's binary this URL is the default of `SafeBrowsingHashPrefixRealTimeLookupsKeyFetchUrl`,
next to `SafeBrowsingHashPrefixRealTimeLookupsRelayUrl`
(`https://ohttp-relay-safebrowsing-chrome.google.fastly-edge.com/`). So it is **Safe Browsing's
hash-prefix real-time lookups** (Standard protection) fetching the public key of Google's Oblivious
HTTP gateway. Each later lookup sends hash prefixes of visited URLs through that relay.

## What Rozgar changed
| Switch / pref | Decision | Why |
|---|---|---|
| `--disable-features=…,SafeBrowsingHashPrefixRealTimeLookups` | **added** (M4-1) | Removes the gstatic key fetch and the real-time lookups through the relay. Safe Browsing stays on and still checks pages against its local lists. Rozgar fills forms only on four allow-listed ATS hosts and opens job postings the user picked, so real-time lookups add little there. Verified: with the switch, no `www.gstatic.com` in 90 s. |
| Component updater (`--disable-component-update` not passed) | **kept on** (M2 decision, unchanged) | Delivers security data such as CRLSet (revoked certificates). Turning it off is less safe. Host: `update.googleapis.com`. |
| `AutofillServerCommunication`, `Translate` | already off (M2) | No `content-autofill.googleapis.com`; no `translate.googleapis.com` seen. |
| `OptimizationHints`, `NetworkTimeServiceQuerying`, `PreconnectToSearch` | already off (Playwright's list, repeated by Rozgar) | No `optimizationguide-pa.googleapis.com`, network-time or search preconnects seen. |
| Variations / field trials | no change | No `clientservices.googleapis.com` (variations seed) seen in 90 s; metrics reporting is off. |
| Safe Browsing list updates | no change | No `safebrowsing.googleapis.com` seen in 90 s; if Chrome fetches list updates later, that keeps local protection working. Not in the documented list, so the e2e would report it. |

## What remains (documented list: `ROZGAR_BROWSER_BACKGROUND_HOSTS`)
- `update.googleapis.com` — component updater (kept on purpose, see above).
- `clients1.google.com` (`/tools/pso/ping`) — Chrome's install-level RLZ "promotion" ping, sent
  about 90 s after start by Google-branded Chrome. No switch, feature flag or profile pref turns it
  off (a negative `distribution.ping_delay` only changes the timing). It is about the Chrome
  install (the same ping comes from the user's everyday Chrome), not about pages Rozgar opens.

Plus the pages Rozgar itself opens (the job posting / ATS form).

## Tests
- `tests/e2e/m4-1-browser-hosts.spec.ts`: launches the real `createBrowserHost` with Rozgar's launch
  options through the net guard's browser proxy (refused, nothing leaves). A control launch without
  the new switch must try `www.gstatic.com`; the production launch may try only the documented hosts
  plus the job page's host. About 25 s per launch (the RLZ ping comes later and is in the list anyway).
- `tests/security/m4-1/m4-1-hardening.test.ts`: the switch is in the single `--disable-features`,
  the component updater stays on, and the documented list has no gstatic.

## Not checked
- Microsoft Edge (not installed on the build machine). Edge has its own background services (e.g.
  `edge.microsoft.com`); the e2e fails on them if an Edge-only machine runs it, and the list then needs a decision.
