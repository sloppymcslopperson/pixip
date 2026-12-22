---
project: pixip
---

Add a non-blocking display-surface path for A2UI so an agent can show or update a display-only surface without holding a tool call open, as allowed by the A2UI v1.0 protocol.

### Scope

- Define a direct extension API and optional agent tool mode for `show`, `update`, and `delete` by `surfaceId` that returns immediately after the hub accepts the surface; no action response is required.
- Keep a hub-owned surface cache per session keyed by `surfaceId`, replay live surfaces on attach like addon UI, and remove them on delete/session end. Do not write surfaces to session history.
- Reuse the existing inline panel host/renderer; decide explicitly whether a non-blocking surface and a blocking dialog can coexist, and define ordering/replacement behavior (e.g. a non-blocking surface occupies the inline slot until replaced/deleted, while a blocking request queues as today).
- For interactive components, actions on a non-blocking surface need a defined delivery path (e.g. a queued agent message or explicit pending event) or must be rejected in this ticket; do not silently drop actions. Display-only components can ship first.
- Include auth, limits, and withdrawal semantics consistent with the direct panel channel and tests for create/update/delete, replay, session end, and browser rendering at 390 and 1280 if the client changes. This ticket is separable from the stock-Pi blocker and may be sequenced after the blocking tool.
