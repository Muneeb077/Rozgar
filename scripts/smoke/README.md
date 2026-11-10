# Smoke checks (opt-in, live)

Opt-in live checks go here: scripts that talk to real job APIs, the Claude API, Gmail or GitHub.

- They are **never** run by `npm run check`, `npm test`, `npm run test:e2e` or by agents.
- Run them by hand only, with your own credentials provided through the app's keychain or a local, git-ignored env file.
- They must never submit an application or send an email (WORKFLOW.md rule 6).
