---
grilled: true
project: pixip
---

Collapse `agent_list` and `agent_send` into one `agents` tool with an `action` parameter (`list` or `send`), so the agent tool list has one entry and one prompt-guideline group for pixip's agent-comms surface instead of two.

### Context
`extensions/pixip-agents/src/index.ts` registers two tools, both thin clients for `${PIXIP_DAEMON_URL}/api/agents`. Every registered tool's name, description and schema stays in the agent's prompt, so a resource with two verbs pays for two entries and splits its usage guidance.

### Scope
- Register one tool (suggested name `agents`; pick the final name during grill with owner) in `extensions/pixip-agents` with `action: "list" | "send"`.
- `list`: preserve the current filters (`all`, `cwd`, `repo`, `state`, `query`) and result shape (agents, count, self first, URLs, `lastDelivery`).
- `send`: preserve the current required fields (`target`, `message`), delivery ack, and sender defaulting (`PIXIP_SESSION_ID`, then `local-shell`).
- Schema: flat object with required `action`, per-action optional fields documented in descriptions, and validation errors that name the action and the missing/unknown field (e.g. `action "send" requires target and message`, `action "list" does not accept message`).
- Merge the two `promptSnippet`/`promptGuidelines` sets so the discoverability and no-wait/no-receipt rules survive prominently.
- Keep `agents.ts` API (`runAgentListTool`, `runAgentSendTool`, error classes) callable; only the Pi registration surface changes.
- Update docs and help: `extensions/pixip-agents/README.md`, `README.md`, `docs/feature-inventory/97-agent-comms.md` (or the current agent-comms area doc), and any CLI/docs mentions that name the tool.

### Acceptance
- Exactly one tool is registered by `pixip-agents`; listing and sending work with their current semantics and outputs.
- Invalid/mismatched action + field combinations return actionable errors, never a crash.
- Existing extension tests are updated for the new schema; add cases for wrong action, missing required fields and ignored foreign fields.
- `npm run check --workspace pixip-agents` and full `npm run check` green (browser check only if client rendering changes).

### Constraints
No hub or REST changes: this is tool-surface consolidation only. Do not weaken the documented send semantics (stopped attaches, archived restores, busy steers, immediate ack, no auto receipt).

### Decisions
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): tool name is `agents` with `action: "list" | "send"` — matches the ticket's suggested name and keeps the action vocabulary short.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): cross-action fields are rejected with errors naming the action and field (e.g. `action "list" does not accept message`, `action "send" does not accept state`), matching the ticket's schema examples; unrecognized extra fields are ignored so future/foreign keys do not crash execute.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): the flat schema keeps all fields optional except required `action`, with per-action descriptions; execute validates action/field combinations (including types) so direct callers and Pi both get actionable errors rather than a crash.
