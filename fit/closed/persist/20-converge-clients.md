---
project: pixip
grilled: true
---

Two clients on one session keep independent optimistic state, so a message sent from one can look missing or duplicated on the other. Add a hub-owned pending-input echo and converge clients on the same session state, building on the parked-session store.

### Current behavior

- Every socket is independent; a prompt is echoed optimistically only in the sending client.
- The other client sees Pi's eventual user echo but not the in-flight send or queued steer.

### Scope

- Hub broadcasts an accepted prompt or steer with a stable request id and logical session id.
- Clients dedupe their own echo by request id and add the pending block for other clients.
- Reconcile the pending block with Pi's user echo and `queue_update` so only one representation remains.
- Build on `open/09-background-session-state.md` for per-session client state; do not duplicate that store work.

### Acceptance

- Tab A sends a prompt; tab B shows it within one frame and A does not duplicate it when Pi echoes.
- A queued steer appears on both clients with the same text and order.
- Reconnect does not duplicate a pending or delivered input.
- Tests cover the pure dedupe reducer, a two-client integration, and the browser flow at 390 and 1280.

### Files

`src/hub*.ts`, `src/wire.ts`, `src/client/transport.js`, `src/client/frames.js`, `src/client/transcript.js`, `test/`.

### Edge cases

- Two clients send identical text; ids must distinguish them.
- A rejected prompt is removed from both clients.
- Rekey, restart, and parked-socket resume must invalidate stale pending blocks.

### Decisions

Grilled 2026-11-22 before coding.

- **Pending input is one entry on the surviving `state.sessionCache` store, not a second cache.** C4's entry gains `pending` (bounded list of `{ id, text, kind, at }`) next to `warm` / `frames` / `tail`. The active route mirrors that list in `state.pendingInputs` and renders one DOM block per entry; a route change copies it into the cache, a warm return restores it locally, and a cold attach replaces it from the hub's reset frame.
- **The hub owns the request id and the accept/retire lifecycle.** A client sends an optional `requestId` with `prompt`/`steer`; the hub registers the input on the live session and broadcasts `pending_input` (`add`, `remove`, `reset`) before the Pi command is awaited, so another tab paints in the same frame. A command that rejects the prompt retires it on both clients. Frames are additive: no `WIRE_VERSION` bump.
- **Pi's user echo has no request id, so the hub retires the oldest pending input with matching text (owner choice).** Two clients sending identical text keep distinct ids while pending; Pi echoes them one at a time and FIFO retires one per echo. The client applies the same FIFO rule locally for the frame ordering window, so a slow `remove` broadcast cannot leave a duplicate.
- **A queued steer folds into the existing queue chip (owner choice).** When a `queue_update` contains the pending text, the hub retires that pending entry before forwarding the event, and the normal chip render is the single representation. An exact empty `queue_state` does not invent a chip.
- **Slash/extension prompts stay optimistic-free (owner choice).** Only plain typed text and steers join the pending list; an extension may consume a slash prompt without ever emitting a user message, and a block that can never reconcile is worse than the current no-echo behaviour.
- **Reconnect and invalidation are hub-reset, not guesswork.** Every attach sends one `pending_input` reset with the session's current accepted inputs (after the snapshot and queue replay), so a stale cached block cannot survive a reconnect. Rekey, daemon restart, `/new`, and the parked-socket gap path clear the list; a driven `queue_state` reconciles locally too.
- **Tests:** pure reducer in `test/pendingInput.test.js`, two-client accept/echo/steer/reject/reconnect wire coverage in `test/pending-input.test.ts`, plus the required browser pass at 390x844 and 1280x900 against a lane daemon.

### Fix after FAIL#1

`check:browser` caught a stale block: a fixture prompt that never echoes stayed in the hub pending list, and a fresh page attach replayed it through the reset, painting an extra inline chip. The reset is now a reconnect contract only (`resuming || cursor`): a page that already has the transcript converges its cached list, while a fresh page attach has no cache to correct and does not replay an un-echoed prompt. The two-client test now asserts both sides of that boundary (fresh attach: no pending frame; cursor reconnect: reset), and `npm run check` with `PIXIP_CHROME` set passes, including the reftag chip flow at 390 and 1280.
