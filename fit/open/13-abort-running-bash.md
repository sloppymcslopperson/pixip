---
project: pixip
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
