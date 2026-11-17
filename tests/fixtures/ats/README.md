# Mock ATS forms (M2-3)

Application forms recorded on 2026-11-12 from public job postings with unauthenticated GETs only. Nothing was
submitted, and every non-GET request was blocked while recording. The one exception was Ashby's read-only
GraphQL queries (`ApiJobPosting`, ...), which its form needs in order to render; mutations stayed blocked.
The pages were rendered in headless Chrome and the form's DOM was saved. Then, offline, with JavaScript off:

- removed scripts, styles, SVG, images, iframes, captcha, the Ashby "autofill from resume" pane, Lever's
  "apply with LinkedIn" widget and the phone-country list (Canada and US kept);
- zeroed Lever's internal account/user ids and set the recorded `timezone` to `America/Toronto`;
- added `data-mock-options` to Greenhouse comboboxes (answer options from the public board API
  `?questions=true`, plus a short country/city list).

No personal data: the forms are empty. Company names and questions are public.

| File | Source |
|---|---|
| `greenhouse-hootsuite.html`, `greenhouse-geotab.html` | `job-boards.greenhouse.io/{hootsuite,geotab}/jobs/<id>` |
| `greenhouse-confirmation.html` | `.../jobs/<id>/confirmation` (public GET) |
| `lever-pointclickcare.html`, `lever-fullscript.html` | `jobs.lever.co/<slug>/<id>/apply` |
| `lever-thanks.html` | `jobs.lever.co/<slug>/<id>/thanks` (public GET) |
| `ashby-wealthsimple.html`, `ashby-cohere.html` | `jobs.ashbyhq.com/<slug>/<id>/application` |

The Ashby success state can't be recorded without submitting, so `ats-mock.js` makes one up
(`.ashby-application-form-success-container`, "Application submitted").

`ats-mock.js` is loaded first in `<head>` and does two things:

1. It records every click on a submit control (`button[type=submit]`, `#btn-submit`, Ashby's submit button)
   and every `submit` event. It does this in the page (`window.__atsMock`) and on the test server.
2. It recreates the JavaScript widgets the fillers use: react-select comboboxes, "Enter manually", Ashby
   Yes/No toggles and autocomplete, and the forms' POST → confirmation flow.

`tests/helpers/ats-mock-server.ts` serves these files at their real URLs. A browser-context route forwards
the four ATS hosts to `127.0.0.1` and aborts everything else.
