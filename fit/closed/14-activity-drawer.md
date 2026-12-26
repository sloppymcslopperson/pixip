---
depends_on: "12-noise-affordance"
grilled: true
project: pixip
commit: "1769e60"
---

Add one shared, content-sized activity drawer docked north of the composer so clicking any activity affordance opens that message's scrollable, collapsible log, with live auto-follow and a turn-end "message sent" state.

### Decisions
- Single shared drawer slot (`#activity-drawer`) between `#log` and the extension display/blocking surfaces, inside `#session`, so it is north of `#dock`/composer. Hidden when closed.
- Never auto-opens: the drawer opens only when an activity affordance or the live temp row is clicked. Selecting another owner switches the same drawer's contents.
- The composer stays visible and usable while the drawer is open, so steering or follow-up text can be composed while watching activity. Extension panels remain separate slots and do not replace the drawer.
- Content-sized with a max-height cap (similar to inline extension panels, leaving a visible sliver of transcript) and its own internal scroll for the log. This deliberately adds a second scroll container while `#log` remains the only transcript scroll container.
- Log entries reuse the existing collapsible rendering: thinking boxes with ANSI/line breaks, folded tool cards with name/summary/duration/error and `load full`, and bash cards with terminal meta; each entry is individually collapsible. Preserve item order from the activity model.
- Live behavior: clicking the live temp row opens the drawer on the current live owner and auto-follows the turn. Thinking deltas, tool partial results, and bash chunks update in place. Auto-scroll follows new entries while the reader is at the bottom; scrolling up pauses follow, and returning to the bottom resumes it. Closing the drawer stops following and leaves the temp row clickable.
- Turn end: when the final human-readable message lands, the drawer stops following but stays open on the finished activity. It shows an inline "message sent" indicator with a close button. The finished activity becomes owned by that message and remains available from its activity row.
- Opening a drawer on a historical message while the agent is working elsewhere must not hijack or auto-follow the live turn.
- Truncated entries opened/expanded in the drawer request full content through the existing `entry` frame, keep open state and scroll position, and update in place. Entry ids from the activity model make this work even though the content is not in `#log`.
- If the selected owner leaves the loaded snapshot window, close the drawer cleanly rather than showing stale content.
- Clicking the selected owner again or using the close button closes the drawer; `Escape` closes it when focus is inside the drawer.
- No hub, protocol, or server changes.

### Scope
- Add drawer markup/CSS and a client module (for example `src/client/activityDrawer.js`) that renders the selected owner's items with existing `render.js` helpers, manages live updates, scroll follow, close/switch, and full-entry requests.
- Wire the affordance selection seam from ticket 12 to open/switch the drawer and keep selected state in sync.
- Handle live snapshot/resume/reconnect: live thinking frame, running tool start/update/end, bash chunks, and final message conversion.
- Tests for drawer state logic that can run without a browser (owner selection, follow pause/resume, turn-end state, full-entry update) where practical; browser evidence belongs to ticket 16.

### Edge cases
- Owner with a single thinking entry, many entries, running tool with partial output, errored tool, bash streaming/finished, long unbroken output.
- Live turn with visible tool boundary mid-turn; drawer content matches the live owner reset.
- Closing during live work, reopening from temp row, switching to a historical owner and back.
- Turn end while drawer is open on live owner vs open on an older owner.
- Snapshot replacement/resume while drawer is open keeps current selection and content stable.
- Drawer content taller than the cap scrolls internally without moving the composer or causing horizontal overflow at 390px.
- Blocking extension panel opens while drawer is open: both remain usable or the drawer is clearly ordered above it without covering the composer.

### Acceptance
- Drawer opens from any message affordance or the live temp row, displays the correct scrollable collapsible activity log, and switches owners.
- Live auto-follow works only for the live owner; turn end leaves the drawer open with the "message sent" indicator and close button.
- Composer remains visible and usable during all drawer states.
- Full-entry loading works for truncated activity items.
- `npm run check:fast` green while working; full check before closing.

### Files
`src/client/index.html`, `src/client/activityDrawer.js` (or equivalent), `src/client/transcript.js`, `src/client/transcriptView.js`, `src/client/render.js`, `src/client/kernel/state.js`, `src/client/kernel/ui.js`, CSS, tests.
