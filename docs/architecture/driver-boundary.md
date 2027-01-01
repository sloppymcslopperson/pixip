# Driver ↔ core boundary

Status: architectural decision, owner-directed 2026-12-26. Refines the
"verbatim hot path" carried decision in `docs/rewrite-plan.md`.

## Decision

There are two protocols, with the harness driver as the only adapter between
them:

```
client  ◄── pixip protocol ──►  core  ◄── normalized pixip frames ──►  driver  ◄── harness dialect ──►  harness child
```

1. **Harness dialect** — private to the driver and its harness child (Pi RPC
   JSONL today, another format for a future harness). The core, journal,
   plugins, and clients never parse or depend on it.
2. **Pixip normalized protocol** — the stable contract between drivers, core,
   storage/journal, and clients. Drivers translate harness output into
   normalized event frames and pixip commands into harness requests.

The hub forwards the **driver's already-normalized event frame bytes** verbatim
to subscribed sockets. It does not parse or re-encode a frame in flight, and it
does not need to know which harness produced it. "Verbatim on the hot path"
starts at the driver's normalized output, not at the raw harness dialect. The
canonical store parses pixip's own normalized envelope off the fan-out path into
typed rows; storing pixip's own schema leaks no harness dialect.

## Driver responsibilities

Drivers are trusted plugins and the only plugins allowed on the hot event path.
A driver owns:

- spawning/supervising the real harness child under `--data-dir` isolation;
- version/capability probing and reporting normalized capabilities;
- translating commands both ways: prompt, steer, queue, abort, model/thinking,
  compact, slash commands, pending-UI responses, fork/resume/export, etc.;
- translating harness events into normalized events, including streaming text
  and thoughts, tool calls/results, status/turn boundaries, errors, and pending
  UI requests;
- bridging harness extension dialogs into pixip pending-UI requests/responses so
  existing harness extensions keep working untouched;
- extracting harness-embedded media into the core asset service and emitting
  asset refs in normalized events instead of duplicating large base64 payloads;
- native session files, resume tokens, and history paging — core stores any
  driver-private resume metadata as an opaque value and only the driver
  interprets it.

All Pi/Pi-Bolt dialect differences live in the one bundled Pi driver. Another
harness is another driver, not a core branch. A small mock driver exists for
tests.

The bundled Pi driver can additionally be **seeded with a scripted dummy
model** — a fake model backend whose responses are defined by test code — so
the full real-driver path (dialect normalization, framing, supervision,
resume) is exercised without a live harness model. The two test substrates
complement each other: the standalone dummy driver proves the core↔driver
plumbing and the normalized protocol contract, while the seeded Pi driver
proves the Pi driver itself.

## Normalized protocol shape

The concrete wire schema is chosen by the slice that introduces it, but the
contract must preserve:

- a versioned envelope with session/sequence/timestamp and event kind;
- normalized event types for core/UI needs (text/thought deltas, tool events,
  turn/lifecycle status, pending UI, asset refs, errors);
- normalized commands with request/response correlation for pending UI and
  other round trips;
- an opaque extension/custom payload field for harness-specific features with
  no normalized mapping, forwarded and stored without core understanding it;
- capability negotiation so clients/UI gate affordances rather than assuming a
  harness supports them.

Unknown event kinds and unknown payload fields must be preserved, not dropped.
The protocol is allowed to evolve; change it deliberately and record it.

## Transport and latency

Driver ↔ core transport may be stdio framing for a sidecar driver or an
in-process channel for the bundled driver. Core only needs frame/session
boundaries to route bytes; it does not decode payloads on the hot path.

The existing latency targets still apply (prompt → harness `agent_start` under
15 ms local; event → wire frame in the same tick; event → paint within one
rAF). Record the measured cost of the driver hop once R0 exists; a local
pipe/channel translation step should stay well under the budget, but it is
measured, not assumed. If a harness dialect needs to bypass normalization for a
special case, that is a deliberate protocol change with a recorded reason.

## Storage consequences

- The canonical store is a single SQLite database at `<data-dir>/pixip.db`
  holding parsed, typed rows of normalized frames (no harness dialect records).
- Projections (messages, tool calls, presentation entries, indexes) are built
  from normalized events and remain rebuildable from the canonical store.
- Large media lives in the asset store as files; SQLite/store records store
  metadata and asset refs.
- Because the normalized protocol is harness-agnostic, read-only import/history
  paging from a harness still goes through its driver before entering the
  canonical store. That driver-owned history paging is distinct from pixip's own
  canonical store replay.


## Pi driver mapping and protocol v0 additions (ticket 20)

The bundled Pi driver lives in `internal/driver/pi` and implements the
in-process `driver.Process` seam while spawning the real `pi --mode rpc` child
itself. The harness binary is resolved from an explicit `--pi-binary`
value (driver `Config.Binary`) or PATH lookup preferring `pi-bolt` (the
dogfood harness) over plain `pi`, then probed with `--version`; the minimum
accepted harness version is `1.10.0` (the Pi line Pi-Bolt builds on).

Pi's dialect is normalized as follows:

- A successful `prompt` response synthesizes the normalized user-message echo
  (`u-<turn>`) before Pi's `agent_start`, so normalized turn framing does not
  depend on Pi's ordering of user-message events. Pi's matching user message is
  suppressed; later user messages (for example from `steer`) are normalized
  normally.
- `agent_start` maps to `agent.start`; `agent_settled` is the sole source of
  normalized `agent.end` (`completed`, `aborted`, or `error`). Intermediate
  `agent_end`, `turn_start`, and `turn_end` events are not surfaced.
- Assistant `message_start`/`message_end`, `message_update` text/thinking
  deltas, and `tool_execution_start`/`tool_execution_end` map to the corresponding
  normalized events. Tool updates and other unmapped Pi event kinds are emitted
  as raw normalized events with their original Pi `type` and complete record as
  the payload.
- Normalized commands `prompt`, `steer`, and `abort` translate to Pi's `prompt`,
  `steer`, and `abort` commands with correlated request ids.
- Protocol v0 adds `abort` and `steer` command constants/payloads and an optional
  opaque `extension` field on `Event`. The Pi driver populates `extension` with
  the original Pi record on every translated event, preserving unknown fields
  and harness-specific data across the normalized contract.

## Model and thinking state (ticket 68)

"Which model and thinking level is running" is harness-universal state, so it
is first-class normalized protocol state rather than Pi dialect:

- Event `model.change` carries `{provider, model, label}`. `label` is optional
  and omitted when empty.
- Event `thinking.change` carries `{level}`.
- Planned for R4 (recorded here, not implemented in ticket 68): command
  `model.set` maps to Pi's `set_model` and is advertised as a `model`
  capability in `session.ready`.

Pi dialect mapping:

- Live path: after emitting `session.ready`, the Pi driver sends one
  `get_state` RPC command. A successful response emits `model.change` when
  `data.model` is present (`provider` from the model's provider, `model` from
  its id, `label` from its optional label) and then `thinking.change` when
  `data.thinkingLevel` is present. A `get_state` failure emits one non-fatal
  `error` event and the session continues. The response's `sessionFile` is
  stored on the Process and exposed through the Go accessor
  `SessionFile() string` (empty before `get_state` answers); this is not a
  protocol frame. The original Pi response record is preserved in `extension`
  on emitted frames.
- History path: `model_change` session records emit `model.change` with
  `provider` and `model` from `provider`/`modelId`; `thinking_level_change`
  records emit `thinking.change` with `level` from `thinkingLevel`. This
  deliberately replaces the raw passthrough mapping from closed ticket 70 for
  these two record kinds; every emitted frame still carries the original record
  in `extension`.

## Read-only attach and history paging (ticket 71)

Read-only sessions are **stateless replays** (owner decision, Option A): every
attach re-reads the newest history window from the session file through the
driver's ticket-70 reader (`HistorySource` seam in the hub, wired in
`cmd/pixip` to `pi.ReadSessionMeta`/`pi.ReadHistoryPage`). Reconnect is a
fresh repaint, and "load older" requests older windows by cursor. Imported
frames are **not journaled** in v0; read-only history paging is served from the
driver on every attach, distinct from pixip's canonical-store replay. Durable
import with exactly-once semantics and watermarks remains the recorded future
requirement in `fit/backlog/62-readonly-import-durable.md`.

Protocol v0 additions:

- `attach` payload gains optional `session` (a session-file basename under
  `<data-dir>/pi-sessions/`). Absent or empty keeps the live-session attach
  unchanged. The hub rejects non-basenames (separators, `.`/`..`, empty after
  trim) before any filesystem use, reads metadata, refuses an exact resolved
  path match against the live driver's `Process.SessionFile()` (via
  `Config.LiveFile`; an empty value skips the check and the accepted race is
  owned by R3's session lease), and serves the newest window. The logical
  session id is the file's session uuid (`meta.ID`), passed to the reader and
  carried in `attach.ack`.
- `attach.ack` for read-only sessions carries `state: "readonly"`.
- Client command `history.before` with payload `{session, cursor}` requests the
  next older window for the attached read-only session; non-read-only
  subscriptions are rejected with `command.rejected`.
- Targeted control event `history.window` with payload `{cursor, has_more}`
  (plus optional `warnings`, omitted when empty) is emitted after each served
  read-only window; `cursor` is the next cursor to request older history and
  reader `warnings` are non-fatal notes surfaced by the shell as notices.
- Refused read-only attaches send a targeted `command.rejected` explanatory
  frame and close; the shell treats it as terminal instead of reconnecting.
  Read-only frames and rejections are not passed to the canonical store sink.

## Session enumeration and `GET /sessions` (ticket 72)

Native session discovery is driver-owned: `pi.ListSessions` reads the native
session directory, filters to regular `.jsonl` session files whose header
probes cleanly, skips unreadable/corrupt files and non-session files, sorts by
mtime newest-first, and caps at 100. Each typed entry carries the file basename
(`File`), session id (`ID`), short label from the history metadata probe
(`Label`), mtime, and size. Core reaches it through the hub's `SessionLister`
seam (wired in `cmd/pixip` to the Pi driver, mirroring `HistorySource`) and
never parses session files; the hub excludes the currently live session's own
file so it is not listed as a separate read-only entry.

`GET /sessions` returns `{sessions: [{session, id, label, mtime, size}]}` with
an empty non-nil list when the session dir is empty or absent. It goes through
the existing `Authorize` seam like every other route. The shell keeps two
independent screens in the DOM at all times and records the active one as a
CSS-selectable attribute (`data-active-screen`) on the shell root; `app.css`
media queries own visibility and responsive layout from there. Activation is
URL-driven: no query param is the live session screen, `?session=<basename>`
is the read-only session screen, and `?screen=sessions` is the flat,
phone-first sessions list screen (label/id plus relative time). The session
screen links to `/?screen=sessions`; the sessions screen links back to `/` and
each row links to `/?session=<basename>` for the ticket-71 read-only attach.
The list screen fetches `/sessions` on start and repaints on refetch.
