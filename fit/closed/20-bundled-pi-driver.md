---
grilled: true
---

Build the bundled Pi driver: spawn a real `pi --mode rpc` child, normalize its wire dialect to pixip protocol v0 inside the driver, and prove the carried decision that the DRIVER spawns the real `pi` binary end to end. (Hub wiring — the hub spawning the driver per session — is ticket 30 `hub-event-path`, which lands after this slice; the original "hub spawns" phrasing was a sequence error, corrected during grilling.)

### Goal
One bundled Pi driver owns the runtime child end to end: spawn/supervise, version/capability probing, prompt/abort/steer commands in, normalized event frames out. Core, journal, and clients never see the Pi dialect.

### Decisions (owner, grilling 2026-12-28)
- Seeding: the scripted dummy model is a pi CUSTOM PROVIDER EXTENSION — an extension registering a scripted model, passed to the pi child by the driver in tests — so the full real-driver path (dialect normalization, framing, supervision) runs against a real pi child without a live harness model.
- Commands in scope: `prompt`, `abort`, `steer` (plus `session.ready`). Abort and steer are MANDATORY, not optional: a harness driver without abort and steering is extremely dangerous.
- Turn boundary: normalized `agent.end` maps from Pi's `agent_settled` — an agent is done when it will not send any more messages. Intermediate `agent_end` events (retries, overflow recovery, compaction, steering) are not turn boundaries and are not surfaced in this slice; they may map to a normalized status event in a later slice if needed.
- Version probing: shell out to `<binary> --version`, parse it, compare against a recorded minimum in the driver; refuse clearly below it. Anchor the minimum to the version the owner was running until a few days before grilling — the implementer pins the concrete number from the locally installed `pi`/`pi-bolt` `--version` at implementation time (owner indicated roughly a ".5"-era version).
- `--pi-binary`: daemon-level flag/config applying to all sessions, with PATH-lookup fallback accepting both `pi` and `pi-bolt` (Pi-Bolt is a build of pi) within the probed compatible range; per-session variation later.
- Session storage: a DRIVER-OWNED concern, not a pixip requirement — each harness stores its sessions where it makes sense for that plugin; not every harness offers pi's level of freedom. The Pi driver passes whatever pi flags make sense as an implementation choice (pi offers `--session-dir`, so tests/dev point it into `--data-dir`/temp dirs for isolation). Core never mandates a storage location and stores driver-private resume metadata opaquely, per `docs/architecture/driver-boundary.md`. Resume/history paging remain out of scope for this slice.

### Scope
- Driver spawns the real `pi` binary in RPC mode as a child; no shims, no private extension API, no plugin-side changes beyond the test-only scripted provider extension.
- All Pi/Pi-Bolt dialect differences live inside this one driver (Pi-Bolt is not a second driver).
- Translate pixip prompt/abort/steer commands to the Pi dialect and Pi events to normalized protocol v0 frames (text/thought deltas, tool start/end, message/turn boundaries, errors) via `internal/protocol`, with command/response correlation for round trips.
- Emit `session.ready` with driver name and normalized capabilities; capability negotiation gates affordances client-side.
- Preserve unknown event kinds and an opaque extension payload, per `docs/architecture/driver-boundary.md`.
- Version/capability probing of the installed `pi` binary; refuse clearly on incompatible versions.
- Binary resolution is explicit: the `--pi-binary` flag/config value with PATH-lookup fallback.

### Acceptance
- A prompt sent through the driver against a real installed harness binary (`pi` or `pi-bolt`) child produces correctly ordered normalized frames end to end (user echo → agent.start → deltas → agent.end from `agent_settled`), and abort and steer behave correctly mid-run.
- The same test path passes with the scripted dummy model seeded, without a real harness model.
- `./scripts/check.sh` passes.

### Constraints
- Real-harness tests may be skipped when no compatible binary is installed (CI), but must run locally; the seeded-dummy-model path always runs.
- Pixip's own writes stay under `--data-dir`/test temp dirs; in tests, point the child's session dir into the test temp dir. No new dependencies without approval.
- Protocol v0 changes, if any, are deliberate and recorded.
