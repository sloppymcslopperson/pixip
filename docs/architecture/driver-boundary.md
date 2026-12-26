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
to subscribed sockets and to the journal. It does not parse or re-encode a frame
in flight, and it does not need to know which harness produced it. "Verbatim on
the hot path" starts at the driver's normalized output, not at the raw harness
dialect.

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

- The canonical journal stores normalized event frame bytes, not harness dialect
  records.
- Projections (messages, tool calls, presentation entries, indexes) are built
  from normalized events and remain rebuildable from the journal.
- Large media lives in the asset store as files; SQLite/journal records store
  metadata and asset refs.
- Because the normalized protocol is harness-agnostic, read-only import/history
  paging from a harness still goes through its driver before entering the
  canonical journal.
