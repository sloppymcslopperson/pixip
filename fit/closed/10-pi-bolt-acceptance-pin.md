---
project: pixip
grilled: true
---

Validate stock Pi-Bolt as a first-class system backend against the real extension set and a temp `--data-dir`, and pin/guard the daemon-spawned binary path, version, and update behavior. Record measured boot/attach numbers and document the support matrix and known differences.

### Scope

- Exercise a real daemon against a temp `--data-dir` with a stock Pi-Bolt binary and the actual installed extension set (`fit`, `freshmaker`, `git`, `llama`, `mcp`, plus our bundled extensions).
- Verify new, attach, fork, clone, resume, titles, reload-respawn, crash recovery, shutdown, and v3 session loading all work and keep session files under `--data-dir`.
- Measure and record spawn-to-`get_state` and attach/boot numbers against the current host path.
- Pin the binary path and version used by the daemon; disable Pi-Bolt auto-update and treat `pi-bolt update` / `pi-bolt compile` replacement as a deliberate restart/rollout rather than an in-place surprise.
- Document platform/build constraints from the report: Linux x64/arm64 (glibc/musl), macOS arm64, Windows x64, SSE4.2 baseline, non-AVX2 fallback, ~10 GB virtual address reservation fallback, ~54 MB executable bundle, and LGPL/relinking obligations if pixip ever bundles it.

### Acceptance

- A scripted or clearly documented acceptance run passes with stock Pi-Bolt, or every remaining failure has evidence and a follow-up ticket.
- The daemon validates/pins the configured Pi-Bolt binary and refuses or clearly warns on version/auto-update mismatch.
- Measured boot/attach numbers are recorded (and reflected in `ARCHITECTURE.md` if they change a stated budget).
- Docs state the supported Pi-Bolt matrix and known differences (no in-place reload, Pi version skew) without claiming parity that is not there.
- `npm run check` is green for any code changes.

### Constraints

- Test against a temp `--data-dir`; never attach a test to the live `~/.pi/agent/sessions` tree.
- No shim or private extension API.
- Do not modify or restart the owner's running daemon unless asked in the current turn.

### Sources

- Inbox report `stock-pi-bolt-blockers`, sections 2, 3 (Gap 4), 4, and 6.

### Grilled decisions

- Pi-Bolt binary: fetch the latest stock release into an ignored/scratch location and pin that version/path for the run; do not commit the binary.
- Extension set: use the actual currently installed set in `~/.pi/agent/settings.json` (currently fit, freshmaker, git, bundled pixip extensions, pi-agent-browser; llama/mcp are absent and should be noted as absent).
- Pin config: optional `[pi]` table in `pixip.toml` with `bin` (path; selects the system backend), `version` (distribution version, optional), `pi_version` (embedded Pi version, optional), `sha256` (optional). Relative `bin` resolves against the data dir. Existing `--use-system-pi --pi` / `PIXIP_PI` keep working when unpinned.
- Validation: missing/non-executable `bin` is fatal; any configured pin mismatch warns clearly and still starts/spawns. In-place replacement after startup is detected and warned on respawn.
- Auto-update: investigate the fetched Pi-Bolt docs/binary, enforce the documented disable mechanism for spawned children, and document it.
- Version skew: document/warn only; leave the `models.json` compatibility guard to `20-pi-backend-version-policy`.
- Acceptance artifact: commit `tools/pi-bolt-acceptance.mjs` gated on an env binary path, plus deterministic fixture tests for pin/guard in `npm test`. A minimal real model call through the configured provider is allowed for the live acceptance run.
- Scope: keep pin/guard, acceptance script/tests, measured numbers and docs in this ticket; create follow-up tickets only for blockers the live run uncovers.

### Result

- Added `src/piPin.ts`: `[pi]` pin parsing/validation, missing/non-executable fatal check, clear mismatch warnings for path/distribution version/Pi version/SHA-256, and runtime replacement detection that warns once on the next spawn after `pi-bolt update`/`compile`.
- Added `PIBOLT_NO_AUTO_UPDATE=1` to every child in `src/spawnEnv.ts`; `parseVersionOutput` now reports Pi-Bolt's embedded Pi version (`1.10.0`) separately from its distribution (`Pi-Bolt 1.6.0`) in `SessionInfo.backend`.
- `pixip.toml` `[pi]` supports `bin` (selects system backend, relative to data dir), `version`, `pi_version`, `sha256`; CLI `--use-system-pi --pi` / `PIXIP_PI` still work unpinned and file-backed paths are not frozen into daemon state args.
- Added deterministic tests in `test/pi-pin.test.ts`, `test/options-file.test.ts`, `test/spawn-env.test.ts`; full `npm run check` green (701 tests, workspaces; browser check skipped because no client changes and `PIXIP_CHROME` unset).
- Added `tools/pi-bolt-acceptance.mjs`. Live run against stock Pi-Bolt 1.6.0 / Pi 1.10.0 `linux-x64-baseline` on Linux x64 (Xeon E5-2680 v2, no AVX2) with temp `--data-dir` and the actual installed extension set passed every check: pin startup, new/attach, prompt + real auto-title + rename, fork/clone/`/new`, stop/resume, v3 load, reload-respawn, crash recovery, shutdown/child cleanup. Current settings had fit, freshmaker, git, pixip extensions and pi-agent-browser; llama and mcp were not installed and are documented as absent.
- Measured medians/ranges: Pi-Bolt spawn-to-`get_state` 125-136 ms vs host 2299-2330 ms; daemon cold create 205-226 ms vs host 2258-2361 ms; daemon reattach 0.2-0.4 s vs host 2.3-2.6 s. Recorded in `docs/pi-bolt.md` and `ARCHITECTURE.md`.
- Documented support matrix, platform/build constraints, pin/auto-update behavior, and known differences (no hello, no in-place reload, Pi 1.10 vs host 1.11 skew, models.json guard left to open ticket `20-pi-backend-version-policy`) in `docs/pi-bolt.md`, with README/ARCHITECTURE/feature-inventory updates. No live-run blockers remained, so no new follow-up tickets were needed.
