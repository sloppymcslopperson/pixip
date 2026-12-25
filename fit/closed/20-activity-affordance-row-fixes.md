Anchor per-message activity rows inside the owning message, remove stale live rows when a session is idle, and simplify the summary-mode wording to `made with N tool calls`.

### Scope
- Render activity affordance rows inside the owning message block.
- Clear or hide live activity when snapshots or status updates show an idle session.
- Update summary-mode summary text and cover it in tests and docs.

### Files
`src/client/transcript.js`, `src/client/activityView.js`, `src/client/activity.js`, `src/client/render.js`, `src/client/session.js`, `src/client/sessionEffects.js`, `src/client/transcript.css`, `test/activity.test.js`, `tools/browser-check.mjs`, `docs/feature-inventory/20-transcript-reading.md`, `ARCHITECTURE.md`.

### Acceptance
Activity rows are part of their message block; no live row renders on an idle session after the last message; summary mode uses `made with N tool calls`; static, activity, and browser checks pass.
