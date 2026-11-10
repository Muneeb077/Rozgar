# M0 — Bug ledger

## B0-01 — Content pool has no create/remove channels
- Severity: Medium
- Module: src/shared/contracts/ipc*.ts
- Found by: orchestrator (from builder report) · Status: open
- Repro: SYSTEM_DESIGN §5.1 lists only `content.list/update/importTex`; the Content editor needs to add and delete items.
- Expected / Actual: `content.create(item without id/source → source kind 'manual')` and `content.remove(id)` channels exist with zod schemas / they don't. **Contract change approved by orchestrator.**

## B0-02 — Renderer can pass file paths for imports
- Severity: Medium
- Module: src/shared/contracts/ipc*.ts
- Found by: orchestrator (from builder report) · Status: open
- Repro: `content.importTex` and `ingest.textFile` accept an optional `path` from the renderer.
- Expected / Actual: these channels take no path; main always opens a native file dialog (SECURITY §3 least privilege) / renderer-supplied path accepted. **Contract change approved by orchestrator.**
