---
project: pi-harness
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
