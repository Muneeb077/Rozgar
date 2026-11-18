# Screening-question fixtures (M3-0a)

Recorded on 2026-11-17 from public job postings with unauthenticated read-only requests (the same ones
`src/main/sources/questions` sends). Nothing was submitted. Trimmed offline; no personal data (the forms are
empty; company names and questions are public).

| File | Request |
|---|---|
| `greenhouse-hootsuite-8359647.json` | `GET boards-api.greenhouse.io/v1/boards/hootsuite/jobs/8359647?questions=true` |
| `greenhouse-geotab-5422219008.json` | `GET boards-api.greenhouse.io/v1/boards/geotab/jobs/5422219008?questions=true` |
| `ashby-wealthsimple-a3468f20.json` | `POST jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting` (read-only query) for `wealthsimple` / `a3468f20-38fb-45cd-9ec7-2937b00d9815` |
| `lever-pointclickcare-e56d6df3.html` | `GET jobs.lever.co/pointclickcare/e56d6df3-16fb-4652-9d97-c6140700d2e0/apply` |
| `lever-fullscript-c32dd9de.html` | `GET jobs.lever.co/fullscript/c32dd9de-93e1-446b-9d6d-8721910ecd36/apply` |

Trimming:
- Greenhouse: kept `id`, `title`, `absolute_url`, `company_name`, `questions`, `location_questions`, `compliance` and
  `demographic_questions` (without its long description); dropped the job description and metadata.
- Ashby: each field reduced to `id`, `path`, `title`, `type`, `isNullable`, `selectableValues`.
- Lever: only the `<form>` element; scripts, styles, SVG and the phone-country `<option>` list removed; hidden
  tracking inputs (`accountId`, `origin`, `referer`, `timezone`, captcha …) emptied; internal user/account ids in
  the card templates zeroed.
