# Basic shell (ticket 50)

The hub serves one replaceable static client set from `internal/server/web/`
(`go:embed`, no build step, no external fetches): `index.html`, `app.css`,
`app.js`, and small ES modules (`state.js`, `ws.js`, `render.js`, `composer.js`,
`markdown.js`) plus vendored `vendor/lit-html.js` and `vendor/marked.js`.

- `ws.js` opens `/ws`, sends `attach` with `last_seen_seq: 0`, and sends
  `prompt` commands. Reconnection is status display only; reload is manual.
- `state.js` reduces normalized frames in arrival order into an append-only
  stream model: user/assistant messages, per-message thought blocks, tool calls
  keyed by `call_id`, and visible status notices for `session.error`,
  `command.rejected`, `subscriber.overflow`, `replay.truncated`, and driver
  `error` frames. Replayed frames go through the same reducer as live frames.
- `markdown.js` wraps vendored marked with raw HTML escaped and links/images
  restricted to safe targets. Its HTML output is the only string converted to a
  lit-html template result; all other harness text uses lit-html text bindings.
- `render.js` schedules at most one lit-html render per animation frame.
- `composer.js` keeps one always-open prompt form that always sends `prompt`.
- `app.css` is a single phone-first tree with a left session-rail placeholder
  shown at `min-width: 1024px`; the rail text is dummy until R3 lifecycle.

`internal/server/static.go` maps each asset route to its MIME type, and
`TestAssetsHaveNoExternalURLs` scans every served asset for external references
to prove the offline-page acceptance in the Go gate.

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
set viewport to 390x844
assert the session rail is not visible
assert status bar, stream, and composer are usable in one column
set viewport to 1280x800
assert the session rail is visible and contains "sessions will go here :)"
assert the main stream column does not stretch full width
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
