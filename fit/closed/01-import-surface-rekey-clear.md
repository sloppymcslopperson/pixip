---
grilled: true
project: pixip
commit: "1491e41"
---

`importSession` mutates `live.info.logicalId` before `rekeyFromState` clears the display-surface cache, so the old session's `display-surfaces/<oldLogicalId>.json` is left orphaned and the new key has no file. Capture the previous logical id and clear that cache entry, without clearing an existing record's cache when the imported session maps to it.

### Context
`src/hubSession.ts` `importSession` assigns `live.info.logicalId = logicalId` around line 445, before `rekeyFromState` calls `clearDisplaySurfaces(info.logicalId ?? info.id)` at ~line 530; the clear then targets the new key instead of the old one. If the imported session id already maps to an existing logical record, this can additionally delete that target session's persisted surface cache.

### Scope
- Determine the cache key the live session is currently persisted under before mutating `logicalId`.
- Clear the old key's display-surface cache when the logical id changes.
- Do not clear a different live/existing session's cache when the imported session reuses an existing logical record.

### Acceptance
- Show a display surface under a session's logical id, import a foreign session file: `display-surfaces/<oldLogicalId>.json` is gone and the new key owns the surfaces.
- An imported session whose id already maps to an existing logical record does not blank that record's persisted surface cache.
- Existing `newSession` / rekey display-surface behavior stays intact.
- `npm run check` green.

### Tests
Regression test creating a session, showing a surface, importing a foreign session file and asserting old cache file removal plus new-key state.

### Decisions
- Capture the live session's current logical id before mutating `live.info.logicalId`; clear the old display-surface cache key, reset `live.display` to empty, and do not create a new-key file until a new surface is shown.
- When the imported id reuses an existing logical record, clear only the old live key, preserve the target record's persisted cache, and reset live in-memory surfaces.
- Keep existing `newSession` / rekey display-surface behavior intact.
