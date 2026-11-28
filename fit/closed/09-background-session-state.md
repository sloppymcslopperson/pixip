---
project: pixip
grilled: true
---

Give parked green sessions a per-session client state so live events are applied while away and switching back needs no network round trip. Keep the active DOM as the only rendered transcript, and keep busy yellow sessions muted by default to protect cell data.

### Context

After `05-park-live-sockets`, a return still sends a resume delta: ~123 ms median, p95 266 ms on the owner's cell link. Applying live events into a per-session store while parked removes that last round trip for sessions that are still green.

### Scope

- Add a per-session client store keyed by id: entries, info, footer, queue, policy, commands, addon, streaming/thinking state. DOM stays active-only.
- Apply background event frames to that store with pure helpers, reusing `render.js`/`transcriptWindow.js` where possible. Do not re-implement Pi's JSONL semantics.
- On activation, bind the store to the global view and repaint; no `resume` request for a green session that has had no gap.
- Green/idle sessions apply events in the background. Busy/yellow sessions stay muted and use the ticket-05 resume path; any background-busy likely needs explicit opt-in because of cell data.
- If a gap is detected (missed socket, cursor rejected, rekey/restart), fall back to the bounded resume delta.

### Acceptance

- Switching to a green session that received events while parked paints its current transcript with zero network requests.
- No duplicate entries when a background event races a resume delta or snapshot.
- A parked busy session sends no bytes unless the user opted in.
- Long parked idle sessions stay bounded (entries capped by the same window rules).
- Tests: pure store/reducer, activation binding, race with snapshot/delta, browser check.
- Document the data/one-RTT tradeoff in `ARCHITECTURE.md`.

### Dependencies

Requires `05-park-live-sockets`. Revisit whether a multiplexed single socket is cheaper once multiple parked sockets exist.

### Edge cases

- `/new` rekey or daemon restart while parked: invalidate the store and reconnect normally.
- Pending UI and queued steering: keep the control-frame cache current; replay UI on activation.
- Switching to a session that is already busy and streaming: prefer the resume delta unless background-busy is enabled.

### Out of scope

- Rewriting the hub or Pi event path.
- Rendering more than one session DOM at a time.
- A multiplexed socket unless the parked-pool work proves it necessary.

### Decisions

Grilled 2026-11-22 before coding.

- **Store is the existing `sessionCache` entry, extended, not a second cache.** `snapshotSession` keeps the last painted entries/info/footer/queue/policy/commands/addon/surface and gains `warm` plus a bounded `frames` log. C5 (`persist/20-converge-clients`) must extend this entry; there is no parallel per-session map.
- **A background event is kept as the verbatim frame, then replayed through the normal protocol adapter on activation.** Turning Pi events into JSONL entries client-side would be a second implementation of Pi's JSONL semantics, which the scope forbids. So while parked the store retains the raw frames (`event`, `status`, `footer`, `entry`, `queue_state`, `ui` request, ...) and activation restores the cached snapshot and dispatches the buffered frames through `handleFrame` with the session now active. DOM stays active-only; `render.js`/`transcriptWindow.js` remain the only render path.
- **The hub keeps the session subscription for a parked idle (green) socket; a parked busy/yellow socket stays fully muted.** Without that, no background frames exist and the store can never be warm. Park still drops the global list watcher for green. This is the ticket's data/one-RTT tradeoff: a green session emits only small, rare frames (status, footer, queue, a name change, a pending UI request), so we accept those bytes to delete one RTT (123 ms median / 266 ms p95 on cell) from every switch back. A busy turn is exactly the traffic that must not reach a parked phone, so muted stays the default; no background-busy opt-in is built here (the ticket calls it "likely", and it is not in acceptance).
- **The server mutes a green-parked socket the moment the session leaves idle.** The status frame that reports `busy` is the last one forwarded; the client marks the store cold on any background status that is not `idle`, so activation for that session uses the ticket-05 resume delta. If the user already woke the socket before it left idle, the subscription is kept and the turn continues normally. No new wire frame and no WIRE_VERSION bump: `park` and `resume` keep their shape.
- **A warm activation sends one cursorless `resume` and waits for nothing.** The socket is genuinely parked (a parked socket rejects commands), so switching back needs a wake. Reusing `resume` with no `since` is that wake: the server sees a green-parked socket, clears the parked flag and answers with silence because the client already applied every frame. The paint is local; the cost is one one-way frame, not a request/response. A `resume` that carries a cursor still takes the normal attach snapshot path, so a cold store falls back to the delta.
- **Bounds and gap policy:** the frame log is capped at 200 frames / 64 KB. Overflow marks the store cold and clears the log instead of applying a partial delta. Socket close while parked, parked-pool eviction, `opened` with `rekey`, `/new`, daemon restart and a non-idle status all mark the store cold; the cache entry itself is kept so the first paint is still local and the resume delta only appends.
- **No duplicate entries:** a warm activation replays the taken frame log atomically (cleared first, so a frame landing after activation is dispatched once as an active frame) and asks for no snapshot. The log is replayed before the wake frame is sent, so if the server disagrees (it muted during the wake race) its bounded window still lands on a correct base instead of racing the replay. Cold activation discards the log entirely.
- **Tests:** pure buffer/gap/dispatch rules in `test/backgroundStore.test.js`, green-park vs busy-park wire behaviour in `test/park-resume.test.ts`, warm wake and socket-gap eviction in `test/transport.test.js`, plus the required browser pass at 390x844 and 1280x900.
