---
grilled: true
---

Build the minimal hub event path: an in-process session registry owning one live driver, a WebSocket client endpoint with the security seams intact from the first bind, and verbatim forwarding of normalized event frames.

### Goal
A client subscribes over WebSocket, sends a prompt, and receives the driver's normalized event frames verbatim — end to end through the hub — proving the verbatim-hot-path carried decision and the loopback/Origin/CSRF posture.

### Ordering and reliability contract (owner decision, binding; deliberately TCP-inspired)
The wire protocol rides on WebSocket, which rides on TCP: within one live connection delivery is already in-order and lossless — that is the transport's guarantee, inherited for free. So per-frame `seq` has no work to do inside a connection; its only job is convergence across connection breaks. The model is TCP's, scaled up one layer. Humans and implementing agents should keep this mapping in mind verbatim:

- **Driver `seq` = TCP sequence space.** One monotonic per-session counter, already implemented in the drivers as `uint64++`.
- **Resubscribe with `last_seen_seq` = cumulative ACK.** "I have everything through N; give me N+1 onward."
- **Journal = retransmit buffer.** On attach with an ACK, the hub replays journal lines from the first frame with `seq > N`. Ticket 40 wires this; the field is reserved in the attach frame now so there is no protocol break later. This slice accepts and ignores it.
- **Slow-socket close = RST-lite.** Closing a slow socket is convergence, not data loss: the client resubscribes with its cumulative ACK and converges via replay.
- **Ping every ~30s = keepalive.** Missed pongs (two intervals) close the socket.
- **Hub status frames = control plane**, with their own small seq space — sideband signaling, never merged into the driver's data sequence space.

Deliberately **not** borrowed (already handled one layer down in TCP): sliding-window negotiation, per-frame ACKs, in-connection retransmission, checksums.

Two rules make the contract hold:
1. **Order is position, not value.** Consumers never sort or merge by `seq` or `ts`. Wire order on a connection and line order in the journal are authoritative. `ts` is per-frame display metadata only.
2. **Nothing but the journal ever owns a global index.** If journal rebuilds need an explicit total order, the journal stamps its own arrival ordinal at append time (noted in ticket 40). No cross-emitter, cross-connection index exists anywhere else.

### Scope
- **Session model:** auto-start at boot. The daemon starts exactly one driver session at startup and owns it until shutdown; no client-facing create API (that is R3). A `--driver` flag selects the bundled driver: `pi` (default) or `dummy`. The hub generates the session id at boot (`crypto/rand`, e.g. `sess-` + 12 hex) and passes it as the driver's `SessionID`.
- **Session end:** no client stop command this slice. The session ends at daemon shutdown or driver death; the hub emits `session.error`/`session.stopped` control frames and does not auto-restart (crash recovery is R3).
- **WebSocket endpoint:** `/ws` (upgrade from the existing HTTP server), implicitly bound to the one session. Bidirectional NDJSON: downstream is normalized event frame bytes **verbatim** (one frame per WS message; no parse/re-encode on the hot path — core only reads envelope boundaries to route); upstream is `protocol.Command` frames; the hub forwards prompt commands to `driver.Process.Send`.
- **Attach handshake:** the client's first WS frame is an attach frame; it accepts an optional `last_seen_seq` (cumulative ACK, ignored this slice). The hub replies with an `attach.ack` control frame carrying the session id and current running state, so the page can render lifecycle.
- **Security seams:** loopback default with explicit non-loopback opt-in warning (already in `cmd/pixip`); Origin check on upgrade — Origin must match the request Host (same-origin), missing or mismatched Origin rejected, so non-browser test/CLI clients set a matching Origin explicitly; auth/CSRF/Origin checks sit behind an explicit documented extension point — "no auth" is a state, never a reason to skip seams.
- **Status frames:** the hub emits normalized `protocol.Event` frames with its own event types (`session.started`, `session.stopped`, `session.error`) and its own monotonic control-plane seq counter.
- **Malformed/invalid client commands:** the hub emits a `command.rejected` normalized frame with a reason; never forwarded to the driver. Everything on the session stream is journaled when the journal exists — one rule, no exceptions.
- **Journal sink:** the registry exposes an append-sink seam fed every forwarded frame in order; `cmd/pixip` wires a discard sink for now; ticket 40 swaps in the real JSONL journal.
- **Slow subscriber:** per-socket bounded queue (256 frames); overflow sends a control status frame and closes that socket. The driver channel, other sockets, and the sink are never blocked.
- **Throwaway browser page:** static assets embedded via `go:embed` under `internal/server/web/` — `index.html`, `app.js`, `app.css`, vendored lit-html single-file ESM under `web/vendor/`. Served at `/{$}`; the current root JSON response is removed (`/healthz` remains the status endpoint). The page attaches to the one session, sends prompts, renders arriving frames as plain text. It is the seed of the basic shell (ticket 50), not a product surface.

### Files
- `internal/hub/` (new package, pure Go, no HTTP): registry — session ownership, fan-out loop (driver channel → sockets + sink), backpressure, status/attach.ack emission, control-plane seq counter.
- `internal/server/`: `ws.go` (upgrade, Origin check, attach/ping loop, upstream command read), `static.go` (embedded assets); `server.go` route updates.
- `internal/server/web/`: `index.html`, `app.js`, `app.css`, `vendor/lit-html.js`.
- `cmd/pixip/main.go`: `--driver` flag, hub wiring, session id generation, discard sink.
- `go.mod`: `coder/websocket`.

### Acceptance
- End-to-end demo in a browser: attach → send prompt → scripted dummy-driver frames arrive on the socket in order, byte-identical to the driver's output.
- WebSocket upgrade rejects missing and non-matching Origin; non-loopback bind still warns.
- Malformed/unknown/oversized client commands yield `command.rejected`; the stream continues.
- Attach with `last_seen_seq` is accepted (ignored) without error; `attach.ack` arrives with session id and state.
- A blocked subscriber is closed once its bounded queue fills; the driver channel, another subscriber, and the sink are unaffected (proven by test).
- An idle WS connection survives well past the `http.Server` read/write timeouts.
- `./scripts/check.sh` passes.

### Edge cases
- `http.Server` read/write timeouts must not kill the WS: verify coder/websocket's connection semantics neutralize deadlines after upgrade; if not, clear the connection deadlines explicitly. Covered by the long-lived-connection test.
- Driver death mid-stream: `session.error` then `session.stopped` to subscribers; sockets stay open (control plane alive); no auto-restart.
- Oversized input: reject prompt payloads over 1 MiB and WS messages beyond a similar bound with `command.rejected`.
- Prompt path is single-writer: no concurrent `driver.Process.Send` calls.

### Tests
- httptest + coder/websocket client against the dummy driver: byte-identical, in-order frame delivery end to end.
- Origin matrix: same-origin allowed; missing and cross-origin rejected.
- `command.rejected` on malformed JSON, unknown command type, oversized payload.
- Blocked-subscriber test: socket closed, remaining subscriber and sink unaffected.
- Long-lived idle connection outlives server timeouts; ping/pong reaping verified.
- Control-plane separation: hub frames carry the control seq space and never disturb driver `seq`.

### Constraints
- Shell work beyond the throwaway page is ticket 50, not this slice.
- `http.Server` timeouts stay explicit; request bodies bounded where relevant.
- WebSocket implementation (owner decision, final): **coder/websocket** (github.com/coder/websocket), ISC-style permissive license, zero transitive deps. Owner approval recorded after a posture review (separate research agent, 2025) found no anti-AI clauses, screening, or sentiment — Coder's strategy is enterprise AI coding infrastructure and the repo ships an AGENTS.md for AI agents. This is the slice's one approved new dependency.
