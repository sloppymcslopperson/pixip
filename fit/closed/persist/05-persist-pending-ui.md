---
project: pixip
grilled: true
---

An unanswered select, confirm, input, editor, or panel request is kept only in hub memory, so a hard restart loses the question even though the agent is still waiting. Write every unanswered request to disk when it arrives and turn it into the existing re-ask card after a restart.

### Current behavior

- `live.pendingUi` is an in-memory map and is cleared on child exit.
- Only a timed-out request is written under `<data-dir>/pending-ui/`; a live request has no recovery record.

### Scope

- Persist a record as soon as a blocking UI request arrives, using the existing pending-ui record shape and atomic temp+rename writes.
- Remove the record when the request is answered, cancelled, or otherwise resolved.
- On attach, show a re-ask card when the request is no longer live in the child; never double-show a request that the live child still holds.
- Keep the existing timeout, more-time, and re-ask flow working unchanged.

### Acceptance

- Force a restart with a pending confirm: after reattach the user sees the re-ask card and can answer it.
- Answering or cancelling removes the persisted record.
- A still-live request is not duplicated by the recovered record.
- Tests cover write-on-arrival, answer removal, restart recovery, and the timed-out path.

### Files

`src/pendingReask.ts`, `src/hubLive.ts`, `src/hubSession.ts`, `src/client/surface.js`, `test/`.

### Edge cases

- Several pending requests preserve their original order.
- Preserve an unsent A2UI draft with the record.
- A crash during the write must not leave a partial JSON file.
- An answered or cancelled request must never come back as a re-ask.

### Decisions

- **Record lifetime.** The existing `pending-ui/<logical-id>.json` array stays the one store; `PendingUiRecord` gains a `state` discriminator (`live` | `timedOut`, missing = `timedOut` for records already on disk). Arrival writes a `live` record with `startedAt`; the timeout path rewrites the same id as `timedOut` with `timedOutAt`/`timeoutMs`/`attached`. Upserts replace in place so several requests keep arrival order.
- **Stop/exit keeps the record** (owner decision). A user stop, a child exit, a crash and a hub restart all leave the record on disk; only an answer, a cancel, a re-ask, a dismiss, an agent NO, or session archive/delete removes it. `clearPendingUi` therefore only clears memory.
- **Answered never resurrects.** `uiResponse` awaits the record removal before sending `extension_ui_response`, and a per-session `resolvedUi` set makes a late timeout callback skip its write/broadcast. Removal is serialized on the same `pendingWrites` map as the arrival write.
- **Attach filter.** `pendingReasks` returns only records whose id is not in the live `pendingUi` map; a still-live request keeps coming from the existing subscriber replay, so the recovered record can never duplicate it. A recovered `live` record is offered as the existing re-ask card.
- **Distinct recovered copy** (owner decision). The re-ask card keeps re-ask/dismiss, but a `live` record reads "was still waiting for an answer when pixip restarted" instead of the timed-out wording.
- **Draft sync in both directions** (owner decision). The client sends `{t:"ui_draft", id, draft}` (debounced) while a panel is being edited; the hub keeps it on the live request and on the persisted record. On recovery the card carries `draft`, and the existing `pendingReaskDraft`/`setPanelDraft` path seeds the re-issued panel.
- **Crash-safe writes.** The existing temp file + `rename` in `writeRecords` is reused; arrival writes are fire-and-forget on the event path (no extra latency) and removal is the only awaited write.

### Verification

- `npm run check`: green (4 static gates, 633 node tests, workspace typecheck/lint/test; `check:browser` skipped, `PIXIP_CHROME` unset).
- Browser pass against `node bin/pixip.ts --data-dir ./tmp/lane --port 8139 --use-system-pi --pi ./test/fixtures/fake-pi.mjs`: prompt produced a live confirm, record on disk was `state: "live"`; after killing and relaunching the daemon the reopened session showed "Deploy? was still waiting for an answer when pixip restarted" with re-ask/dismiss, and both dismiss and a direct answer removed the record file. `document.documentElement.scrollWidth` was 390/390 and 1280/1280.
