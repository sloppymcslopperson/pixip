---
project: pixip
grilled: true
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

### Decisions

- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Staleness is measured from `SessionInfo.lastActivity` (epoch milliseconds; the JSONL header timestamp on disk, the live clock while attached, and index `createdAt` as the existing fallback) against `Date.now()` at request/render time. The boundary is inclusive (`now - lastActivity >= olderThanMs`). The ranges are `1 day` = 24 h, `5 days` = 5×24 h, `14 days` = 14×24 h, `1 month` = 30 days, and `all` = no age filter. This uses the field the dashboard already displays/sorts by and lets the shared pure predicate be tested around exact millisecond boundaries.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): A missing, null, zero, negative or non-finite `lastActivity` counts as stale for every finite range, so undated stopped sessions are not stranded as unarchivable except via `all`; a valid timestamp in the future has negative age and counts as fresh. `all` includes all stopped, unprotected sessions exactly as the old bulk action did.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): The additive API parameter is an optional JSON body field `olderThanMs`, a non-negative finite number of milliseconds. Omitting the body or `olderThanMs` preserves the old `all` behavior; when both `ids` and `olderThanMs` are present the hub applies both filters. Malformed JSON, a non-object body, non-string/non-array `ids`, or an invalid `olderThanMs` (string, negative, null, boolean, object, non-finite) returns 400 before any hub work.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): The client computes each range's targets with the same pure `staleArchive.js` policy and the existing newest-inactive-per-group/active/protected rules, then sends both the selected `ids` and `olderThanMs`; the hub filters again. This keeps group visibility policy client-side as before, makes `all` identical to the old selection, and ensures a stale request cannot archive a newer session via a race.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): The `archive stale` trigger appears when any stopped unprotected session exists; its menu always lists all five ranges with target counts, disables zero-target options, and shows the chosen range plus count in the confirmation sheet and result toast (`archived N · range <label>`). The menu is left-aligned with a viewport-bounded width so 390 px phones cannot overflow horizontally.
