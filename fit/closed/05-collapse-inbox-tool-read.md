---
grilled: true
project: pixip
---

Collapse `inbox_send` and `inbox_report` into one `inbox` tool with an `action` parameter, and add `list` and `read` actions so an agent can access inbox messages (including by `[pixip-ref=inbox/<id>]` ref) from the tool it already knows about. This also closes the discoverability gap where nothing in the agent's tool list says how to resolve an inbox ref.

### Context
`extensions/pixip-inbox/src/index.ts` registers `inbox_send` and `inbox_report`. The extension README explicitly notes the tool does not list or read messages yet, and an agent handed `[pixip-ref=inbox/<id>]` has to discover the offline CLI `pixip ref '[pixip-ref=inbox/<id>]'` from repo docs or source. `src/refResolve.ts` already resolves inbox refs from `<data-dir>/inbox.json` with `InboxStore.all()`/`tombstones()`.

### Scope
- Register one tool (suggested name `inbox`) with actions `send`, `report`, `list`, `read` (confirm action set and name during grill).
- Preserve `send` semantics and params (`subject`, `body`, `purpose`, optional `reportName`) and the current purpose/usage guidance (including "do not use instead of a blocking questionnaire").
- Preserve `report` semantics and params (`action` new/write/add_asset/remove_asset/show; note the nested report action name vs the tool action — choose unambiguous field names during grill, e.g. tool `action: "report"` plus `reportAction`, or a `report` sub-object).
- `list`: return inbox summaries (id, subject, purpose, sender, status, createdAt, read/archived flags, report attachment); support unread/archived/all filters; do not mark anything read.
- `read`: accept full `[pixip-ref=inbox/<id>]` tag or bare id (also short unique id prefix if cheap), return subject, purpose, sender, time, body up to the standard cap with truncation note, and whether archived/deleted/unknown; offer a mark-read option or keep read non-mutating by default — decide during grill.
- `read` must work when the daemon is up via `PIXIP_DAEMON_URL` (GET `/api/inbox` or a dedicated route) and offline from `--data-dir`? Decide the offline story during grill; at minimum document which one the extension uses and keep the hub-transparency rule (extensions talk REST/CLI, no private API).
- Schema validation errors name the action and missing/unknown fields; no crash on bad input.
- Update `extensions/pixip-inbox/README.md`, `README.md`, `docs/reftags.md`, and `docs/feature-inventory/` refs/inbox docs to show the tool path alongside `pixip ref`.

### Acceptance
- One tool registered by `pixip-inbox`; send and report keep their current behavior and results.
- `inbox({action:"list"})` shows messages; `inbox({action:"read", ref:"[pixip-ref=inbox/<id>]"})` and bare-id form return the message body and metadata.
- Unknown/archived/deleted refs give a clear result or error matching `pixip ref` semantics, not a crash.
- Extension tests updated and extended; `npm run check --workspace pixip-inbox` and full `npm run check` green (browser check only if client rendering changes).

### Constraints
No new private Pi extension API; keep the hub-transparent REST/CLI boundary and the `PIXIP_INBOX_TOKEN` bearer handling. Do not change the inbox data model unless a route genuinely needs it; prefer reusing existing `GET /api/inbox` and the shared ref grammar in `src/reftags.ts`.

### Decisions
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): One tool named `inbox` with a required `action` of `send` | `report` | `list` | `read`; the legacy `INBOX_SEND_TOOL`/`REPORT_TOOL` constants remain exported for callers. Follows the merged `agents` tool convention.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): The nested report action field is `reportAction` (top-level fields `name`, `html`, `existingHtml`, `path`, `filename`, `asset` stay flat) so it never collides with the tool `action`. Per-action field ownership is validated (`action "list" does not accept ref`); unrecognized extra fields are ignored. `inbox({})` prints the tool help and `inbox({action:"report"})` prints the report help, preserving the old report tool's no-argument help behaviour.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): `list` exposes `filter` (`all` default, `unread`, `read`), `archived` (boolean, lists archived instead of active) and `purpose`, mirroring `GET /api/inbox`. It returns summaries without bodies in `details` (body stripped) and performs only GETs, so it never marks anything read.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): `read` parses `ref` with the shared `parseRefTag` grammar from `src/reftags.ts` (full tag, bare id, or unique id prefix), returns metadata plus the body capped at 4096 chars with the same truncation note as `pixip ref`, and is non-mutating by default; `markRead: true` is the opt-in POST to `/api/inbox/:id/read`. Deleted, unknown and ambiguous refs return clear tool errors matching `pixip ref`.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Offline story — the extension stays a pure REST client that requires `PIXIP_DAEMON_URL` and never reads `inbox.json` or guesses a data dir; with the daemon down it returns an actionable error pointing at the offline `pixip ref` CLI, which is documented as the offline path.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): To distinguish deleted from unknown refs through REST without changing the inbox data model, `GET /api/inbox` with `all=1` also returns `deleted` tombstones (from the existing store); the extension's `read` reuses that one route for archived and deleted lookup.
