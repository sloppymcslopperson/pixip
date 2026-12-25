---
grilled: true
project: pixip
---

Reloading a chat page while the agent is actively working now restores visible history, but the active/live activity line shows only tools that happen after attach; the current turn's pre-reload activity is not restored into the live row. This is an exploration ticket for the snapshot-to-live activity handoff and the underlying bounded JSONL window behavior.

### Repro
- Have an actively working session with a long, tool-heavy current turn (enough raw JSONL activity to exceed the 256 KB window).
- Reload the chat page.
- Visible history now auto-loads, but the bottom live activity row contains only post-reload events; pre-reload current-turn activity is not in the active line (it may be absent, or represented only as a trailing wrench depending on the unresolved trailing-owner bug in `07-steer-activity-boundary`).

### What is known
- The hub's initial window (`readDiskWindow` in `src/hubControl.ts`) reads backwards from the JSONL tail up to 200 entries or ~256 KB raw lines, truncating text fields to 8 KB. A busy turn's raw tool/thinking output can consume the whole byte budget, yielding a tail with few/no visible blocks and only elided activity.
- Uncommitted client fix: `autoLoadVisibleHistory` in `src/client/transcript.js` detects a short snapshot window (`more` true and fewer than 200 entries) and requests preceding `earlier` windows until it reaches 200 entries with visible content or `more` is false. It is called from `sessionEffects.handleSnapshot` for non-resume `snapshot` frames and chained from `prependHistory` after auto requests. Verified manually at 390 and 1280 while a real session was busy, and covered by `check:browser` history flows.
- After the snapshot paints, `state.activity.live` is reset by `handleSnapshot`; trailing activity in the snapshot is only represented as a historical/trailing owner (and currently can vanish due to missing `ownerByKey` registration). The live row is populated only by events arriving after attach, plus replayed unresolved `tool_execution_start` frames.
- Snapshot trailing items use ids like `tool:<callId>` / `tool:<entryId>:<index>`, while live events use `live:tool:<callId>` / `live:thinking:<phase>` / `live:bash:<id>`. Seeding snapshot items into `state.activity.live` must avoid duplicates when the hub replays an unresolved tool start for the same in-flight tool.
- Server `readDiskWindow` could instead grow its raw read like `earlier` (bounded, currently up to 4 MB) or anchor on a visible boundary; currently the client workaround costs an extra `earlier` round trip and does not address other clients.

### Suspected causes
- Snapshot handling treats persisted current-turn activity as historical trailing activity instead of seeding the busy session's live activity row.
- Raw-byte window budget is not aware that collapsed activity entries are invisible in main chat, so the tail can be entirely elided activity.
- Live/snapshot item id namespaces differ, so a naive seed would duplicate an in-flight tool when `tool_execution_start` is replayed on attach.

### Open questions
- On attach to a `busy` session, should the final trailing activity owner be seeded into `state.activity.live` so the active line shows the current turn's activity before and after reload? If yes, how should in-flight tool items dedupe across snapshot and replayed `tool_execution_start`?
- Should the 200-entry/visible-history top-up live in the hub window builder (and update latency/docs) instead of a client auto-`earlier` loop?
- What happens to the activity drawer selection/follow state when the live row is reseeded from snapshot items?

### Files to inspect
`src/hubControl.ts`, `src/jsonl.ts`, `src/client/transcript.js`, `src/client/sessionEffects.js`, `src/client/activity.js`, `src/client/activityView.js`, `src/client/activityDrawer.js`, `tools/browser-check.mjs`, `test/window.test.ts`, `test/activity.test.js`.

### Decisions

- Scope: implement both the snapshot→live activity handoff and the hub window top-up in 08.
- Seeding: on a busy session, seed only the snapshot's final owner when it is `trailing`, so historical trailing owners stay in the transcript and nothing is duplicated.
- Dedupe: preserve the seeded snapshot item and match live tool starts/updates/ends by `callId` as well as id, so the replayed `tool_execution_start` updates the seeded item instead of adding a duplicate.
- Drawer state: preserve live selection and an open live drawer across same-tab reconnect/resnapshot (including expansion and follow/pause state); a fresh page load naturally starts unselected.
- Gating: seed after the snapshot entries are merged, only when `session.state === "busy"`; a mid-turn compaction replace snapshot keeps the existing live row rather than reseeding.
- Hub window: grow `readDiskWindow` reads like `earlier` (256 KB → 4 MB cap) until the window holds 200 entries with visible main-chat content or reaches file start; applies to provisional and authoritative windows.
- Keep the client `autoLoadVisibleHistory` loop as a fallback (capped at 3 attempts) for capped/huge sessions or older daemons.
- Visible-content rule: add a shared TS helper matching the client `hasVisibleTranscriptEntries`, with a parity test.

### Result

- Busy snapshots seed only the final trailing snapshot owner into the live row and detach it from the transcript/model; earlier trailing owners remain historical. Replayed/continued tools match the seeded item by `callId`, preserving its snapshot id, and same-tab reseeds preserve live drawer selection/expansion/follow state; mid-turn compaction replaces keep the existing live row.
- Hub `readDiskWindow` now grows like `earlier` (256 KB → 4 MB cap) until the window has 200 entries with visible main-chat content or reaches file start; `autoLoadVisibleHistory` remains as a capped fallback. Added a TS visible-entry predicate with a client parity test.
- Verified with `npm run check:static`, full `npm test` (747 pass), and `npm run check:browser` at 390 and 1280 px including the new reload-live flow (seeded thought/tool, deduped replay start/end, no duplicate transcript trailing row).
