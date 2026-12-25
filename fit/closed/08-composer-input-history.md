---
project: pixip
grilled: true
---

Add `↑`/`↓` prompt history to the phone composer so a previous message can be recalled without retyping it, while preserving an unsent draft and never fighting the `/` command menu.

### Scope
- Add a small pure history model (bounded, most-recent-first, skipping empty/duplicate consecutive entries) and keep it device-local; do not write prompts to the daemon data dir.
- On `ArrowUp`/`ArrowDown` in the composer, when the command menu is closed and attachment/surface state does not own the key: move through sent prompts, keep an in-progress draft saved, and restore the draft when moving past the newest entry.
- Decide during grill whether history is per-session or global, whether slash/bash submissions are recorded, and whether it survives a page reload via `localStorage` or stays in memory.
- Preserve existing Enter/Shift+Enter, menu navigation, ref-tag and contenteditable-composer behavior; update the cluster map in `tools/check-client-imports.mjs` if a new composer module is added.
- Update `docs/TUI-parity.md` (input history row), `docs/feature-inventory/30-composer-input.md`, and add pure model tests plus a browser check if the key flow changes in `tools/browser-check.mjs`.

### Acceptance
- `↑` recalls the previous sent prompt at the caret, repeated `↑` walks older prompts, `↓` returns toward the draft, and leaving the field/draft restores what was typed.
- Menu-open `↑`/`↓` still navigates commands; typing after recall resets the history cursor.
- Unit tests cover bounds, duplicates, draft preservation and empty history; `npm run check` green, plus a manual browser pass at 390 and 1280 for composer behavior.

### Constraints
Client-only; no hub, wire or Pi changes. Keep the client import guard green and do not introduce a framework or build step.

### Decisions

- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): history is per logical session (keyed by `state.info.logicalId ?? state.info.id ?? state.sessionId`), not global, so recalling in one session cannot surface another session's prompts and `/new` keeps a stable session identity.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): accepted submissions are recorded, including plain prompts, slash commands, bash escapes and builtins that actually run/send; denied, blocked, empty and notice-only lines are not recorded.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): history survives a page reload in device-local `localStorage` under `pixip.composerHistory.<logicalId>`, never in the daemon data dir; storage failures (private mode/quota) fall back to in-memory history for the page.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): the durable list is capped at 50 newest-first entries, skips whitespace-only and consecutive duplicate entries, and compares trimmed text.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): `ArrowUp` only starts history browsing when the collapsed caret is on the first line of the composer (so multiline drafts keep normal caret movement); once browsing, both arrows walk history. Leaving the field restores the saved draft, except when the leave is a tap/click on the send control so the recalled text can be sent.
