Journal imported read-only history into the canonical store so pixip keeps a durable record that survives harness removal from the system.

### Context
Owner intent (recorded during the ticket-71 grill): harnesses change fast, and a session's frames should outlive the harness that produced them. V0 read-only attach deliberately serves from the driver per attach (stateless repaint, ticket 71) and does not journal; this ticket is the follow-up that makes imported history durable.

### Scope
- Import read-only session frames into the canonical SQLite store with exactly-once semantics per (session, record).
- Requires store dedupe (unique `(session_id, seq)` or equivalent), an import watermark per session (how far into the file we have imported), and a seq derivation stable across daemon restarts and file growth.
- After this ticket, reconnect/restart replay for read-only sessions can use the journal uniformly instead of re-reading the file.
- Update `docs/architecture/driver-boundary.md`: the line about read-only import entering the canonical store becomes true again, with the watermark mechanism recorded.

### Constraints
Live-session forwarding stays verbatim and untouched. Single-writer rules unchanged. Timing: after R1 (71/72) and ticket 68; natural slot is alongside R3 lifecycle or whenever a second harness driver or harness-removal risk makes durability urgent.
