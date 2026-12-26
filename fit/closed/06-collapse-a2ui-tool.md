---
grilled: true
project: pixip
---

Collapse `a2ui_show` and `a2ui_display` into one `a2ui` tool with an `action` parameter (`show` or `display`), paying the large A2UI schema cost once in the agent's tool list instead of twice.

### Context
`extensions/pixip-a2ui/src/index.ts` registers `a2ui_show` (blocking show with `createA2uiTool()`) and `a2ui_display` (non-blocking display-surface tool). Both share the A2UI v1.0 surface schema and live in one extension; the combined schema/description is the largest of the pixip tool extensions.

### Scope
- Register one tool (suggested name `a2ui`) with `action: "show" | "display"` (confirm name/action labels during grill; note the existing `a2ui_show` tool may itself have an action-ish field, so check the parameter collision carefully).
- Preserve `show` behavior: blocking surface answering, action value decoding, prompt guidance that it waits for the user.
- Preserve `display` behavior: non-blocking `show`/`update`/`delete` by `surfaceId` (confirm whether that inner action becomes a nested field or `action` values like `display_show`).
- Keep schema validation and errors actionable; ensure the model cannot confuse blocking vs non-blocking behavior, including keeping the blocking-vs-display distinction clear in the description and guidelines.
- Update docs (`extensions/pixip-a2ui/README.md`, `README.md`, `docs/feature-inventory/60/61…` A2UI area docs), client fixtures (`src/client/surface.js` mentions `a2ui_show` fixture; `tools/browser-check.mjs`), and tests that reference the old names.

### Acceptance
- One tool registered by `pixip-a2ui`; blocking show and non-blocking display still work end to end, including the A2UI action round-trip and browser fixture.
- Distinct blocking/non-blocking semantics remain obvious in tool description, schema and returned results.
- Extension tests and `tools/browser-check.mjs` updated; `npm run check --workspace pixip-a2ui` and full `npm run check` green, plus a browser pass at 390 and 1280 for the A2UI panel flow.

### Constraints
Do not change the A2UI wire format, surface rendering, or the hub panel transport; this is tool-surface consolidation plus fixture/name updates only.

### Decisions
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): One tool named `a2ui` with required top-level `action: "show" | "display"`; both legacy tool names `a2ui_show` and `a2ui_display` are gone from the schema and registration, and `A2UI_TOOL_NAME = "a2ui"`.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): The non-blocking display sub-operation stays the existing top-level `operation: "show" | "update" | "delete"` field (paired with required `surfaceId`) rather than expanding the outer action to `display_show`/`display_update`/`display_delete`; `operation` does not collide with the tool-level `action`, keeps existing display examples and errors readable, and `surfaceId` remains optional (default `"a2ui"`) for `show` as before.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Top-level `action` does not collide with the Button `action` schema because Button actions live inside `root` tree nodes or `components` entries. The merged executor strips only the tool-level `action` (and display `operation`) before calling `compileSurface`, so surface validation still rejects unknown top-level fields and all component/action validation is unchanged.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): One tool is registered on `session_start` when `hasPanelTransport(ctx) || hasSurfaceTransport()`. A legacy `ctx.ui.panel`-only host gets the tool and `action: "show"` works while `action: "display"` returns an actionable unavailable error; a plain TUI/ACP host with neither transport gets no tool.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Test injection moves to `createA2uiTool({ panel?: PanelRequestOptions, surface?: SurfaceRequestOptions })` so the injected `PanelChannel` and `SurfaceChannel` stay distinct, while `executeA2uiShow` and `executeA2uiDisplay` remain the per-action executors and `executeA2ui` dispatches on `action`.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Result shapes are preserved exactly — `show` returns the action JSON/details and `display` returns `{ok:true,operation,surfaceId}` immediately — and description/guidelines explicitly contrast blocking `action:"show"` with non-blocking `action:"display"` and their error messages name the failing action.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): This checkout has no feature-inventory document for the A2UI tool itself (only panel-renderer docs), so docs updates are `README.md` and `extensions/pixip-a2ui/README.md`, plus fixture references in `src/client/surface.js` and `tools/browser-check.mjs`; A2UI wire format, rendering and hub transport are untouched.
