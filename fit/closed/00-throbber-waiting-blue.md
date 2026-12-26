---
grilled: true
---

Change the waiting throbber/status dot color to blue so a session waiting on the user is visually distinct with a cool-toned cue instead of the current pink.

### Context

- `src/client/base.css` defines `--waiting: #ff9ecb` and `.dot.waiting { background: var(--waiting); animation: waiting-breathe ... }`.
- The waiting state comes from `awaitingUser` in `src/client/sessionInfo.js` (`waiting`), feeds `src/client/sessionView.js`, `src/client/session.js`, and `src/client/dashboardModel.js`/`dashboardList.js` row and project dots.
- Other state dot colors: busy `--warn` amber, idle `--ok` green, starting `--accent` purple, error `--err` red, stopped faint; waiting should become blue.

### Scope

- Replace the pink waiting throbber color with a blue that fits the dark palette (settle the exact blue token/value during implementation and record the decision; reuse an existing blue token or add a new one).
- Apply consistently wherever the waiting throbber is shown (session header dot, dashboard session/project dots, and any other element using the waiting color), keeping the existing animation and `prefers-reduced-motion` behavior unchanged.
- Update `docs/feature-inventory/10-dashboard-sessions.md` or other docs/tests that describe or assert waiting dot colors.
- Real browser pass at 390x844 and 1280x900 on the lane's own daemon.

### Acceptance

- Waiting status dots/throbbers render blue (not pink) everywhere waiting is shown; all other status colors remain unchanged.
- Readable contrast on the dark background and no layout/overflow change at 390 and 1280 (`document.documentElement.scrollWidth <= innerWidth`).
- `npm run check` green; no daemon restart/reload behavior changes.

### Decisions

- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Reuse the existing palette blue `--user: #7aa2f7` by setting `--waiting: var(--user)` rather than adding a duplicate hex; the waiting dot resolves to `#7aa2f7` (contrast about 7.23:1 on `--bg` #16141f and 6.77:1 on `--bg-soft` #1d1a29).
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Scope is the single `--waiting` token consumed by `.dot.waiting`, which covers the session header dot and the dashboard session-row and project dots; no other selector or other state token was changed, and `waiting-breathe` plus the `prefers-reduced-motion` opt-out are unchanged.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Update the three prose references to the old pink-red waiting dot (`ARCHITECTURE.md`, `docs/feature-inventory/10-dashboard-sessions.md`, `docs/feature-inventory/40-extension-ui.md`), rename the dashboard model test description from pink to blue, and add `test/waiting-color.test.js` guarding the blue token, animation and reduced-motion rule.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Verification used the lane's own daemon `node bin/pixip.ts --data-dir ./tmp/lane --port 0 --pi test/fixtures/fake-pi.mjs` driven in Chromium at 390x844 and 1280x900, asserting computed `rgb(122, 162, 247)` for header/project/row waiting dots, unchanged green idle dots, preserved `waiting-breathe`, and `scrollWidth <= innerWidth` on session, dashboard and project pages; the full check remains held for the coordinator's serialized slot.
