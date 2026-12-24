---
depends_on: "10-activity-model"
grilled: true
project: pixip
commit: "22acd09"
---

Collapse thinking, tool cards, and bash `!` cards out of the main transcript and show a per-message activity affordance instead, with an overflow-menu toggle to compare the wrapping icon row and single summary button.

### Decisions
- Main chat keeps user messages, assistant readable prose/errors, visible tool cards (`show_image_to_user`), and compaction/branch/custom blocks. Thinking, non-visible tool calls/results, and bash `!` cards are removed from inline rendering.
- Every human-readable owner from `10-activity-model` gets an activity affordance at the bottom of its block; owners with no elided activity get no row.
- Two selectable affordance modes, switched by a toggle in the chat overflow menu (`#bar-menu`):
  - **Wrapping icon row**: one compact chip/icon per thinking instance, tool call, or bash item, wrapping at narrow widths. Chips carry accessible labels/titles with tool name, status, and duration where available.
  - **Single summary button**: one button showing counts/summary (for example `thinking · 2 tools · bash`) and, while live, something like `agent is working`.
- Default mode is `icons`; the preference is persisted in localStorage (for example `pixip.activityAffordance`) and the menu toggle clearly shows the current/next mode.
- Live turn: while the agent works, a temporary activity row at the bottom of `#log` represents the unowned live activity. In icons mode it shows the current chips; in summary mode it shows `agent is working` with status/count. It updates as thinking streams, tools start/update/end, and bash chunks arrive. Clicking it selects the live owner and opens the activity drawer (ticket 14).
- When the final human-readable message lands, the temporary row becomes that message's completed activity row; if a turn settles with no human message, the temporary row remains as the trailing activity row. When a visible tool result boundary lands, the temporary row resets to activity since that boundary while the visible card owns the preceding activity.
- Live thinking no longer paints an inline thinking disclosure in main chat. The existing live-thinking data path (`state.liveThought`, hub `live_thinking` frame, reconnect collapsed) still feeds the live temp row and drawer.
- Clicking an affordance (or the same owner again) selects that owner and calls the shared drawer-open entry point; affordance is keyboard-accessible and shows selected/active state, cleared when the drawer closes.
- Snapshot, reload, windowing, and full-entry replacement use the same grouping and affordance rendering; reftag actions remain on visible prose.
- No server, hub, or protocol changes.

### Scope
- Update `src/client/transcript.js`, `src/client/transcriptView.js`, `src/client/render.js`, and transcript CSS to render only visible main-chat blocks plus activity rows.
- Add client selection state (`state.activity` or equivalent) for selected owner and live owner, so the drawer ticket can consume it.
- Add the overflow-menu toggle and persistent preference; keep it working on the chat/session screen in both phone and desktop layouts.
- Preserve existing pending echo, streaming text, assistant error, visible image card, compaction, bash composer, scroll, reftag, and windowing behaviors for blocks that remain visible.
- Add or update tests for affordance rendering/selection and the live-temp-row transitions.

### Edge cases
- Assistant message with prose plus preceding thinking/tools: row sits at the bottom of the prose block.
- Tool-only assistant message before a later human message: no empty bubble, activity attaches to the later message.
- Visible tool card in the middle of a turn: card keeps its usual appearance and gets its own activity row if it owns elided activity; later activity belongs after it.
- Live turn with only thinking, only bash, tool running, or tool error.
- Stopped/reloaded session with trailing activity and no final human message.
- Windowed transcript loading older entries and snapshot replace must not duplicate or lose rows; store/update `state.tools` mapping in a way that works when tool cards are no longer in `#log`.
- Both modes fit at 390px without horizontal overflow.

### Acceptance
- Main chat no longer renders thinking boxes, non-visible tool cards, or bash cards for snapshots or live turns.
- Both affordance modes render, switch from the overflow menu, and persist locally.
- Live temp row matches the current turn and transitions correctly at visible-tool boundaries and turn end.
- Clicking an affordance selects the owner and invokes the drawer-open seam.
- `npm run check:fast` green while working; full check before closing.

### Files
`src/client/transcript.js`, `src/client/transcriptView.js`, `src/client/render.js`, `src/client/kernel/state.js`, `src/client/kernel/ui.js`, `src/client/controls.js` or menu wiring, `src/client/index.html` if needed, CSS, tests.
