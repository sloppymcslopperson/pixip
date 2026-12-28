# Latency budget

This is the repo's recorded latency budget, seeded from the prototype's
`ARCHITECTURE.md` numbers. Changing a number here is a deliberate, recorded
decision, not drift.

## Budget

- **Prompt → harness `agent_start`:** under **15 ms** local.
- **Event → wire frame:** emitted in the **same tick** (no extra hub turn or
  queue delay; driver-normalized frame bytes forward verbatim to sockets).
- **Event → DOM paint:** within one `rAF` (client/shell budget, carried from
  the prototype for later UI slices).

The prototype's measured local hub overhead was single-digit milliseconds
(prompt → `agent_start` 6 ms on its test box); Pi cold start and provider
latency are outside this budget.

## Measured check

`TestPromptToAgentStartLatencyBudget` in `internal/store/latency_test.go`
exercises the full in-process path — dummy driver, hub, subscription, with the
SQLite store as sink/replayer — under `go test -race`. It runs warmup rounds
and then 20 measured prompt → first `agent.start` rounds.

Hard assertions with headroom for a loaded CI box:

- averaged round: **≤ 15 ms** (the recorded budget);
- single-round hard cap: **≤ 75 ms** (5× budget; chosen so a scheduling spike
  does not flake the gate).

Local measured example on the development box under `-race`: average ~1.2 ms,
max ~1.8 ms. That is context, not a tightened budget; the gate remains the
15 ms average / 75 ms single-round cap.
