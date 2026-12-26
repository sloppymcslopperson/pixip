---
project: pixip
grilled: true
---

Add a non-blocking display-surface path for A2UI so an agent can show or update a display-only surface without holding a tool call open, as allowed by the A2UI v1.0 protocol.

### Scope

- Define a direct extension API and optional agent tool mode for `show`, `update`, and `delete` by `surfaceId` that returns immediately after the hub accepts the surface; no action response is required.
- Keep a hub-owned surface cache per session keyed by `surfaceId`, replay live surfaces on attach like addon UI, and remove them on delete/session end. Do not write surfaces to session history.
- Reuse the existing inline panel host/renderer; decide explicitly whether a non-blocking surface and a blocking dialog can coexist, and define ordering/replacement behavior (e.g. a non-blocking surface occupies the inline slot until replaced/deleted, while a blocking request queues as today).
- For interactive components, actions on a non-blocking surface need a defined delivery path (e.g. a queued agent message or explicit pending event) or must be rejected in this ticket; do not silently drop actions. Display-only components can ship first.
- Include auth, limits, and withdrawal semantics consistent with the direct panel channel and tests for create/update/delete, replay, session end, and browser rendering at 390 and 1280 if the client changes. This ticket is separable from the stock-Pi blocker and may be sequenced after the blocking tool.

### Decisions (grilled)

- Interactive components are supported on non-blocking display surfaces; actions are delivered to the session as a steer when busy or a normal prompt when idle.
- Action prompt format is human-readable summary plus the A2UI action JSON in a fenced block.
- An action does not dismiss the surface; it stays live until the extension updates or deletes it.
- Interactive input data-model changes sync to the hub and survive reattach/restart.
- Direct API extends `POST /api/extension/ui` alongside `method: "panel"` and adds matching helpers to `pixip-panel`. Agent tool mode is deferred to a follow-up ticket; this ticket ships the direct API only.
- Update is full replacement of the surface by `surfaceId`.
- `show` upserts (replaces and activates an existing id); `update` on a missing id errors; `delete` of a missing id is idempotent success.
- Non-blocking surfaces render in a separate display slot above the blocking-request surface, so display and blocking surfaces coexist. Display surfaces never hide the composer or set `awaitingUser`.
- Multiple surfaces are cached per session but one is visible; the display slot header includes a compact tab/chip switcher. Deleting the active surface reveals the most recently remaining surface or hides the slot.
- Surfaces persist per logical session under the data dir and survive hub restart, explicit session stop, and child crash/exit; they are cleared on explicit delete or session deletion/end. They are never written to session history.
- Limits: 16 surfaces per session, existing 256 KiB A2UI payload limit, existing 1 MiB HTTP body limit; reuse bearer-token auth and cross-site guard unchanged.

### Implementation

- Added `POST /api/extension/ui` methods `surface.show`, `surface.update`, and `surface.delete` plus `pixip-panel` helpers `showSurface`, `updateSurface`, `deleteSurface`, and `hasSurfaceTransport`.
- Added durable per-logical-session cache in `src/displaySurfaces.ts`, hub methods in `src/hubLive.ts`, attach replay via `display_reset`, and archive/delete/rekey cleanup.
- Added a separate `#display-surface` slot with a surface switcher, reusing the inline panel host/A2UI renderer; actions deliver via `display_action` as prompt/steer, and input state syncs via `display_draft`.
- Added hub/server tests, client state tests, pixip-panel tests, and a 390/1280 browser flow. Full `npm run check` with `PIXIP_CHROME` passed, including `check:browser` and all workspace checks.
- Follow-up agent tool mode recorded as `open/61-a2ui-display-tool.md`.
