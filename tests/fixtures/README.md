# Test fixtures

Recorded, anonymized responses used by tests (job board JSON, CSV samples, LLM outputs, mock ATS pages).

- Tests never touch the real internet; adapters receive a fake `HttpClient` that serves these files.
- No secrets and no real personal data.
- Name files `<source>/<case>.json` (e.g. `greenhouse/board-basic.json`).
