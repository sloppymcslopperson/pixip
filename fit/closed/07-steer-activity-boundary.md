---
grilled: true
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

### Decisions

- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): active line after a steer freezes the pre-steer live span into a completed trailing owner on the steering user's `message_start`, then starts a fresh working row for post-steer activity; pre- and post-steer activity do not stay in one live line. Rationale: the user message is the real Pi boundary between turns.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): per closed ticket 21, a trailing owner attaches to the preceding visible message's action row when that row is free; if that row already has a different owner (or no visible block exists), keep a standalone `.activity-trailing` row. Live and snapshot use the same placement rule. Rationale: avoids overwriting an answer owner's wrench while matching the recorded ticket 21 intent when possible.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): canonical trailing keys use the closing user message timestamp (`trailing-before:<timestamp>`) when there is a user boundary, because both live `message_start` and the persisted snapshot entry carry it; otherwise they use the last item token with the `live:` prefix stripped (`trailing:<token>`). Every trailing owner is registered in `model.ownerByKey`; `setActivityModel` preserves a selected key present in the snapshot and refreshes the drawer. Rationale: live and reload keys match without an opaque remap table, and search/drawer lookup resolves trailing owners.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): verified real Pi 1.11.0 steer ordering via `pi --mode rpc`: a queued mid-stream steer emits `message_end(assistant)`, `turn_end`, `turn_start`, `queue_update`, `message_start(user, with timestamp)`, `message_end(user)`, then the next assistant turn; continuation paths can emit a fresh low-level `agent_start` before the user boundary, so `beginLiveTurn` preserves existing live items and keeps the phase counter advancing. Rationale: matches real events and prevents thinking items from being overwritten across a continuation.

### Result

- Trailing snapshot owners are registered in `ownerByKey` and keyed stably: user-boundary spans use `trailing-before:<message timestamp>` (shared by live `message_start` and persisted entries); other trailing spans use the last item token with `live:` stripped. Live freeze and snapshot reload produce the same key, and selection survives the snapshot transition.
- Live and snapshot trailing placement share one rule: attach to the preceding visible message wrench when that action row is free, otherwise leave a standalone `.activity-trailing` row. Live steering freezes pre-steer activity on the user `message_start`, and `beginLiveTurn` preserves live items and the phase counter across continuation `agent_start`s.
- Snapshot trailing owners now paint after visible or invisible anchor entries, so a trailing span whose last item shares a visible assistant message cannot disappear.
- Verification: real Pi 1.11.0 RPC trace confirmed steer event order. `npm run check:fast` green; full test run 753/753 pass (other combined-suite runs hit pre-existing crash-recovery/title-hub flakes under parallel host load; isolated crash-recovery rerun passed); `npm run check:browser` passed at 390x844 and 1280x900 including a new reloaded steer-boundary flow; `npm run check:workspaces` all 18 phase runs passed. Manual browser pass against `node bin/pixip.ts --data-dir ./tmp/lane --port 0 --pi $(which pi)` at 390x844 and 1280x900: snapshot trailing wrench `trailing-before:1798192803000` attached to the preceding user prompt, opened the drawer with `pre-steer planning` + `read before-steer.js`, and `scrollWidth === innerWidth` at both widths (390/390, 1280/1280).
