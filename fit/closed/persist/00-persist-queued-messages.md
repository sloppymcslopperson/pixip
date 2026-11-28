---
project: pixip
grilled: true
---

Queued steering and follow-up messages live only in the Pi child, so a forced restart or child respawn loses text the user already sent. Persist the current queue per logical session and restore it as unsent composer text when the session comes back.

### Current behavior

- `queue_update` is forwarded verbatim and only the client keeps queue chips; the hub does not retain the queue.
- A `/pixup-restart`, `respawnSession`, or unexpected child exit clears the queue with the child.

### Scope

- Track the latest complete `queue_update` queue per logical session under `<data-dir>/queue/`.
- On attach or restart, when the live child reports an empty queue and a persisted queue exists, send the persisted texts to the client as unsent composer text or chips.
- Do not auto-send restored messages. The user decides whether to resend or clear them.
- Remove the persisted record on `clear_queue`, on an empty `queue_update`, and when the client restores or sends the texts.

### Acceptance

- Force a restart with two queued messages: after reconnect both appear, and neither is sent twice.
- A hub reload that keeps the same live child does not duplicate the queue.
- `clear_queue` also clears the persisted record.
- Tests cover queue replacement, restart restore, and the no-duplicate path; browser check at 390 and 1280 for the restored chips.

### Files

`src/hubLive.ts`, `src/hubControl.ts`, `src/wire.ts`, `src/client/transcript.js`, `test/fixtures/fake-pi.mjs`, `test/`.

### Edge cases

- The last complete `queue_update` wins when several arrive while a client is disconnected.
- Archive or delete must remove the persisted queue for that session.
- `queue_update` carries text only; do not claim image attachments are restored unless the hub also records them.

### Decisions

- **Ownership (from A1, not re-decided):** the hub owns the authoritative latest queue per live session; the client only renders it. A2 makes that same cache durable and replays it through the same `queue_state` frame. No `WIRE_VERSION` bump and no second queue path.
- **Restore (from A1 + owner, 2026-11-28):** a persisted queue is replayed as identical chips through `queueFrames` on attach/resume, never as composer text and never auto-sent. The owner chose identical chips over a "restored" marker, so no new client state.
- **Storage:** `<data-dir>/queue/<key>.json` keyed by the logical session id (`logicalId ?? id`), the same keying as `pending-ui`. Record is `{ steering: string[], followUp: string[] }`, text only; images are not claimed as restored.
- **Write/remove triggers:** every complete non-empty `queue_update` replaces the record; an empty `queue_update`, `clear_queue`, archive and delete remove the file. The owner chose "until removed" over a TTL, so no expiry.
- **Restore wins over an empty child:** when the live child's cache is empty, `queueFrames` loads the persisted record into the hub cache so a clear (X) on restored chips still returns the texts to the composer. A later complete `queue_update` replaces both cache and record.
- **Clear answer:** Pi is still the authority for what it removed; when it reports nothing but the hub cache holds restored chips, the cache texts are returned so the existing non-empty clear path (restore to composer + toast) works. Empty clear stays silent.
- **Verification:** tests cover replacement, hub restart restore, respawn without duplication, clear removal, archive/delete removal, plus the existing `npm run check`; client replay uses A1's already-covered path, with a browser pass at 390x844 and 1280x900.

### Result

- New `src/queueStore.ts` keeps `<data-dir>/queue/<logical-id>.json` for the hub-owned pending queue: atomic replace on every non-empty complete `queue_update`, remove on empty update, `clear_queue`, archive and delete. Text only; images are never claimed.
- `queueFrames` now awaits any in-flight write, falls back to the persisted record when the live child reports an empty queue, and loads it into the same hub cache; the `queue_state` replay is unchanged, so a respawn or hub restart restores identical chips and never sends them. A soft reload that keeps the child re-reads the same queue without duplication.
- `clearQueue` removes the record and, when Pi returns nothing because the restored texts never reached it, returns the cached texts so the existing non-empty X path still restores them to the composer unsent.
- `ARCHITECTURE.md` documents the record, the restore path and the `queueStore.ts` module. No client change and no `WIRE_VERSION` bump.

### Verification

- `npm run check` green (`EXIT:0`): static gates PASS, 581/581 tests pass (including the six new `test/queue-persist.test.ts` cases for replacement, restart restore, respawn no-duplication, clear removal, archive/delete removal and a malformed record), `check:browser` skipped because `PIXIP_CHROME` is unset, all 15 workspace phase runs passed.
- Browser pass against my own daemon: `node bin/pixip.ts --data-dir ./tmp/lane --port 0 --use-system-pi --pi test/fixtures/fake-pi.mjs` with `FAKE_PI_IS_STREAMING=1`, creating a session and steering `"change direction"` then `"and check the tests"` at 390x844. Both chips appeared and `<data-dir>/queue/9f3498f3-…json` held both texts. A soft "Reload assets and config" kept the child and the same two chips (no duplication). Then I killed the child (pid 979588) to force an unexpected exit, reopened the session, the hub spawned a fresh child and replayed both chips from disk. Pressing X removed the record (`ls tmp/lane/queue` empty) and restored both texts into the composer unsent. `document.documentElement.scrollWidth <= innerWidth` was `390 / 390` at 390x844 and `1280 / 1280` at 1280x900; screenshots confirmed the two restored chips at both widths.

### Files

- `src/queueStore.ts` (new), `src/hubLive.ts`, `src/hubControl.ts`, `src/hubStore.ts`, `src/hub.ts`, `src/server.ts`.
- `test/queue-persist.test.ts` (new), `test/park-resume.test.ts` (async `queueFrames`), `ARCHITECTURE.md`.
