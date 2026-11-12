# M1-6 ingestion — notes for M2/M3 (from builder report)
- `createIngestService({ http: core.http, content: ContentStore, githubToken?: () => core.secrets.getForUse(...), log: core.log })`; `ContentStore = { list(); upsert(items) }` (parents first → one transaction). Service scopes the portfolio host itself. Concurrent same-import rejected.
- `registerIngestHandlers(handlers, { service, chooseTextFile })` — `chooseTextFile` = native dialog (.txt/.md); main reads with `readTextFileCapped(path)` (regular file, ≤1 MiB).
- Merge rules: never overwrite tex/manual/locked/other-source items; same-source unlocked items update in place; nothing deleted. Users lock supplementary items to keep edits.
- Ids: `gh-<owner>-<repo>`, `pf-<host>-<title>`, `txt-<file>-<heading>`; source refs never contain full paths.
- GitHub: one `project` item per repo (README excerpt inside text) plus one summary bullet `<id>.b1` from the description (B1-A05; portfolio sections and bullet-less text-file projects get one too); profile README repo skipped; unauthenticated budget ≈28 repos/hour.
- **User data finding:** `https://muneeb077.github.io/my-portfolio` → 404; the portfolio is at `https://muneeb077.github.io/` and is a JS-rendered SPA (0 extractable items). Resume link needs fixing by the user; portfolio import needs pre-rendering or a text file.
- Limitation: client hides the final redirect URL, so a redirect to another *allow-listed* host can't be detected (non-allow-listed hosts are blocked). Needs HttpClient change later.
