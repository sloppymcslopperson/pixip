---
project: pixip
grilled: true
---

Attaching to a session while a tool is running shows no running-tool card, because the snapshot carries no in-flight tool and the original `tool_execution_start` predates the socket. Replay unresolved tool starts on attach/resume so the current call (name, args, live output) is visible instead of a silent busy transcript.

### Symptoms

Switching into the worktree session while its `bash` ran `npm run check` (~6 min) showed nothing happening: no tool card, no output, just a busy session. It looked hung even though tests were running.

### Root cause

- Live: `tool_execution_start` creates the card (`src/client/transcript.js`), and `tool_execution_update`/`tool_execution_end` fill it in.
- Attach/resume: the snapshot only paints completed JSONL entries; `htmlOf` renders assistant messages with `includeTools=false`, and a running call is not yet an entry. The hub only buffers events from subscription time (`src/server.ts` attach), so a start that happened before the attach is not replayed.
- The later `tool_execution_end` finds no card in `state.tools` and is dropped, so even the result does not appear until a new snapshot/delta lands.

### Scope

- Show the currently running tool(s) after attach, park/resume, reconnect and daemon reattach for a live session.
- Prefer the server seam: remember unresolved `tool_execution_start` raw frames per `LiveSession` and replay them after the snapshot, with the live subscription already in place. Keep frames verbatim (no parse/re-encode), no wire-version change.
- Alternative to grill: derive running calls client-side from the last assistant `toolCall` entries with no matching `toolResult` — acceptable only if it cannot duplicate cards.
- Handle multiple simultaneous tools, tools that end during the attach, and stopped sessions (no phantom "running" card once no child is live).
- Keep `09-background-session-state`'s deliberate muting of busy parked sessions: this is about the active view after waking/attaching.

### Acceptance

- Attaching mid-`bash` shows the tool card with its name and summarized args on the first paint, then streams partial output and the final result.
- `tool_execution_end` for a replayed card updates that card instead of being dropped.
- No duplicate card for the same `toolCallId`, whether the attach races the start, the result or the `end`.
- A stopped/idle session never shows a card for a tool that is no longer running.
- Existing live tool rendering is unchanged when the client is already attached before the start.

### Tests

- Hub test with a fake backend: emit `tool_execution_start` with no `end`, attach a second client, assert the raw start frame is replayed once before/with the snapshot; then emit `end` and assert the card-updating frame is delivered.
- Race tests: start during attach, end during attach, result already covered by the snapshot.
- Pure/browser check for the rendering path (390 and 1280) with a running tool card.
- `npm run check` green.

### Constraints

- Do not change the wire protocol shape or bump `WIRE_VERSION`; replay existing frame types.
- Keep the Rust-port boundary: a small per-session map of unresolved tool frames is fine, re-encoding is not.
- No client bundler/build step; keep `render.js` pure where possible.
- Event -> frame stays in the same tick; replay is bounded by the number of concurrently running tools.
- Do not touch provider latency or the model path.

### Related

- `closed/05-park-live-sockets` (parked sockets, no handshake), `open/09-background-session-state` (busy sessions stay muted while parked; explicitly prefers the resume delta), `closed/05-stale-pi-session-env`.

### Decisions

- **Server seam, starts only.** Each `LiveSession` keeps `runningTools: Map<toolCallId, rawStartFrame>` in start order. `onRecord` fills it on `tool_execution_start` and deletes on `tool_execution_end`; `agent_start` and `agent_settled` clear it so an aborted turn cannot leave a phantom card. `hub.toolFrames(id)` returns the original frame strings, bounded by concurrently running tools.
- **Replay point.** `src/server.ts` `attach()` sends the unresolved frames after the first snapshot frame and before the buffered delta flush, on attempt 0 only. After the snapshot because `renderSnapshot` repaints the log; before the buffer so a buffered `tool_execution_update`/`end` lands on the replayed card instead of being dropped. Park/resume and reconnect use the same function, so they inherit it.
- **No partial-output cache.** Only starts are replayed (the ticket's preferred seam). The latest partial output is not retained server-side; the next `tool_execution_update` fills it. This keeps "tool output is forwarded once, not retained" true.
- **Client guard.** `transcript.js` keeps one card per `toolCallId`: a `tool_execution_start` whose id already has a card only refreshes `data-name`, which covers a start that replays while the same start sits in the attach buffer. A `tool_execution_end` with no card paints the finished card from the end frame (args from the assistant `toolCall` in the window), which covers a call that ended inside the attach window after the hub dropped its start.
- **Wire unchanged.** Replay reuses the existing `event` frame with Pi's verbatim record; no `WIRE_VERSION` bump and no new frame type. C4 (`09-background-session-state`) follows in the same attach block.
- **Docs/tests.** `ARCHITECTURE.md` gets one paragraph next to the two-step paint; `test/tool-attach.test.ts` is the fake-backend hub test (start, late attach, exactly one start frame after the snapshot, then end delivered) plus a state test for concurrent calls and settling. Browser evidence at 390 and 1280 in the close report.

### Verification

- `npm run check` green with `PIXIP_CHROME` set (596 tests, 0 fail; `check:static` green; `check:browser` 2 viewports; all 5 workspaces green). The static gate and tests were re-run after prettier.
- `test/tool-attach.test.ts`: fake backend enters `bash` on a prompt with no `end`; a late socket gets exactly one `tool_execution_start` after its `snapshot`, then the `end` for the same `toolCallId` is delivered and the hub cache empties. Second test covers two concurrent calls (one frame each, start order), `end`/`agent_settled`/`agent_start` clearing, and a stopped session replaying nothing.
- `tools/browser-check.mjs` `runToolAttachFlow` at 390x844 and 1280x900: starts a tool via the harness record path while the page is on the dashboard, opens the session (a real attach), asserts exactly one card with `bash` + `npm run check`, injects a duplicate start and asserts no second card, then injects the end and asserts the same card updates to the result. No horizontal overflow in either viewport.
- Manual browser pass against a local daemon (`node bin/pixip.ts --use-system-pi --pi test/fixtures/fake-pi.mjs --data-dir ./tmp/lane --port 0`): prompt emitted a `tool_execution_start`; leaving to the dashboard and reopening the session painted the running card from the replay; the delayed end updated it; a second same-id start added no card. `document.documentElement.scrollWidth <= innerWidth` at both 390 and 1280.
