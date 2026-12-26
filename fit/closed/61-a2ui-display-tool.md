---
grilled: true
---

Add an agent-facing non-blocking A2UI display tool mode for `show`, `update`, and `delete` by `surfaceId`, returning immediately after the hub accepts the surface.

### Scope

- Build on the direct display-surface API shipped by `60-a2ui-display-surfaces`.
- Decide whether to add a separate `a2ui_display` tool or extend `a2ui_show` with a non-blocking mode; reuse the existing A2UI compiler and validation.
- Expose show/update/delete operations by `surfaceId`, with update as full replacement and delete idempotent on missing ids.
- Document the tool, prompt guidelines, and examples in `extensions/pixip-a2ui/README.md`.

### Acceptance

- Tool returns immediately after hub acceptance and never holds a tool call open waiting for an action.
- Interactive actions on display surfaces continue to reach the agent through the existing prompt/steer delivery path.
- Tests cover tool registration, show/update/delete, validation failures, unavailable transports, and documented limits.

### Decisions

- Separate `a2ui_display` tool (not a mode on `a2ui_show`), registered only when a surface transport exists.
- `surfaceId` is required and non-empty for every display operation.
- Successful calls return structured JSON details `{ ok: true, operation, surfaceId }`.
- Extension-only scope: reuse existing `pixip-panel` surface helpers and hub display-surface APIs; existing `test/display-surface.test.ts` and `tools/browser-check.mjs` are the evidence for prompt/steer action delivery.
