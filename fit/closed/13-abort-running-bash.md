---
project: pixip
grilled: true
---

Close the TUI parity gap for cancelling a running `!`/`!!` bash command: determine whether Pi's RPC surface can cancel one bash invocation, then add an in-card abort control if it can, or record an honest TUI-only limitation if it cannot.

### Context
`docs/TUI-parity.md` lists "Abort a running bash" as deferred/TUI-only for now, and `docs/feature-inventory/30-composer-input.md` says a long bash can only be ended by stopping the session. The hub already forwards `bash` streaming frames and has an `abort` command, but whether Pi's `abort` cancels just bash, whole turn, or is unavailable is unverified.

### Scope
- First verify real Pi RPC behavior (inspect Pi's RPC protocol/docs and run against a temp `--data-dir` with a slow bash, not just the fake fixture). Determine whether there is a per-bash cancel command or whether `abort` is safe without killing the session/turn.
- If a safe cancel exists: add an abort control to the running bash card in the client, wire it through the existing protocol (new frame/command only if needed, additive and `WIRE_VERSION`-compatible), update `fake-pi.mjs` with a distinct knob/case and tests for cancel + final state + no orphaned process; update browser check if the card changes.
- If Pi exposes no per-bash cancellation (or `abort` would kill unrelated work): do not add a fake button; update `docs/TUI-parity.md` and `docs/feature-inventory/30-composer-input.md` with the verified reason and keep the stop-session path documented.
- Document which option was taken and what was verified in the ticket before closing.

### Acceptance
- The ticket records real-Pi evidence either way.
- If implemented: cancelling a running bash card stops only that bash, settles the card with a cancelled state, preserves session liveness and the transcript, and has automated coverage. If not implemented: no misleading UI exists and docs state the verified TUI-only limitation.
- `npm run check` green; manual browser pass at 390/1280 if a client control was added.

### Constraints
Never restart the daemon from a ticket, never touch `~/.pi/agent/sessions`, and keep event forwarding verbatim on the hot path. This ticket may need to add a fake-Pi knob in `test/fixtures/fake-pi.mjs`; coordinate with other lanes if that hot file is edited.

### Outcome
Pi 1.11.0 exposes a dedicated per-bash RPC command, `abort_bash`. Verified against real Pi with an isolated temp `--session-dir`/`--agent-dir`: started `bash` with `echo start; sleep 30; echo never`, waited for the first `bash_execution_update`, then sent `{"type":"abort_bash"}`. Real Pi answered `abort_bash` with success, settled the pending `bash` response with `{ output: "start\n", cancelled: true }` (no `exitCode`), answered `get_state` successfully afterward (session alive), and left no `sleep` child process behind. The hub now sends `abort_bash` only (never whole-turn `abort`) and the client shows an `abort` button on a running bash card; clicking it settles the card as `cancelled` and leaves the session/transcript alive.

### Decisions
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): implement the in-card abort control using Pi's dedicated `abort_bash` RPC instead of the blackout path, because real Pi 1.11.0 verifies per-bash cancellation without touching a turn or session.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): add the client→server frame `{ t: "abort_bash" }` alongside the existing `{ t: "abort" }` and leave the wire version at 1; the terminal `bash` frame already carries `cancelled`, so no new server response frame is needed.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): place the abort button inside the running bash card body in the activity drawer (`.bash-abort`), disable it while aborting, and rely on the authoritative terminal `bash` frame to settle the card.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): hub `abortBash` is a no-op when no bash is running; `fake-pi.mjs` cancels its pending delayed bash on `abort_bash` and returns `cancelled: true` without `exitCode`, matching real Pi.

### Verification
- Real Pi probe run against a temp session/agent dir under `/tmp` (not `~/.pi/agent/sessions`); first probe also confirmed `abort_bash` is only effective after Pi has registered the running bash, which matches the UI showing the button only while the card is running.
- Automated coverage: `test/prefix.test.ts` (websocket `abort_bash` frame → `cancelled: true`, `exitCode: null`, no error frame, next bash runs and no duplicate terminal frame, one logged `abort_bash` RPC), `test/render.test.js` and `test/activityDrawer.test.js` (abort button only on running cards), `tools/browser-check.mjs` (running bash card abort flow at both viewports).
- Manual browser pass against own daemon (`node bin/pixip.ts --data-dir ./tmp/lane-fake3 --port 0 --pi ./test/fixtures/fake-pi.mjs` with `FAKE_PI_BASH_DELAY_MS=30000`) at 390x844 and 1280x900: submitted `!sleep 40`, opened the live activity drawer and expanded the running card, clicked `Abort bash command`; card settled to `bash · cancelled`, session stayed live/composer visible, `document.documentElement.scrollWidth` was 390 and 1280 respectively (equal to viewport width).
- `PIXIP_CHROME=... npm run check`: green (761/761 tests, 194 suites, browser-check 2 viewports, workspaces 18/18). Earlier full-suite runs under heavy parallel load hit only the known pre-existing `test/crash-recovery.test.ts` timing flake; isolated `timeout 120 node --test test/crash-recovery.test.ts` passed, and a later full run passed.
