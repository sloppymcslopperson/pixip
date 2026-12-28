---
grilled: true
---

Make the dummy harness driver scriptable so test code defines its responses, instead of the current hardcoded echo turn.

### Goal
Test code (and, later, hub integration tests) can hand the dummy driver a script of turns and receive exactly those normalized events back, proving the driver seam and the `internal/protocol` contract without a real harness. Two substrates share ONE scripting/turn engine: an in-process `driver.Process` (the exact hub-facing seam — the hub is designed not to care whether a driver spawns a process) and the existing subprocess `dummy.Run` via `driver.Start` (which exercises the real spawn/stdio framing path the bundled Pi driver will use with its pi child). One shared engine means the two paths cannot drift apart.

### Decisions (owner, grilling 2026-12-28)
- Action set: `say` (text deltas), `think` (thought deltas), `tool.start` and `tool.end` as SEPARATE actions (so tests can interleave deltas between them and end a call with an error status), `error`, `fail`, `raw` (arbitrary event kind, optional raw JSON payload preserved), `sleep`.
- `error` emits an `EventError` frame mid-turn and the turn CONTINUES; `fail` ends the turn immediately with `agent.end` reason `"error"`.
- Deterministic ids `u-<turn>`, `a-<turn>-<i>`, `t-<turn>-<i>`, `c-<turn>-<i>`: `<i>` is the index of the action within the turn. Two `say` actions produce `a-<turn>-1` and `a-<turn>-2`, each its own assistant message.
- Pacing: the existing global `delay` still applies between scripted deltas (default 0); `sleep` actions add extra waits on top.
- The existing subprocess `dummy.Run` is KEPT and refactored onto the shared scripting engine (script optional; built-in echo turn when unset) — it stays because exercising the real subprocess spawn/stdio framing path (`driver.Start`/`Proc`) is exactly what the bundled Pi driver does with its pi child. The in-process `Process` shares the same engine and covers the hub-facing seam.

### Scope
- Typed `Script`/`Action` API in `internal/driver/dummy` — no `any`/map payloads; JSON round-trip so scripts can also be loaded from a file; unknown action kinds rejected on decode.
- Sequential turns: each received prompt consumes the next scripted turn; falling off the end falls back to the built-in echo turn so the driver stays usable indefinitely.
- Turn framing: user-message echo, `agent.start`, the scripted actions in order, then `agent.end` (reason "completed", or "error" when a `fail` action ends the turn early).
- Both substrates: the in-process `driver.Process` (in-memory pipes/channels) and the scriptable `dummy.Run` subprocess, sharing one engine.
- Tests: in-process scripted turns (raw/unknown event kinds, error events, tool start/end interleave, ordering, seq monotonicity, session id), echo fallback after script exhaustion, JSON round-trip incl. unknown-action-kind rejection, and clean Close/Send-after-Close semantics on BOTH substrates.

### Acceptance
- A test can define per-turn responses (text/thought deltas, tool calls, error, raw event kind) and observe them as normalized frames in order, via both the in-process `Process` and the subprocess `dummy.Run` path.
- `./scripts/check.sh` passes (gofmt, vet, golangci-lint, gosec, govulncheck, gitleaks, `go test -race`).

### Constraints
- Keep the normalized protocol contract untouched; the dummy only emits frames via `protocol.MarshalEvent` (raw events with an empty payload may marshal the envelope directly).
- No writes outside test temp dirs; no new dependencies; no new `cmd/` binary.
