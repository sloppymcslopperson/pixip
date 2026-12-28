Collapse all thinking and tool-call activity into a dedicated subscreen (like the prototype's activity view) instead of interleaving them in the main stream.

### Goal
The main conversation stream shows only prose; thinking deltas and tool calls (and their expansion details) move into a separate collapsible surface, matching how the prototype organizes live activity (`../pixip/src/client/activity.js` as reference evidence).

### Scope
- A thinking/tools subscreen (activity view) fed from thought.delta, tool.start, tool.end, and raw/unmapped tool events.
- Entry point from the main stream: an unobtrusive affordance (e.g. a collapsed activity strip/summary line), never inline blocks by default.
- Live updates while a turn runs; entry/exit state preserved across renders and attach/journal replay.
- Placeholder only for lifecycle integration that depends on later backend slices.

### Acceptance
- During a turn, thinking and tool activity accumulate in the subscreen; the main stream stays prose-only.
- Toggling in and out mid-turn loses no frames.
- Works against the real Pi driver locally end to end.
- `./scripts/check.sh` passes.

### Constraints
- Ports the prototype's observable behaviour, not its code or module boundaries.
- No styling polish beyond minimal legibility; owner designs over it later.
