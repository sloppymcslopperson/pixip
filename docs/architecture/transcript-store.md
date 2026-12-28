# Canonical transcript store (SQLite)

Status: owner-grilled decision (ticket 40). pixip's session records are
independent of harness storage dialects: drivers normalize harness output into
pixip frames, and core persists those normalized frames in pixip's own schema.

## Shape

- Single database at `<data-dir>/pixip.db`; tables `schema_version`, `sessions`,
  and `frames`.
- `frames` is append-only, typed columns only: `ordinal INTEGER PRIMARY KEY`
  (the journal's own arrival ordinal / rowid), `session_id`, `seq` (driver's
  per-emitter sequence), `ts`, `type`, `payload`, `extension`. There is no raw
  frame blob column; canonical re-serialization uses pixip's own envelope
  marshaler and is byte-identical to frames produced by it.
- `schema_version` is stamped (`1` from day one). Schema evolution is
  additive-first: later columns must carry defaults so old rows behave as if
  they always had those values. Versioned migration machinery lands at the
  first stable dogfooding checkpoint.
- Durability uses SQLite-native pragmas: WAL journal mode and
  `synchronous=NORMAL`. No hand-rolled fsync policy. Store write errors are
  logged and the stream continues; harness session files remain the resume
  source of truth.

## Append and replay

- The store implements `hub.Sink` and `hub.Replayer`. The hub runs sink writes
  and replay reads on one ordered worker off the fan-out loop, so streaming is
  never blocked by store I/O and replay observes exactly the frames persisted
  before attach.
- Every frame on the session stream is stored, driver and hub control frames
  alike, in arrival order. A frame whose envelope fails to parse is logged and
  preserved as type `unparsed` so the one-rule holds.
- Replay selects driver frames with `seq > last_seen_seq` only (control frames
  are per-connection noise or lifecycle already carried by the fresh
  `attach.ack`; `unparsed` is excluded). Absent/zero `last_seen_seq` means full
  replay. `--replay-limit` (default 200) caps replay to the most recent N
  frames; when capped, the hub emits a targeted `replay.truncated` control
  frame carrying `oldest_seq` before the replayed frames.
- Replay frames bypass the bounded subscriber live queue, stream in order ahead
  of live frames, and live frames for that connection are held until replay
  completes.
- Session ids remain per boot in this slice. Restart-continuity (persisting the
  logical session identity and appending to one record) is tracked separately
  for R3.
