---
project: pixip
---

Replace the dashboard's single `archive inactive` bulk action with a dropdown/menu for stale sessions offering `1 day`, `5 days`, `14 days`, `1 month`, and `all` (inactive), so bulk archiving can be filtered by age while keeping the existing newest-inactive-per-group and protection rules intact.

### Context

- Today `src/client/dashboardList.js` renders one `archive inactive (N)` button wired to `archiveInactive(targets)` in `src/client/dashboardSettings.js`, backed by `POST /api/sessions/archive-inactive` and `hub.archiveInactive` (`src/hubStore.ts`).
- Active/running and protected sessions must never be archived by any option. The existing archive-inactive policy (including leaving the newest inactive session in a cwd group whose sessions are all inactive) must continue to apply per option.
- "all" should preserve the current archive-inactive selection semantics.

### Scope

- Replace the single archive-inactive control with a clearly labelled `archive stale` dropdown/menu containing `1 day`, `5 days`, `14 days`, `1 month`, and `all`.
- Define staleness from session last activity; settle the exact field/clock, inclusive boundary, and missing-`lastActivity` behavior during implementation and record the decision in the ticket (agent-decided unless the owner answers).
- Extend `POST /api/sessions/archive-inactive` with an additive optional age/threshold parameter and filter hub targets by age; a request without the parameter must behave as `all` for backward compatibility.
- Show the chosen range and target count in the existing confirmation/undo flow, with sensible disabled/zero-target states; keep the control phone-first and usable at 390 and 1280 without horizontal overflow.
- Update `docs/feature-inventory/90-host-protocol.md`, `docs/feature-inventory/10-dashboard-sessions.md`, and tests.

### Acceptance

- The menu exposes `1 day`, `5 days`, `14 days`, `1 month`, and `all`; each option archives only matching inactive, unprotected sessions and respects the newest-inactive-per-group policy.
- `all` archives exactly what the old archive-inactive button did, and a no-parameter API request stays compatible.
- Confirmation/undo feedback reports the selected range and archived count.
- Tests cover boundary ages around 1 day, 5 days, 14 days, and 1 month, missing `lastActivity`, protected/active sessions, and invalid API parameters.
- Real browser pass at 390x844 and 1280x900 verifies the dropdown opens, selects, confirms, and `document.documentElement.scrollWidth <= innerWidth`.
- Full `npm run check` green; no daemon restart or reload behavior changes.
