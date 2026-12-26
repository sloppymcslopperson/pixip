---
project: pixip
grilled: true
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

### Decisions

- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Treated current merged master through `20-wait-tool` as the source of truth and verified closed tickets `08-composer-input-history`, `09-report-sandbox-proof`, `10-http-route-reference`, `12-worktree-merge-command`, and `60-options-toml-defaults` on the board before rewriting stale "pending"/"open"/"planned" claims.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): In `85-daemon-cli.md`, documented the runtime-dir repair as owned `XDG_RUNTIME_DIR` else `<data-dir>/run` (temp-dir only without a data dir, never `$HOME`), added `--pending-ui-reask-reply-ms` and all current `pixip.toml` keys/precedence, added `worktree merge` and `agents` verbs, and corrected `SIGHUP` to ignored plus refresh to local-peer-or-CSRF-token.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): In `90-host-protocol.md`, removed retired embedded-host wording, qualified the no-bundler/no-build sentence as current implementation rather than a gate, and brought the wire/REST tables up to current frames and routes (search, display surfaces, queue/pending input, `ui_withdraw`, `abort_bash`, `continue`, worktree merge, agents).
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): In `95-dev-tooling.md`, updated Known gaps so per-session composer history is current and only `@file` completion remains absent, clarified no-user-auth versus Origin/CSRF and optional inbox bearer, qualified the build-step wording, and referenced `docs/API.md` plus `test/route-docs.test.ts` as a contract.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): In the press FAQ/audit, reconciled Pi as user-provided only (no bundled binary or retired host), extensions as opt-in local checkouts, reports as sanitized/guarded with closed `09-report-sandbox-proof` evidence, worktree merge as current CLI/REST, `pixip.toml` admin defaults as current, `X-Forwarded-User` attribution as absent, and replaced the fixed-commit snapshot with current-master framing without changing the press-release voice.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Kept the diff docs-only and scoped to the five listed files plus the ticket move; no README, extension docs, runtime code, or other tickets were touched, and no dedicated docs check was added because manual grep plus `git diff --stat` covers the acceptance and avoids a new test dependency.

- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Rebased onto master after the archive-stale-menu and PWA-shell merges, preserved both the new archive-inactive/`olderThanMs` documentation and the earlier stale-doc reconciliation in `90-host-protocol.md`, and updated the FAQ/audit to note the installable no-cache PWA shell is current while offline cache/web push remain absent.
