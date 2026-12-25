---
project: pixip
---

Reconcile stale statements in the feature-inventory and press-kit docs with current master, especially the old runtime-dir fallback, retired `pixip-pi-host`/bundled-Pi language, and claims whose tickets have since closed.

### Scope
- In `docs/feature-inventory/85-daemon-cli.md`, fix the runtime-dir description (`XDG_RUNTIME_DIR` or `<data-dir>/run`, not `~/.run`), and re-check the flags/env list against `bin/pixip.ts` and `src/optionsFile.ts` (include `--pending-ui-reask-reply-ms` and current option keys).
- In `docs/feature-inventory/95-dev-tooling.md` and `docs/feature-inventory/90-host-protocol.md`, remove or qualify statements contradicting current code (retired embedded host, old no-build wording, stale known-gap lines where the behavior now exists).
- In `docs/PRESS-RELEASE-FAQ.md` and `docs/PRESS-RELEASE-AUDIT.md`, update status/evidence against current master: no `pixip-pi-host`, extensions are opt-in local checkout, reports are sanitized and guarded (pending ticket `09-report-sandbox-proof` if still open), worktree merge status, and remove the stale fixed-commit snapshot where it would mislead. Do not rewrite the press release's voice; keep this factual reconciliation.
- Add or update a short `docs` cross-reference check if useful (manual grep evidence is fine); no functional code changes.

### Acceptance
- Searches for `pixip-pi-host`, `~/.run`, `0ac7d2b`, and claims that specific closed tickets are still open no longer appear as current-state statements in the edited docs (historical archive docs are out of scope).
- The edited docs match the current CLI/help and architecture; `git diff --stat` stays docs-only.

### Constraints
Docs-only, keep edits scoped to the listed files so open extension/README tickets do not collide. Do not touch `fit/` or runtime code.
