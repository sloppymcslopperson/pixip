---
project: pi-harness
grilled: true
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

### Decisions

Grilled with the owner before implementation:

- Keep `askWithPanel` exported as `askWithPanel(ctx, questions, signal, panelOptions?)` accepting a `PanelContext`-compatible context and optional shared-client options (`channel`, `env`, `fetch`, etc.) for tests; production `execute` passes only `ctx` and `signal` so the shared client uses its default resolution.
- Direct-channel test seam uses explicit `{ env, fetch }` options on the panel path, asserting `/api/extension/ui` bearer-auth POST and action decoding.
- Abort resolves `undefined` through the shared client and decodes as `lost` (closed without an answer), preserving `decodePanelValue`; explicit cancel action remains `cancelled`.
- Declare `"pixip-panel": "0.1.0"` in `pixip-questionnaire` dependencies.

### Implementation notes

- `extensions/pixip-panel/package.json` gained `main`/`types`/`exports` pointing at `./src/index.ts` so importing the workspace dependency as `pixip-panel` resolves in Node and TypeScript. No client protocol or source behavior changed.
- Verified with `npm run check --workspace pixip-questionnaire` and full root `npm run check` (673 tests plus all workspace checks; scripted browser check skipped because `PIXIP_CHROME` is unset).
