---
grilled: true
---

Retire `pixip-pi-host` and the embedded Pi SDK so a user-provided system Pi/Pi-Bolt binary is the normal/default backend, following the decision in closed ticket `30-pi-bolt-parity-distribution`. Keep the baseline RPC v1 capability contract (`rpc-v1` + `print-titles`) and respawn-from-JSONL reload for all children; remove the optional `hello` handshake and declared in-place `reload` capability.

### Scope

- Switch default backend resolution from the workspace `pixip-pi-host` package to a user-provided system Pi/Pi-Bolt executable (`--pi`, `PIXIP_PI`, or `[pi].bin` in `pixip.toml`), with a clear startup error and install hint when none is configured. No silent fallback. Remove `--use-system-pi`.
- Remove all host-specific knobs (`PIXIP_PI_HOST`, `piHostBin`, the `resolvePiHost` path, `pi-host` daemon env/state recording, and the `pi-host` BackendKind branch).
- Remove `pi-host/` and its `@earendil-works/pi-coding-agent` dependency pins, workspace scripts, fixtures, tests and docs that assume `pixip-pi-host` is the default. Extend `fake-pi.mjs` as the sole RPC fixture.
- Remove optional `hello` handshake parsing and declared in-place `reload` capability handling; `/reload` always respawns children from JSONL. Keep version/models.json compatibility checks.
- Update README, ARCHITECTURE.md, docs/pi-bolt.md, docs/pi-bolt-distribution.md and feature inventory to describe system Pi/Pi-Bolt as the default and the retirement of the embedded host. Do not rewrite historical fit/closed tickets or press-release snapshots.
- Update `tools/pi-bolt-acceptance.mjs` to drop the `pixip-pi-host` comparison path while keeping Pi-Bolt functional/reload/timing checks.
- Verify stock Pi-Bolt acceptance, capability/respawn tests and `npm run check`; run the browser check only if client behavior changes.

### Acceptance

- No runtime code or workspace dependency embeds `@earendil-works/pi-coding-agent` through `pi-host`.
- A configured system Pi/Pi-Bolt starts and serves sessions through the existing baseline RPC v1 contract; missing configuration fails clearly with an install/configuration hint. No bare `pi` PATH fallback.
- `/reload` respawns every child from JSONL; `hello`/declared in-place reload are gone from runtime and docs.
- Full `npm run check` is green and docs no longer present `pixip-pi-host` as the default.

### Constraints

- Preserve verbatim Pi event forwarding; no shim or private extension API.
- Do not own or ship a custom Pi distribution (see `docs/pi-bolt-distribution.md`).
- Do not point tests at the user's live sessions tree; use a temp `--data-dir`.

### Grilled decisions

- Remove `--use-system-pi`; require explicit `--pi`, `PIXIP_PI`, or `[pi].bin`, and fail startup with an install/configuration hint when none is configured. No silent PATH fallback.
- Remove all host-specific knobs and the `pi-host` backend kind.
- Delete `fake-pi-host.mjs`; extend `fake-pi.mjs` as the sole fixture.
- Drop the `pixip-pi-host` comparison from `tools/pi-bolt-acceptance.mjs`.
- Update current docs and feature inventory only; leave historical tickets/press snapshots and extension manifests alone.
- Remove `hello` support entirely (stock Pi does not use it), and always respawn on `/reload` (overrides the original optional-hello/declared-reload scope and the keep-declared-reload grilling answer).

### Result

- Removed the `pi-host/` workspace package (including its embedded `@earendil-works/pi-coding-agent` dependency), `fake-pi-host.mjs`, `test/pi-host.test.ts`, workspace/lint/format wiring, and `pixip-pi-host` references from runtime, package-lock and current docs.
- System Pi/Pi-Bolt is now the only backend path: `--pi` > `PIXIP_PI` > `[pi].bin`; `--use-system-pi` and `PIXIP_PI_HOST`/`piHostBin`/`resolvePiHost` are gone, and missing configuration fails with an install hint and no PATH fallback.
- Removed optional `hello` parsing and declared in-place `reload`; every child gets baseline `rpc-v1` + `print-titles`, the cached `--version` probe and `models.json` compatibility guard, and `/reload` always respawns from JSONL.
- Updated README, ARCHITECTURE, `docs/pi-bolt.md`, `docs/pi-bolt-distribution.md`, feature inventory, `tools/pi-bolt-acceptance.mjs` and tests.
- Verification: full `npm run check` passed (699 tests, all 6 workspaces, browser check skipped without `PIXIP_CHROME`), and stock Pi-Bolt acceptance passed against `Pi-Bolt 1.6.0, Pi 1.10.0, linux-x64-baseline, JIT off` (all 10 checks, including reload respawn and crash recovery).
