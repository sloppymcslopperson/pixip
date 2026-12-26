---
grilled: true
---

Steering queue doesn’t properly empty in shell when it empties in actuality. When the x is pressed in this case a toast informs the user that the queue was already empty. The queue display should reflect the current actual state of the steering queue.

### Decisions

- **Queue ownership (grilled 2026-11-24):** the hub owns the authoritative latest queue per live session. It records each complete `queue_update` and clears the record on `clear_queue`. The client is a renderer with a paint-only per-session cache; every attach/resume is corrected by a hub replay.
- **Wire:** add an additive `queue_state` frame (`{ t: "queue_state", steering, followUp }`). Keep the existing `queue` frame as the `clear_queue` answer, so restoring cleared texts into the composer keeps its meaning. No `WIRE_VERSION` bump because nothing existing changes shape.
- **Replay path:** the server sends `queue_state` on every session attach and park/resume, after the snapshot and before the footer. This is the seam A2 (`persist/00-persist-queued-messages`) extends, not a second queue path.
- **Empty X:** an empty `clear_queue` answer clears the local chips immediately and shows no “queue already empty” toast. A non-empty answer keeps today’s behavior (texts restored into the composer unsent, “restored N queued messages” toast).
- **Empty updates:** an empty `queue_update` also removes the hub’s cached queue, so a stale chip set cannot survive a drain.
- **Memory only in A1:** the hub cache lives in the live session. Disk persistence is A2’s scope and must build on this cache.
- **Verification:** hub replay after a drain with no subscriber, clear answer clearing the cache, client silent empty-clear, plus browser check at 390x844 and 1280x900.

### Scope

- `src/hub.ts` / `src/hubLive.ts`: per-session queue cache on `LiveSession`, updated in the `onRecord` switch, cleared by `clearQueue`.
- `src/hubControl.ts`: `clearQueue` clears the cache after Pi answers.
- `src/server.ts`: replay the cached queue on attach/resume via the new frame.
- `src/wire.ts`: `frameQueueState`.
- `src/client/frames.js`, `src/client/transcript.js`, `src/client/sessionEffects.js` as needed: apply `queue_state`; empty clear clears chips silently.
- `test/`: hub replay, clear-cache, and pure client behavior. `test/fixtures/fake-pi.mjs` if a drain needs modelling.

### Acceptance

- Steering messages drain in Pi while the browser is parked or briefly disconnected: on return the chips disappear and the X does not report a phantom non-empty queue.
- Pressing X with no actual queue clears the chips silently.
- A hub reload that keeps the same child does not invent a queue (A2 owns persistence across restart).
- Existing clear-and-restore behavior for a real non-empty queue is unchanged.
- Full `npm run check` plus the browser pass above.

### Edge cases

- Several `queue_update` frames while nobody is subscribed: the last complete one wins.
- Clear answer racing the empty `queue_update` Pi emits: both converge to empty; no duplicate restore.
- Stopped/error session: no live cache, so the client resets to empty on open.
- Background/parked socket frames must not touch the active DOM; resume replay is the correction.

### Result

- Hub caches the latest text-only `queue_update` on each live session and clears it on `clear_queue`; `queueFrames` always returns one authoritative `queue_state` frame, replayed after the snapshot on every attach/resume.
- Client applies `queue_state` to the chips and the parked-session cache; an empty clear answer now clears chips silently (no “queue already empty” toast).
- New test in `test/park-resume.test.ts` steers, parks, drains via `hub.clearQueue` with no subscriber, resumes, and asserts the replayed frame is empty plus the hub cache tracks steer/clear.

### Verification

- `npm run check` green (static gates, all 530 tests, workspaces). `check:browser` skipped because `PIXIP_CHROME` is unset; the manual browser pass below is the evidence.
- Manual daemon: `node bin/pixip.ts --data-dir ./tmp/lane --port 0 --use-system-pi --pi test/fixtures/fake-pi.mjs` with `FAKE_PI_IS_STREAMING=1`, session `queue-lane`.
- Agent-browser at 390x844: sent `"change direction"` while busy, saw the `1 QUEUED` chip; parked to the dashboard, cleared the queue from a one-off websocket client, returned, and the chips were gone. `document.documentElement.scrollWidth <= innerWidth` held at both 390x844 and 1280x900.

### Files

- `src/hub.ts`, `src/hubLive.ts`, `src/hubControl.ts`, `src/hubSession.ts`, `src/hubStore.ts`, `src/server.ts`, `src/wire.ts`: hub-owned queue cache and `queue_state` replay.
- `src/client/frames.js`: apply `queue_state` on the active route and parked cache.
- `src/client/menu.js`: the empty `clear_queue` answer clears chips silently, per the Empty X decision; non-empty clears keep the restore-to-composer toast.
- `test/park-resume.test.ts`, `ARCHITECTURE.md`.
