Shell auto-reconnect: on unexpected WebSocket close, the client resubscribes with its last seen driver seq (cumulative ACK) and converges via journal replay, per ticket 30's TCP-inspired ordering and reliability contract.

### Goal
A dropped connection is convergence, not data loss: the page reconnects on its own, replays from `seq > last_seen`, and the stream continues without a manual reload.

### Scope
- Detect unexpected close (not user-initiated) and reconnect with backoff.
- Resubscribe via the attach frame's `last_seen_seq` (ticket 30 reserved the field; ticket 40 wired journal replay, including `replay.truncated` handling).
- Preserve in-order rendering: replayed frames merge with wire order per the contract (order is position, never sorted by seq).
- Status frames reflect reconnecting/reconverged states.

### Acceptance
- Kill the socket mid-turn (or restart the daemon): the page reconnects, replays, and the rendered stream is continuous and in order.
- `./scripts/check.sh` passes.
