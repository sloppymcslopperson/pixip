# Basic shell (ticket 50)

The hub serves one replaceable static client set from `internal/server/web/`
(`go:embed`, no build step, no external fetches): `index.html`, `app.css`,
`app.js`, and small ES modules (`state.js`, `ws.js`, `render.js`, `composer.js`,
`markdown.js`) plus vendored `vendor/lit-html.js` and `vendor/marked.js`.

- `ws.js` opens `/ws`, sends `attach` with the cumulative ACK
  `last_seen_seq` (0 on first connect), and sends `prompt` commands. Any
  WebSocket close not initiated by the page triggers auto-reconnect with
  exponential backoff and jitter (base ~0.5s, cap ~15s). After 10 failed
  attempts it stops and surfaces a manual `Reconnect` action. A connection must
  stay attached for a stability window before backoff history resets, so rapid
  repeated drops keep escalating. On `visibilitychange` to visible, the shell
  re-verifies by reattaching with the cumulative ACK (covering half-open
  sockets after background suspension) and runs any pending reconnect
  immediately. Page unload (`pagehide`) and explicit `close()` are intentional
  and never reconnect.
- `state.js` reduces normalized frames in arrival order into an append-only
  stream model: user/assistant messages, per-message thought blocks, tool calls
  keyed by `call_id`, and visible status notices for `session.error`,
  `command.rejected`, `subscriber.overflow`, `replay.truncated`, and driver
  `error` frames. Replayed frames go through the same reducer as live frames.
  It tracks the highest driver-space seq (`lastSeenSeq`) as the cumulative ACK
  and suppresses driver frames whose `seq <= lastSeenSeq`; hub control-plane
  frames have their own seq space and never affect the ACK. `replay.truncated`
  sets a visible warning and offers a `Reload full history` button that resets
  local state and reattaches with `last_seen_seq: 0` for a full journal-head
  replay; it never auto-resyncs silently. It reads `session.ready` capabilities
  (array of strings) into a general capability→affordance map; unknown
  capabilities are ignored and `steer` currently unlocks the mid-turn steer
  affordance.
- `shell.js` wires state, renderer, and connection actions together (prompt,
  steer, manual reconnect, full reload), with `app.js` mounting it on `#app`.
- `markdown.js` wraps vendored marked with raw HTML escaped and links/images
  restricted to safe targets. Its HTML output is the only string converted to a
  lit-html template result; all other harness text uses lit-html text bindings.
- `render.js` schedules at most one lit-html render per animation frame.
- `composer.js` keeps one always-open, always-editable prompt form. Between
  turns send always sends `prompt`. Mid-turn, when the capability map unlocks
  steering it sends `steer`; otherwise the send button is disabled for the
  turn and input cannot be sent (there is no mid-turn `prompt` fallback). A
  subtle placeholder hint reflects whether steering is available and why send
  is disabled while a non-steer driver is busy. No capability panel is shown.
- `app.css` is a single phone-first tree. The shell keeps two independent
  screens in the DOM at all times: the session screen (live or read-only) and
  the sessions screen populated from `GET /sessions` (ticket 72). The shell
  root carries `data-active-screen="session"|"sessions"`; `app.css` owns
  visibility and responsive layout from that attribute via media queries, so
  resizing reflows through CSS alone with no JS resize handler or re-render.
  Activation uses no query param for live, `?session=<file>` for read-only,
  and `?screen=sessions` for the flat list screen. Each screen carries a
  navigation link to the other; the list stays flat/unstyled until R2/R3 add
  grouping and lifecycle actions. The currently live session's own file is
  listed too, marked `live` in `GET /sessions`; its row links to the live
  session screen instead of a read-only attach, which the hub refuses for
  that file.

`internal/server/static.go` maps each asset route to its MIME type (including
`/shell.js`), and
`TestAssetsHaveNoExternalURLs` scans every served asset for external references
to prove the offline-page acceptance in the Go gate.

## Capability-gating browser tests (braindead.js)

`web/tests/tests.js` has real browser test groups for both branches:

- steer advertised (`session.ready` capabilities include `steer`): mid-turn
  composer input sends wire command type `steer` and the steered turn renders;
- steer omitted: mid-turn send button is disabled, input stays editable, no
  `prompt` or `steer` leaves the client, and between-turn sends still use
  `prompt` and render normally.

The bundled Pi driver advertises `steer` and its mid-run translation is covered by
the real-Pi driver integration test; the dummy driver exposes
capabilities as a session-create parameter.

## Pseudocode tests (deferred to the owner's browser test library)

These record the intended browser behaviours without adding a JS test harness
in this slice.

### Attach, prompt, ordered stream

```
open hub URL against dummy driver
wait until connection status is "attached"
assert session id is shown and state is "running"
fill composer with "hi" and submit
wait for a completed assistant turn
assert stream contains, in this order:
  user message "hi"
  collapsed thinking block (summary "thinking", expanded=false)
  assistant message "You said: hi" with rendered markdown
  one collapsed tool line containing name "dummy.echo" and title/summary
  assistant message "Dummy turn complete."
assert thought block has no open attribute by default
expand tool line; assert it shows result "received 2 characters"
```

### Journal replay matches live rendering

```
in a session with history, capture the stream's visible order/content
reload the page (attach sends last_seen_seq: 0)
wait for attach and replay to finish
assert the replayed stream text and item order equal the captured stream
assert replayed thought blocks are collapsed and tool lines are collapsed
assert no seq sorting changed arrival order
```

### Offline, local assets only

```
load page with network requests recorded and external network blocked
assert document text includes "attached" (pipeline still works)
assert every requested URL has the hub origin
assert no request targets another host
# Go gate also runs TestAssetsHaveNoExternalURLs over all served assets
```

### Markdown safety

```
send prompt containing raw HTML <img src=x onerror=...> and
  [bad](javascript:alert(1))
assert no img element is created in the stream
assert the raw HTML appears as literal text
assert the unsafe link appears as label text with no javascript href
assert a normal **bold** markdown response renders a <strong> element
```

### Phone and wide layouts, one markup tree

```
with no query param:
assert the shell root has data-active-screen="session"
assert both screens are in the DOM and only the session screen is visible
assert status bar, stream, and composer are usable in one column on phone
open /?screen=sessions:
assert the shell root has data-active-screen="sessions"
assert only the sessions screen is visible and it has a back link to /
open /?session=<file>:
assert the shell root has data-active-screen="session"
assert only the read-only session screen is visible
```

### Notices keep stream and composer usable

```
trigger a command.rejected frame (e.g. submit prompt > 1 MiB)
assert a visible notice contains "Command rejected" and the reason
assert composer can still submit a subsequent normal prompt
emit session.error / subscriber.overflow / replay.truncated frames
assert each renders a visible notice or status without clearing the stream
```

### Real Pi end to end

```
start daemon with --driver pi and the local real pi binary
open page, wait for attached, send "hi real pi" against scripted model
assert thinking block is collapsed and before the assistant answer
assert assistant markdown answer renders ("Hello from real pi")
```

### One render per animation frame

```
receive several text.delta frames in separate WebSocket macrotasks
instrument requestAnimationFrame callback / render invocation
assert state accumulates all deltas and only one scheduled render runs in
  that frame (event -> paint within one rAF)
```
