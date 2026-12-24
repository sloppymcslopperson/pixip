---
grilled: true
project: pixip
commit: c21ca0d
---

Build a pure activity grouping and visibility model so the client can elide thinking, tool calls/results, and bash `!` cards from main chat and attach them to the right human-readable message, with tests.

### Goal
One deterministic, Node-testable module decides what is visible in main chat and which human-readable message owns each piece of elided activity, for both snapshot entries and live events.

### Decisions
- Every human-readable agent message owns the activity between it and the previous visible agent message or user message. Visible human-readable boundaries are assistant messages with non-empty answer text, assistant error messages, and visible tool results (`show_image_to_user`). A tool-only or thinking-only assistant message is not a human message: it paints no empty chat bubble, and its activity is owned by the next visible boundary (or by the live/trailing activity row while unowned).
- Elided kinds: thinking blocks (finalized and live), Pi tool calls/results for non-visible tools, and `bashExecution` cards. Compaction boundaries, branch summaries and custom notes stay inline and do not create activity owners.
- Visible-tool policy: unknown/future tools default to elided. One seam (`isVisibleTool(name)`) holds the explicit visible set, starting with `show_image_to_user`. Bash is always elided. A future tool stays out of main chat unless added there.
- A visible tool result is a boundary and owns the activity since the previous boundary; its own call is represented by its visible card and is not duplicated as an elided tool entry. Activity after it belongs to the next human-readable message, not the prior assistant prose.
- Trailing activity with no later human message (stopped mid-turn, reload) gets a trailing owner row rather than being dropped or dumped into chat.
- Client-only: no hub, protocol, JSONL, or Pi-record changes.

### Scope
- Add pure `src/client/activity.js` (no DOM, importable by `node --test`) containing:
  - `isVisibleTool(name)` and the visible-tool policy.
  - Snapshot grouping: entries -> ordered owners `{key, kind, entryId, items, trailing?}` with stable item ids and entry-id -> owner/item lookup for search jumps.
  - Activity item shapes that preserve what existing render helpers need: thinking (`kind: "thinking"`, entry id, text), tool (`kind: "tool"`, call id, tool name, args/summary, result entry/message, error), bash (`kind: "bash"`, entry id, message). Tool call + matching tool result combine into one item by `toolCallId`, keeping call order.
  - Live grouping helpers for a live turn: append/update thinking, tool start/update/end, and bash cards to the current live owner, including resetting the live owner when a visible tool result boundary lands.
- Reuse `render.js` helpers (`toolCallsOf`, `summarizeArgs`, `toolResultParts`, `thinkingBoxHtml`, `bashCardHtml`) instead of duplicating rendering rules.
- Keep entry ids on activity items so truncated entries can request full content later.

### Edge cases
- Multiple assistant messages and tool results in one turn; tool-only messages do not create empty chat bubbles.
- Visible tool boundary with activity before and after it; multiple or consecutive visible tools; activity after the image does not merge into earlier prose.
- Tool call without result, result without call, multiple calls per message, error results, missing/empty args.
- Live thinking before any tool, tool running then ending, turn settling with no human message.
- User messages close the previous owner but own no activity row.
- Compaction/branch/custom blocks remain visible and do not split or own activity.
- Windowed snapshots and full-entry replacement keep owner/activity keying stable.

### Acceptance
- `src/client/activity.js` implements grouping, visible-tool policy, and lookups as pure functions.
- `test/activity.test.js` covers the decisions and edge cases above, including future-tool default-elided behavior.
- `npm run check:fast` green while working; full check before closing.

### Files
`src/client/activity.js`, `test/activity.test.js`.
