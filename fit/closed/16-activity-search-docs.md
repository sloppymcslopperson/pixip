---
depends_on: "14-activity-drawer"
grilled: true
project: pixip
commit: "01de4a2"
---

Route search hits for elided thinking/tool/bash entries into the owning activity drawer, and document and browser-verify the whole noise-reduction leg end to end.

### Decisions
- Search keeps its existing thinking and tool-call/output toggles and still searches the session JSONL server-side.
- Clicking a search hit for a block now visible in main chat jumps to that node in `#log` as before.
- Clicking a search hit for an elided entry resolves its owning message/activity item through the activity model, opens the drawer on that owner, expands the matching activity entry, scrolls it into view, and applies the existing hit highlight. If multiple items share the hit entry, expand the right item.
- If the owning message/entry is outside the loaded transcript window, keep the existing search preview fallback instead of forcing a history load.
- Search previews continue rendering thinking/tool/bash content for older entries.
- Documentation and feature inventory describe the new behavior without contradicting existing owner-approved rules.

### Scope
- Update `src/client/search.js` (and any small helper in the activity model) to map result ids to visible nodes or activity owners/items and drive drawer open/expand/scroll.
- Ensure `.search-hit` flash works inside the drawer and clears as usual.
- Update `ARCHITECTURE.md` (transcript/live thinking/inline surface area) with the activity grouping, visible-tool default-elided policy, drawer slot and second scroll container, live auto-follow, turn-end message-sent state, and search behavior.
- Update `docs/feature-inventory/20-transcript-reading.md` (current-state inventory) to match the new transcript/drawer behavior; update any other current-state docs that describe thinking/tool cards inline if needed.
- Add or extend scripted browser coverage in `tools/browser-check.mjs` if the existing harness supports it; otherwise record the exact agent-browser commands and observations in the ticket.

### Browser verification
Drive a real daemon with the browser tool at 390x844 and 1280x900:
- Toggle between icon-row and single-summary affordance modes from the chat overflow menu; preference persists across reload.
- Main chat shows prose and visible `show_image_to_user` image cards only; thinking/tool/bash content is absent inline.
- Click a historical activity row, verify the drawer opens with collapsible entries and internal scroll, switch to another message, and close it.
- With the drawer open, type and send/steer from the composer (or confirm composer focus/submit remains usable) while the activity log stays visible.
- During a live turn, click the temporary activity row, watch thinking/tool/bash stream and auto-follow; after the final message verify the `message sent` indicator and close button, and that the drawer stops following.
- Search for a thinking/tool/bash term with the matching search toggle on; click the hit and verify the drawer opens the owning message and scrolls to the matching entry.
- Confirm `document.documentElement.scrollWidth <= innerWidth` at both widths and that the capped drawer leaves transcript visible.

### Acceptance
- Search hits for elided content open and focus the correct drawer entry; visible hits still jump in `#log`; unloaded hits preview.
- Both affordance modes and the drawer flow work in a real browser at 390 and 1280 with no horizontal overflow.
- Documentation updated; full `npm run check` green (this is the last ticket of the leg, so run the full suite, not `test:fast`).

### Files
`src/client/search.js`, activity model/helper, `ARCHITECTURE.md`, `docs/feature-inventory/20-transcript-reading.md`, possibly other current-state docs, `tools/browser-check.mjs`, tests.
