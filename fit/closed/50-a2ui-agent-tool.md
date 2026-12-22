---
project: pi-harness
grilled: true
---

Add a Pi extension package that registers an agent tool for showing a typed A2UI v1.0 surface through the shared panel client, returning the user's action context as the blocking tool result.

### Tool and surface

- New package `extensions/pixip-a2ui` with a single tool (`a2ui_show` or similar) and no direct pixip/A2UI transport knowledge beyond the shared client and surface builder.
- Input is a typed, model-friendly Basic-catalog surface description: title, optional surfaceId, component tree (at minimum Text, Column, Row, Button, ChoicePicker, TextField, CheckBox, Tabs), data model, and action names/context bindings. Compile it in trusted extension code to one `createSurface` message with the official v1.0 Basic catalog ID, `sendDataModel:false`, and data model; do not accept arbitrary raw A2UI message envelopes in the first version.
- Validate shape, component references, option/action names, and size/depth limits before sending; return validation failures as normal tool errors so the model can correct itself. Cap components and payload size to documented safe limits.
- Use the shared client's availability check; register the tool only when a panel channel exists (e.g. in `session_start`) or return a clear unavailable tool error if registration must be static, so plain TUI/ACP sessions do not get a tool that cannot work.

### Blocking result and tests

- Tool execution blocks on `requestPanel`, passes the tool abort signal, returns the action JSON/parsed context (`name`, `surfaceId`, `sourceComponentId`, `timestamp`, `context`) as the tool result/details, and returns clear errors for cancel, closed-without-answer, validation, unavailable, and transport failure. No fire-and-forget behavior in this ticket.
- Prompt snippet/guidelines and README explain when to use `a2ui_show` vs `questionnaire` (questionnaire for structured question sets; `a2ui_show` for custom interactive surfaces), and that surfaces are live-only and not persisted in history.
- Tests: surface compilation/validation against `@a2ui/web_core` (devDependency only), tool path with fake panel channel for submit/cancel/abort/error, unavailable behavior/registration, and workspace check green. Include a browser/integration check of the rendered surface if the harness can drive it; otherwise cover the panel client path and record the manual check.

### Grilling answers

- Component scope: all 18 Basic catalog components, not only the eight minimums.
- Input shapes: support both a nested model-friendly tree and a flat A2UI-style component list. A required `format: "tree" | "a2ui"` field selects the shape; no implicit inference.
- Data bindings: accept both `{ "path": "/..." }` and raw A2UI `{ "@path": "/..." }` binding objects, compiling both to A2UI `@path` references; other values are JSON literals. `dataModel` is a plain JSON object and the surface sends `sendDataModel: false`.
- Availability: register `a2ui_show` on `session_start` only when the shared client's `hasPanelTransport(ctx)` is true, so TUI/ACP hosts without a panel transport do not get the tool.
- Cancel/closed: a cancel action and a dismissed panel that closes with no message are both tool errors (`isError: true`) with distinct clear messages.
- Result shape: success content text is the action JSON string; details is the parsed action object `{ name, surfaceId, sourceComponentId, timestamp, context }`.
- Limits: max 200 components, max tree/component depth 20, max 256 KiB serialized surface payload including the data model.
- Browser check: extend the dev-only fixture mechanism and `tools/browser-check.mjs` to render and drive an `a2ui_show`-compiled surface; keep production hub/protocol unchanged.
