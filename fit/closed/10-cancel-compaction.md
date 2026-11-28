---
grilled: true
project: pixip
---

A running compaction cannot be cancelled from pixip, because no client control sends the existing `abort` frame. Add a cancel control to the compaction status block.

### Decisions

- Cancelling a manual idle compaction stops it and returns the user to the unchanged transcript, as though `/compact` was never called.
- Cancelling a threshold/overflow compaction also aborts the running turn (Pi has no compaction-only RPC verb); the control must say so explicitly.
- Keep the header Stop semantics unchanged; cancellation belongs on the compaction status block.
- Affordance (owner, grill): an inline text button in the same status row, not a whole-row tap and not a separate button below it. Narrow screens wrap the row rather than widen the page.
- Confirm (owner, grill): one tap for manual; threshold/overflow shows a second step (`stop turn` / `keep compacting`) because that tap also ends the running turn.
- After the tap the row says `cancelling compaction…` and drops the control until Pi's `compaction_end` (`aborted: true`) arrives; only that event hides the row, so a failed abort cannot strand the transcript.
- The wire stays the existing `abort` frame: no new frame, no `WIRE_VERSION` bump, no server/hub change. Edits stay out of lane A's `hubLive.onRecord`/queue and `server.ts` attach/park/resume.

### Acceptance

- Manual compaction offers `cancel`; abort removes the status block, keeps history unchanged and restores the composer.
- Auto-compaction offers `cancel compaction and stop turn`; the label makes the turn abort explicit, and a confirm step guards the turn-ending tap.
- Cancelled compaction never writes a boundary and never leaves a resnapshot pending.
- `npm run check` green plus 390/1280 screenshots.
