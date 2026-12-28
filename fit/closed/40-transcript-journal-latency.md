---
grilled: true
---

Build the canonical transcript store (SQLite) and record the latency budget, completing R0's remaining definition of done and seeding R1 history paging. The store is also the retransmit source for the reliability contract recorded in ticket 30. Fully grilled 2026 (owner decisions below are binding; they amend the original JSONL-journal framing and the rewrite plan's storage wording — see Plan amendments).

### Goal
Every normalized event frame on the session stream is stored as parsed, typed rows in a single SQLite database under `--data-dir`, and the repo carries a recorded latency budget with a measured check. R0's remaining item is the recorded latency budget and measured check; R0 closes here only because tickets 20 and 30 have already landed.

### Grilled decisions (owner-approved, binding)
- **Storage medium: SQLite as the pixip-owned core store** (amends the plan's JSONL-journal framing). One approved new dependency: `modernc.org/sqlite` (pure Go, no cgo). Rationale recorded by the owner: pixip's session records must be independent of how pi or any other harness stores things; drivers translate harness dialects to pixip normalized frames, and pixip stores the normalized data in its own schema. The unrecorded SQLite conversation from another machine is hereby recorded here.
- **Row shape: typed columns only.** Frame envelope fields become real columns (arrival ordinal, session id, driver seq, ts, type, payload, extension). No raw-bytes blob column. Byte-identity of replayed frames is achieved by construction: pixip owns the envelope and its marshaler, so the marshal/re-marshal round-trip must be canonical, and a test proves stored→re-serialized frames are byte-identical to the originals.
- **Forward-compatible columns.** When a later app version adds columns, they must carry defaults so old rows behave as if they have always had those values. Schema is versioned from day one (a `schema_version` stamped in the DB) and additive-first.
- **Migrations at the stable checkpoint.** Real migration machinery (versioned migrations; a Go migration dependency is allowed there if it earns its keep) is introduced at the first stable dogfooding checkpoint — not this slice. This slice only stamps the version and keeps changes additive.
- **DB layout: single database** at `--data-dir/pixip.db`; sessions and frames live in tables. Cross-session queries (R1/R3) stay cheap; delete/archive is a row operation.
- **Durability: SQLite-native pragmas** — WAL journal mode + `synchronous=NORMAL`. No hand-rolled fsync policy. A process crash loses nothing; a machine crash may lose the tail but never corrupts the DB. Store write errors are logged and the session stream continues (the existing sink error posture); the harness's own session files remain the durable source of truth for resume.
- **Arrival ordinal: add now.** The frame row's `INTEGER PRIMARY KEY` (rowid) is the journal's own arrival ordinal — the only global index that exists. Line/row order is authoritative ordering; the driver's per-session seq is per-emitter integrity only.
- **Replay filter: driver frames only.** Everything on the session stream is stored — hub control frames included, one rule, no exceptions — but replay delivers only driver-data frames with `seq > last_seen_seq`. Control frames are per-connection noise (attach.ack, command.rejected, subscriber.overflow) or lifecycle already carried by the fresh attach.ack (session.started/stopped/error). Caveat recorded: if a future control frame type ever carries payload substantive to a reconnecting viewer, that type is revisited then.
- **Fresh attach (`last_seen_seq` absent or 0) = full replay, bounded by a configurable limit.** Cumulative-ACK reading: 0 means "I have nothing" → replay the session so far. This is a deliberate behavior change from ticket 30 (which delivered live frames only). Because a long session could replay unboundedly, replay is capped by a configurable frame limit (new daemon flag, default 200, matching the prototype's window): when the driver frames available exceed the limit, replay the most recent N frames and first emit one `replay.truncated` control frame (control-plane seq space, targeted at the attaching connection like command.rejected, stored like every control frame) whose payload carries `oldest_seq` — the driver seq of the first frame actually replayed — so a future client knows older history exists and can page it via R1. The limit is a daemon configuration knob; the shell may cache messages client-side later, and that is the shell's business, not the store's.
- **Restart: per-boot sessions this slice.** Session ids are generated per boot as today; each boot's frames go in a fresh session record. The store is written so continuing an existing session record is cheap. Restart-continuity (persist the logical session identity under `--data-dir`, append to the same record, driver resume of the harness session — "a logical session stays a logical session") is split out to its own backlog ticket, to be done with R3.
- **Latency check: hard assert with headroom.** Measured prompt → first agent.start through the full in-process path (dummy driver, hub, subscription) under `go test -race`: hard-assert the averaged round at the recorded budget (15 ms), with a single-round hard cap at a small multiple (implementer picks 3–5x, records the chosen number in the budget doc) so a loaded CI box cannot flake the gate.

### Plan amendments (record in docs/rewrite-plan.md as part of this slice)
- The plan line "Core forwards normalized event-frame bytes verbatim to sockets and the journal, without parsing or re-encoding them on the hot path" becomes: verbatim byte forwarding stays for the **socket hot path**; the **store** holds parsed normalized frames in pixip's own schema (parsed storage of pixip's own envelope leaks no harness dialect; the no-parse rule's purpose — keeping harness dialects out of core — is preserved).
- The R1 wording "read an existing session read-only (JSONL on Pi)" stays as-is: that is driver-owned harness history paging via the driver, distinct from pixip's canonical store.

### Scope
- New package `internal/store/` (pure Go, no HTTP): SQLite store — schema v1 (schema_version table; sessions and frames tables; typed frame columns per the row-shape decision), sink implementing `hub.Sink` (parse each normalized frame once off the fan-out path and insert typed row + arrival ordinal), replay reader (driver frames with `seq > N`, most-recent-first cap, in order), `synchronous=NORMAL` + WAL pragmas, explicit close.
- Hub wiring: the existing append-sink seam (`hub.Config.Sink`, currently a discard sink in `cmd/pixip`) is replaced by the store sink; replay rides the existing attach path (`Registry.Attach(lastSeenSeq)` currently accepts and ignores it — this slice makes it meaningful).
- Replay mechanics: replay frames stream to the attaching socket **before** any live frames on that connection, bypassing the 256-frame bounded subscriber queue (a long replay must not overflow it), and the fan-out loop must not block on store I/O; live frames for that subscriber are held until replay completes. Delivery order on one connection: attach.ack, [replay.truncated], replay frames (in order), then live frames.
- Store survives restart: rows persist under `--data-dir/pixip.db`; replay via `last_seen_seq` works for the same live session (client reconnect/page reload), not across daemon restarts (per-boot session ids, per the restart decision).
- Latency budget recorded in `docs/architecture/latency-budget.md` seeded from the prototype's `ARCHITECTURE.md` numbers: prompt → harness `agent_start` under 15 ms local; event → wire frame in the same tick. Changing numbers is a deliberate, recorded decision.
- Measured latency check (test) per the grilled decision, plus the canonical round-trip test.

### Acceptance
- After an end-to-end dummy-driver session, the frames table contains exactly the frames delivered to the client, in order, with arrival ordinals strictly increasing and both seq spaces (driver and control) monotonic within their own kind.
- Re-serialized rows are byte-identical to the original frame bytes (canonical round-trip test).
- Attaching with `last_seen_seq = N` delivers exactly the driver frames with `seq > N`, in order, before live frames continue; control frames in the window are not delivered.
- Fresh attach (absent/0) replays the session so far, capped by the configurable limit; when capped, a `replay.truncated` frame with `oldest_seq` precedes the replayed frames.
- Latency check passes against the recorded budget (or the budget is consciously amended with a recorded reason).
- `./scripts/check.sh` passes.

### Edge cases
- A long replay must not overflow the bounded subscriber queue and must not block fan-out for other subscribers (store reads happen off the fan-out loop; live frames for the replaying socket are held until replay completes).
- `last_seen_seq` greater than or equal to the current maximum driver seq yields an empty replay; `replay.truncated` is not emitted.
- Oversized or malformed frames reaching the sink: the sink parses pixip's own envelope; a parse failure is logged and the raw frame is still preserved (insert with type `"unparsed"` or equivalent) so the one-rule — everything on the stream is stored — holds.
- Store open failure at daemon startup is fatal (no silent no-store mode); store append failure mid-stream is logged and the stream continues (durability decision).
- Frames are never deleted or rewritten; append-only (rows only, in this slice).
- Prompt path remains single-writer; no new concurrency on `driver.Process.Send`.

### Tests
- End-to-end dummy-driver session → frames table contents match delivered frames exactly, in order.
- Canonical round-trip: stored rows re-serialize byte-identical to original frame bytes.
- Replay: `last_seen_seq = N` returns exactly driver frames with `seq > N` in order; control frames excluded; replay precedes live frames on the same connection; another subscriber and the fan-out loop are unaffected during a large replay.
- Fresh attach: full replay up to the limit; over the limit → `replay.truncated` with `oldest_seq`, most recent N frames delivered.
- Restart: rows persist across daemon restart (reopen the DB, read back).
- Latency: averaged hard-assert at the budget with single-round headroom cap, full in-process path, dummy driver, under `-race`.
- Schema: `schema_version` stamped; additive column with default behaves as if always present.

### Constraints
- Writes only under `--data-dir`; single DB file; no per-session DB files.
- One approved new dependency only: `modernc.org/sqlite`. No others.
- Append-only rows this slice; projections/rebuilds, session lists, migration machinery, and the rest of R1 are not this slice (migration machinery lands at the stable dogfooding checkpoint per the grilled decision).
- `./scripts/check.sh` gates the slice; the plan amendments are recorded in the same change.
