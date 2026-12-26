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
