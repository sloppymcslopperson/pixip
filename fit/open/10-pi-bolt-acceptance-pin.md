---
project: pixip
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
