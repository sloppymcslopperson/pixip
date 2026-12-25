---
project: pixip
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
