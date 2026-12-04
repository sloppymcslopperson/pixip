---
completed: "2026-12-04"
---

A failed assistant turn was invisible: Pi ends a provider/transport failure with an assistant message that has empty `content`, `stopReason: "error"` and an `errorMessage`, and the client only rendered `content`, so selecting a blocked model (e.g. `muse-spark-1.3-contributor`, `iceman-contributor-free`) and sending a prompt painted nothing at all and looked like a hung model. Render the error as its own transcript block in both the history replay and the live `message_end` path, unwrapping the nested provider JSON message so the actionable sentence and console link are readable.

### Cause

`opencode-go` refuses both models with `400: Every provider serving this model trains on request data…` (reproduced with plain `pi --print`, so this is the provider/account state, not pixip). The TUI prints that message; pixip dropped it because `renderAssistant(content)` had nothing to paint and `renderMessage` ignored `stopReason`/`errorMessage`.

### Change

- `src/client/render.js`: `assistantErrorText()` requires `stopReason === "error"`, unwraps `prefix: {json}` via `body.message` and falls back to the raw text or "the request failed"; `assistantErrorBodyHtml()` / `assistantErrorHtml()` build the block; `renderMessage()` appends it for assistant messages.
- `src/client/transcript.js`: history replay (`htmlOf`) and the live `message_end` path append a `.block.assistant.error` block, also when a partial answer streamed before the failure.
- `src/client/transcript.css`: red left border and `pi` label, wrapped error text.
- `test/render.test.js`: error block, JSON unwrapping, raw-text escaping, and no block on a normal stop.

### Verification

- `npm run check` green (static gates, 600 tests, full suite and all five workspaces).
- Browser pass against a throwaway daemon (own port and `--data-dir`, since killed): session on `opencode-go/muse-spark-1.3-contributor`, prompt "say hi" renders the red error block live and survives a reload; screenshots at 390×844 and 1280×900, `scrollWidth === innerWidth` at both.
- Unblocking the models themselves is account work: enable "Allow paid endpoints that train on request data" in the opencode console.
