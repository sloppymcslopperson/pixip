The hub can attach a client to an existing session file read-only — no live driver — and replay its history through the existing WS cumulative-ack path, with the shell reading it via the normal transcript surface. This completes the R1 story "read an existing session read-only": history is readable before (and without) the agent being live.

### Decision to record
Imported history frames are journaled into the canonical store at attach time so reconnect/replay reuses the uniform cumulative-ack path (per `driver-boundary.md`: read-only import goes through the driver before entering the canonical store). Record this in `driver-boundary.md` in the same change.

### Scope
- Hub: a read-only session source beside the live Registry path — subscribe, page history via the driver reader (ticket 70), forward normalized frames verbatim on the hot path, journal at attach.
- Server/WS: subscribe takes a session identity (file path or id within `--data-dir`), validates it stays under the data dir, and refuses a read-only attach to a file already attached live (single-writer rule; cheap refusal now, full lock/lease in R3).
- Shell: opening a read-only session renders the transcript with the existing block language; the composer stays hidden/disabled because no driver capabilities exist (ticket 56 gating does the work).

### Acceptance
- Attach to a scripted-model-generated session file: bounded newest window paints on attach; older windows load on demand; no composer affordance is offered.
- Reconnect mid-read resubscribes with the last seen driver seq and replays from the journal like a live session.
- Attaching to a missing or unreadable file yields a clean error, not a hang.

### Edge cases
- Concurrent live attach to the same file: refused with an explanatory frame.
- Attach while the file is being written by a live session elsewhere: refused (same rule).
- Path escaping `--data-dir`: rejected by validation.

### Tests
Hub replay tests with scripted fixtures once ticket 70's reader exists for pi; WS tests for the read-only subscribe path; a shell pseudocode/browser test for the read-only surface per the ticket-54 harness.

### Constraints
Hot-path forwarding stays verbatim (no parse/re-encode in flight). No session lifecycle (create/stop/resume) — that is R3. No logical-identity persistence — that is ticket 60.
