---
grilled: false
project: pixip
---

A steering message during an active turn makes activity collected before it disappear, both live and after a reload. This is an exploration ticket to pin down the intended owner/representation and fix the live-to-snapshot transitions.

### Repro
- Start a busy turn, let it produce thinking/tool or bash activity, then send a steering message while the agent is still working.
- Before the steering message lands, the temporary live row shows the earlier activity chips. After the steer / after reloading during that turn, activity before the steering message is missing from the active line and can be unresolvable from the transcript.

### What is known
- `groupEntries` in `src/client/activity.js` closes the pending span on a user message via `flushTrailing`, creating a trailing owner (`entryId: null`, `trailing: true`).
- `flushTrailing` pushes the owner into `owners` but never puts it into `ownerByKey`. `currentOwner` in `src/client/activityView.js` resolves snapshot owners through `state.activity.model.ownerByKey` (or `state.activity.completed`), so after a reload clears `completed`, trailing owners are unresolvable.
- `decorateActivityWrenches` removes a `.activity-trailing` row when `owner` is missing, which can make the activity vanish entirely on snapshot paint.
- Live steering can also wipe the temporary row because Pi emits a fresh low-level `agent_start` for continuation work; `beginLiveTurn` used to reset `state.activity.live` unconditionally. An uncommitted local attempt now preserves live items across `agent_start` and calls `flushLiveActivityBeforeUser` on `message_start` for a user message to freeze them ahead of the user block.
- Closed ticket 21 records the intent that trailing activity attaches to the preceding visible message's action row when possible; the live flush currently appends a standalone `.activity-trailing` row, so live vs snapshot presentation differs.

### Suspected causes
- Primary: trailing owners are omitted from `ownerByKey` (and `byEntry` registration only iterates existing owners afterward; verify how search/currentOwner/drawer locate trailing owners).
- Secondary: decide whether a steering boundary should attach frozen activity to the preceding visible message wrench, leave a standalone trailing row, or keep it in the live row.
- Verify real Pi event ordering for steer (`agent_start` / `message_start` user / `message_end`) rather than relying on fake-fixture injection.

### Open questions
- What should the active line show immediately after sending a steer: pre-steer chips frozen into a completed owner, a separate trailing row, or remain in one active line until the turn settles?
- Should steering activity be owned by the preceding message wrench per ticket 21, or is a standalone `activity-trailing` row the right special case?
- What is the canonical key/owner lifecycle for trailing owners across live -> snapshot -> reload so selection and drawer lookup stay stable?

### Files to inspect
`src/client/activity.js`, `src/client/activityView.js`, `src/client/transcript.js`, `src/client/sessionEffects.js`, `src/client/reftagActions.js`, `src/client/render.js`, `tools/browser-check.mjs`, `test/activity.test.js`.
