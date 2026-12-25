---
grilled: false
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
