# Hub event path (ticket 30)

The hub owns one live driver session from daemon boot until shutdown. Its
WebSocket endpoint `/ws` is the first client transport over the normalized
protocol, and the hot path forwards driver event-frame bytes verbatim: the hub
only routes frame boundaries and never parses or re-encodes a driver frame in
flight.

## Wire protocol

- `/ws` is WebSocket text messages carrying NDJSON-shaped normalized frames,
  one frame per message. Downstream driver frames are the driver's original
  bytes, unchanged. Hub control-plane frames use the same `protocol.Event`
  envelope (so clients have one frame parser) but the hub's own monotonic
  `seq` space, never merged with the driver's `seq`.
- The first client message is an attach command:
  `{"v":1,"type":"attach","payload":{"last_seen_seq":N}}`. `last_seen_seq` is
  the cumulative ACK of the driver sequence space. The hub answers with a
  targeted `attach.ack` event whose payload carries `session_id` and `state`
  (`running` or `stopped`). Replay follows before live frames: only stored
  driver frames with `seq > N` are delivered, in order; control frames are not
  replayed. Absent or zero `N` means full replay bounded by the daemon
  `--replay-limit` (default 200). When available driver frames exceed the limit,
  the hub emits one targeted `replay.truncated` control frame carrying
  `oldest_seq` (the driver seq of the first replayed frame) before the most
  recent N frames. Replay frames stream ahead of the bounded live queue and
  bypass it; live frames for that connection are held until replay completes.
  Delivery order is `attach.ack`, optional `replay.truncated`, replay frames,
  then live frames.
- Subsequent client messages are `protocol.Command` frames. `prompt`, `steer`,
  and `abort` are forwarded to the driver through a single writer; malformed,
  unknown, empty, or oversized commands are answered with a targeted
  `command.rejected` control frame (with a reason) and are never forwarded.
  Incoming messages are bounded at 1 MiB.
- Hub control event types are `session.started`, `session.stopped`,
  `session.error`, `attach.ack`, `command.rejected`, `subscriber.overflow`, and
  `replay.truncated`. Session lifecycle frames broadcast; rejection, attach
  acknowledgement, replay truncation, and overflow status target the affected
  socket.
  Every frame on the session stream, driver or control, is passed in order to
  the registry's append sink off the fan-out loop. In the daemon the sink and
  replay reader are the SQLite transcript store (`docs/architecture/transcript-store.md`),
  which persists all frames including hub control frames so its orders are the
  stream's authoritative arrival order.

## Ordering and backpressure

Delivery order within one live connection is WebSocket/TCP order; `seq` exists
only for convergence across connection breaks (cumulative ACK on resubscribe,
canonical store as retransmit source, slow-socket close as RST-lite). The hub
never sorts by `seq` or `ts`.

Each subscriber has a bounded 256-frame live queue. The fan-out loop enqueues
non-blocking; on overflow it removes that subscriber, emits a targeted
`subscriber.overflow` control frame (also sent to the sink), and the server
best-effort writes that frame then closes only that socket. The driver
channel, other subscribers, and the sink are never blocked. Replay frames do
not count against the live bound, and store reads/writes happen on a dedicated
ordered worker off the fan-out loop.

WebSocket keepalive pings every 30 seconds and closes the connection after a
missed pong (two intervals). Server-side read/write timeouts are cleared on
the hijacked connection before coder/websocket takes ownership.

## Security seams

- Loopback bind remains the default; non-loopback still warns at startup.
- Every `/ws` upgrade requires an `Origin` header whose host equals the request
  `Host`. Missing, malformed, and cross-origin values are rejected with 403
  before upgrade. Browser clients are same-origin automatically; CLI/test
  clients must set a matching `Origin`.
- `server.Config.Authorize` is the explicit extension point for user-supplied
  authentication/CSRF checks. It runs before all routes, including `/ws`, and
  returns an error to reject with 403. Nil means the current open/no-auth
  state; Origin checking is still enforced.

## Static page

`internal/server/web/` is embedded with `go:embed` and served at `/{$}` plus
`/app.js`, `/app.css`, and `/vendor/lit-html.js` (vendored lit-html 3.3.3 ESM,
no build step or network fetch). It attaches, sends prompts, and renders raw
arriving frames as plain text, seeded as the throwaway reference page for the
later shell slice.
