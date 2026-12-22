---
project: pi-harness
---

Refactor `pixip-questionnaire` to use the shared panel client for its A2UI transport so it no longer calls `ctx.ui.panel` directly or knows pixip's HTTP/env details.

### Change

- Add the shared `pixip-panel` workspace dependency and replace the local `PanelFn`/`PanelUi` casts and `askWithPanel` direct call with the shared client API.
- Preserve the existing transport order and results: panel through the shared client when available -> TUI custom UI -> sequential dialogs, with the same error/lost/cancel semantics and validation. Do not change surface construction, answer normalization, or model-facing text.
- Update the extension README to describe the shared client/direct pixip channel and that stock Pi or other hosts work when the extension and panel client are installed.
- Keep the package loadable in plain Pi/TUI/ACP without pixip env: no panel availability must leave TUI/dialog fallbacks exactly as before.

### Tests and acceptance

- Replace panel unit tests that stub `ui.panel` with injection of a fake `PanelChannel`/shared client; add a direct-env fake-fetch test proving the extension uses the direct channel.
- Keep coverage for explicit cancel, closed-without-answer error, malformed action, `more_info`, no-panel fallback, TUI, and dialogs.
- `extensions/pixip-questionnaire` check green and root `npm run check` green; no A2UI/hub/client protocol changes beyond consuming the new client.
