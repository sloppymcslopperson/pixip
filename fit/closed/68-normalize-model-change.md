Add normalized `model.change` and `thinking.change` events so "which model is running" is first-class protocol state, not Pi dialect.

### Context
"Which model / thinking level is running" is harness-universal state. Pi records it as `model_change`/`thinking_level_change` entries and exposes it via the RPC `get_state` command; other harnesses will have equivalents. Raw passthrough leaves the shell unable to render it uniformly, and the plan's R4 explicitly scopes "model/thinking" as driver capabilities. This ticket adds the read-side signal now; the write-side command lands in R4.

### Protocol additions (deliberate, recorded in `driver-boundary.md` in the same change)
- Event `model.change` with payload `{provider, model, label}` (`label` optional, empty omitted).
- Event `thinking.change` with payload `{level}`.
- Recorded as planned R4 mapping (not implemented here): command `model.set` → Pi `set_model`, advertised as a `model` capability in `session.ready`.

### Scope
- `internal/protocol`: the two event constants and typed payloads.
- Live path (`internal/driver/pi/process.go`): after emitting `session.ready`, the driver sends one `get_state` RPC command (using the existing pending-command correlation) and emits `model.change` when `data.model` is present (provider = model provider, model = model id, label if the Model object carries one) and `thinking.change` when `data.thinkingLevel` is present. `get_state` failure emits one non-fatal `error` event and the session continues.
- History path (`internal/driver/pi/history.go`): `model_change` records emit `model.change` (provider = `provider`, model = `modelId`); `thinking_level_change` records emit `thinking.change` (level = `thinkingLevel`). This amends closed ticket 70's raw-passthrough mapping for these two record kinds — a deliberate, recorded change; the `extension` field still carries the original record on every emitted frame.
- Shell: `reduceFrame` stores the latest model/thinking in state and a status line displays `provider/model` (plus thinking level when set). Minimal, unstyled, per the UI-pace decision.

### Acceptance
- Live scripted session: `session.ready` is followed by `model.change` (pixip-scripted/scripted-1) and `thinking.change` in that order.
- History read of a fixture with `model_change` and `thinking_level_change` records yields the normalized events with correct payloads and the original records in `extension`.
- Shell status line shows the current model after attach.

### Tests
Extend the real-pi scripted tests for the live emission order; extend the history fixtures for the record mapping; extend the shell test suite (existing `web/tests` pattern) for the status line.

### Constraints
No command handling for `model.set` (R4). No core (hub/store/server) changes — the events flow through the existing verbatim path. Follow the repo working rules; `./scripts/check.sh` is the finish line.

### Additional scope (from the ticket-71 grill)
The `get_state` response also contains `sessionFile` and `sessionId`. While emitting the model/thinking frames, store the `sessionFile` value on the Process (e.g. `func (p *Process) SessionFile() string`, set when `get_state` returns; empty string before that). Ticket 71 uses this to refuse read-only attach to the exact live session file with no heuristic. The dummy driver needs nothing here (its processes own no files). No protocol change: `SessionFile` is a Go accessor, not a frame.
