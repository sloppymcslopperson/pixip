The hub can attach a client to an existing session file read-only — no live driver — and serve its history, paged newest-first, through the normal WebSocket path, with the shell reading it via the existing transcript surface. This completes the R1 story "read an existing session read-only": history is readable before (and without) the agent being live.

### Decision (owner, replaces the earlier journal-at-attach line)
Read-only sessions are **stateless replays** (Option A): every attach re-reads the newest window from the file via the driver's ticket-70 reader; reconnect = fresh repaint; "load older" pages by cursor. Imported frames are NOT journaled in v0. This amends `docs/architecture/driver-boundary.md` (read-only history paging is served from the driver on every attach, distinct from canonical-store replay) in the same change. Journaling stays a recorded future requirement — `backlog/62-readonly-import-durable.md` holds the owner's rationale (durable record surviving harness removal) and the watermark/dedupe machinery it needs.

### Scope
- Protocol: `AttachPayload` grows an optional `session` field (file basename under `<data-dir>/pi-sessions/`); absent = live session, backward compatible. New client command `history.before` `{session, cursor}`; new control event `history.window` `{cursor, has_more}` emitted after each served window. All additions recorded in `driver-boundary.md`.
- Hub: `Config` grows `HistorySource` (interface with `ReadSessionMeta`/`ReadHistoryPage`, hub-local mirror types wired in `cmd/pixip` to the pi package), `SessionsDir string`, and `LiveFile func() string` (wired to the pi driver's `Process.SessionFile()` from ticket 68). `Registry.Attach` gains the session-file parameter; a read-only attach: validates the basename (reject separators, `..`, anything not a plain filename), resolves it under `SessionsDir`, reads meta, refuses when the resolved path equals `LiveFile()` (exact match, no heuristic; if `LiveFile()` is still empty the check is skipped and the race is accepted and documented — R3's lease owns the real rule), then serves the newest window. The logical session id for a read-only attach is the file's session uuid (`meta.ID`), passed to the reader as `sessionID` and used in `attach.ack`.
- `attach.ack` for read-only sessions carries `state: "readonly"`; the shell branches on it.
- Shell: `?session=<basename>` opens a read-only session; composer hidden (no capabilities — ticket-56 gating); older windows requested via `history.before` and prepended; reader `Warnings` surface as notices. Read-only reconnect repaints (no cumulative-ack convergence; a read-only attach that is rejected — missing/unreadable file — shows a terminal error notice and stops retrying).

### Acceptance
- Attach to a scripted-model-generated session file: newest window paints on attach; older windows load on demand via `history.before`; `attach.ack.state` is `readonly`; no composer affordance.
- Reconnect mid-read repaints the newest window (fresh state, no duplicated text).
- Attaching to a missing or unreadable file yields a clean terminal error, not a hang and not a reconnect loop.
- Attaching to the live session's own file (after `get_state` has reported it) is refused with an explanatory frame.

### Edge cases
- Non-basename `session` values (separators, `..`, empty after trim): rejected before any filesystem use.
- File shrinks or grows between pages: the reader's existing guards apply; cursor beyond file end serves an empty page.
- Corrupt mid-file or trailing lines: reader warnings become shell notices; never fatal.

### Tests
Hub tests with a fake `HistorySource`; WS attach tests for both session kinds; refusal test with a fake `LiveFile`; shell tests per the existing `web/tests` pattern for open-read-only, load-older, repaint-on-reconnect, and terminal error.

### Constraints
Live-session behavior unchanged (verbatim hot path, cumulative ack, journal replay). No store changes (Option A). No `--data-dir` path policy in the driver — basename validation lives in the hub. Follow the repo working rules; `./scripts/check.sh` is the finish line; the contract decisions above override anything that seems more "reasonable".
