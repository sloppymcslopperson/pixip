Remove per-message activity rows in favor of a wrench-count button in the message action buttons, and place that button line inline with the message byline.

### Decisions
- Wrench button is its own button in the message action button row, between the `#` and `…` buttons, with a wrench icon and tool-call number next to it.
- Clicking the wrench button selects the owner and opens the shared activity drawer.
- The action button row moves inline with the message byline (e.g. `pi ... # 🔧 N …`).
- Visible tool cards put their action row inline with the card header; trailing activity attaches to the preceding visible message's action row when possible.
- Live temporary activity rows remain available while an agent is actively working; completed activity is represented by the wrench button on its owning message.

### Scope
- Stop rendering historical activity rows inside messages.
- Stamp an activity wrench button into each owning block's action buttons.
- Preserve live-completion behavior by moving completed live activity into the message wrench instead of an activity row.
- Keep visible-tool owners accessible through the same wrench affordance.

### Files
`src/client/activityView.js`, `src/client/activity.js`, `src/client/render.js`, `src/client/reftagActions.js`, `src/client/transcript.js`, `src/client/transcript.css`, tests, `tools/browser-check.mjs`, `docs/feature-inventory/20-transcript-reading.md`, `ARCHITECTURE.md`.

### Acceptance
Messages show no historical activity row; the wrench button sits inline with the byline between `#` and `…` and shows the tool-call count; clicking opens the activity drawer; static, activity, and 390/1280 browser checks pass.
