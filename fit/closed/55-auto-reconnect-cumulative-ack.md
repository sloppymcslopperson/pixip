---
grilled: true
---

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

### Tests (owner decision: deferred, pseudocode for now)
- Browser-behaviour testing is deferred: the owner is writing a browser-native test library. No JS test harness/tooling in this slice.
- The implementing agent writes a **pseudocode test for each acceptance behaviour** (e.g. "attach, send prompt, force-close socket server-side, expect automatic reconnect with last_seen_seq = last rendered frame's seq, expect replayed frames continue the stream in order with no gaps or duplicates"), recorded alongside the work for formalization later.

### Grilling decisions (owner answers — binding, supersede anything above that conflicts)

- **Backoff policy:** exponential backoff with jitter (start ~0.5s, double each attempt, cap ~15s). After a bounded number of failed attempts (assume 10; implementer may tune if it breaks tests), stop retrying and show a manual "Reconnect" button in the shell.
- **Close-cause rule:** any WebSocket close **not initiated by the page itself** (page unload / explicit disconnect) is "unexpected" and triggers the reconnect cycle. Do not classify by close code — backgrounding and half-open sockets arrive as 1006 or with no event at all.
- **Foreground-resume check (in scope):** on `visibilitychange` → visible, passively verify the socket is actually alive; if closed or half-open (common after Safari/iOS background suspension), run the reconnect cycle. No app-level heartbeat/ping-pong in this slice — that is a later slice if half-opens prove frequent.
- **`replay.truncated` handling:** offer the user a full-reload button (fresh re-attach without `last_seen_seq`, full re-render from journal head). Do not auto-resync silently and do not continue live without telling the user history is incomplete.
- **Scope:** primarily client-side, but server-side tweaks are allowed if implementation reveals gaps in the last_seen_seq replay path from tickets 30/40.
- **Edge cases to cover:** backgrounded-tab resume (timers were suspended; convergence comes from cumulative-ACK replay of missed frames), reconnect during an active turn, rapid repeated disconnects (backoff must not reset to minimum on each close), and duplicate-frame suppression via `last_seen_seq`.

### Test-method decision (owner, supersedes the "pseudocode only / no JS test harness" lines above)
- Browser behaviour tests are written now with **braindead.js** (see ticket 54, braindead-test-harness, which must land first or alongside this slice).
- Each acceptance behaviour gets a real braindead test group. Pseudocode is no longer required.
- Soft gate: run via agent-browser against the dev-server test page; not yet a check.sh gate.
- Dependency: ticket 54 provides the harness, vendored braindead.js (hash-gated), test page, and stylesheet.

### Implementation notes
- `internal/server/web/ws.js`: close-cause rule (only page `close()`/`pagehide` is intentional), cumulative-ACK attach, exponential backoff with 20% jitter (0.5s → 15s cap), 10-attempt limit, 5s stability window before resetting attempt history, foreground-resume reattach (including flipping a pending suspended timer), manual immediate reconnect.
- `internal/server/web/state.js`: tracks highest driver-space `lastSeenSeq` (control-plane seq excluded) and suppresses driver frames at or below it; `replay.truncated` sets a persistent flag until full reload. `resetState` clears model/ACK for full journal-head reload.
- `internal/server/web/shell.js`: extracted shell wiring with actions for prompt, manual Reconnect, and full-history reload; `app.js` mounts it. `render.js` adds reconnecting/failed statuses, manual Reconnect button, and truncated-history banner with `Reload full history`.
- `internal/server/`: connection tracker plus dev-only `POST /tests/kill-ws` (only registered under `--dev-tests`, behind the same Authorize seam) so browser tests can force unexpected closes server-side.
- Braindead tests in `web/tests/tests.js`: cumulative ACK/replay mid-turn continuity + duplicate suppression, backoff/jitter/cap/limit/manual reconnect, rapid-drop escalation, intentional close, foreground resume, replay.truncated full reload, and live iframe shell integration against `/tests/kill-ws`. Soft gate run: `started=9 passed=9 failed=0 empty=0`. `./scripts/check.sh` passed.
