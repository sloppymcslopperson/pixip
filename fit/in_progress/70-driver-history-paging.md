The Pi driver reads an existing native Pi/Pi-Bolt session JSONL file read-only and emits its history as normalized protocol-v0 frames, paged newest-first in bounded windows. No child process is spawned and nothing is written.

### Context
Driver-owned history paging per `docs/architecture/driver-boundary.md`: read-only import goes through the driver, so no harness dialect reaches core. **Pi-Bolt is the primary harness** (pixip dogfoods Pi-Bolt; per the plan, all Pi/Pi-Bolt differences live in this one bundled driver); plain pi is secondary. Grilled against ground truth: 368 real session files from the prototype's data dirs, plus freshly scripted-model-generated files from both Pi-Bolt 1.6.0 (Pi 1.10.0) and pi 1.11.0. Verified: both write session schema version 3 with an identical record taxonomy (same kinds, message roles, toolResult fields), so one reader serves both; integration fixtures should run against Pi-Bolt when available, plain pi otherwise (`ResolveBinary`), and the reader must not assume either dialect beyond the shared schema.

### Record inventory (verified against real files)
`session` (header: schema version, cwd) · `session_info` (name — present in every real file) · `model_change` · `thinking_level_change` · `message` with roles user / assistant (content: text, thinking, toolCall, image) / toolResult (toolCallId, toolName, content, isError, durationMs) / system / bashExecution (command, output, exitCode, cancelled, truncated) · `compaction` (summary) · `context_edit` (targetId, replacement) · `custom` / `custom_message` (extension entries) · unparsable trailing lines.

### Mapping decisions
- `message` role user → `message.start` + one full-text `text.delta` + `message.end`; ids `u-<record id>`. Assistant → `message.start` + `thought.delta`/`text.delta` (one per content block, full text) + `message.end`; toolCall blocks emit `tool.start` after `message.end`, in content order. Deltas are additive chunks, so one full-text delta is a legal replay of the live stream shape.
- `message` role toolResult → `tool.end` (call_id from `toolCallId`, status from `isError`, summary via the existing `extractToolResultText` with `toolName` fallback) — same fields the live path emits.
- Assistant `stopReason: "error"` → `error` event with `errorMessage` (tolerate missing).
- `system` messages: skipped, same as the live path. `bashExecution`, `compaction`, `context_edit`, `custom`, `custom_message`, `model_change`, `thinking_level_change`, `session_info` and unknown kinds: raw normalized events carrying the original record type and full payload, same rule as the live path's unmapped kinds. `session` and `session_info` additionally feed the metadata probe.
- Image content blocks are skipped in v0 and this is a recorded gap: whole-frame passthrough would duplicate megabytes into the journal, and proper handling is the R5 asset service (extract → asset ref). No other content type is dropped silently.
- No synthesized `agent.start`/`agent.end`/`session.ready`: the file has no turn-boundary records and the read path owns no live agent; ticket 71 owns status for read-only sessions.
- `context_edit` replays as raw only; mutated-entry semantics (replacement of prior entries) are out of scope and noted as a limitation.

### Paging
Cursor is the record ordinal from the file's end. Each page request scans the file (append-only JSONL; O(n) per page is acceptable v0), selects the newest window of records not yet served, and parses only that window so memory is bounded by window size, not file size.

### Acceptance
- A scripted-model-generated session file yields the same normalized frame kinds, content, and order as the live path produced for the same turns (ids differ by design: reader ids derive from record ids and are stable across re-reads; the reader emits no incremental deltas). Verified against Pi-Bolt-generated files, and plain-pi files interchangeably.
- Paging from the newest window backwards covers every record exactly once: no duplicates or gaps at boundaries, consistent order within windows.
- Reading is read-only: `O_RDONLY`, mtime unchanged, no child spawned.

### Edge cases
Truncated/corrupt trailing line: stop at last good record, report it, don't fail the read. Header-only file: valid, minimal output; a completely empty file is rejected as not a pi session file (pinned in the implementation contract below). Unknown record kinds and unknown content block types: raw / skipped per mapping above, never fatal. Large files: memory bounded by window (verified with a generated large fixture). Future `session.version` above 3: parse anyway (records are self-describing) but surface the version in the metadata probe.

### Tests
Handcrafted miniature fixtures modeled on the real record shapes above; scripted-model integration tests generating files under a temp `--data-dir` with Pi-Bolt when resolvable (a tool-calling turn consumes two scripted responses — the follow-up model call after the tool result); a large-fixture paging test. No test reads the user's real session directory.

### Constraints
No core (hub/store/server) changes. No protocol growth beyond reusing v0 frames; any genuine addition gets recorded in `driver-boundary.md` in the same change. Fixture note for later tickets: real files also carry `custom`/`custom_message` extension records and inline images (R5).

### Implementation contract (pinned — do not deviate)
- New file `internal/driver/pi/history.go`; no changes outside `internal/driver/pi` and its `_test.go` files. Stateless, goroutine-free, no new dependencies, no path policy (data-dir containment is ticket 71's job, never the driver's).
- Exact API:
  - `func ReadSessionMeta(ctx context.Context, path string) (SessionMeta, error)` with `SessionMeta{ ID, Name, Cwd string; SchemaVersion int; FirstUserText string }`. `ID` is the session record's uuid; `Name` is `session_info.name`, falling back to first user text truncated at 80 runes; `FirstUserText` is the first user message's text.
  - `func ReadHistoryPage(ctx context.Context, path, sessionID string, before int64, limit int) (HistoryPage, error)` with `HistoryPage{ Frames [][]byte; NextCursor int64; HasMore bool; Warnings []string }`. `before == 0` starts from the newest record; `NextCursor == 0` means no more. `limit` counts **records** (default 200, max 1000; invalid → error, not clamping); all frames derived from one record always land in the same page. Frames are ordered oldest-first within the page. `Warnings` carries non-fatal notes (e.g. corrupt trailing line stopped the read early).
- Envelope: frames are complete `protocol.Event` bytes built like the live path's `emit` — `V = protocol.Version`, `SessionID` = the caller-supplied `sessionID` (never the file's uuid), `Seq` = monotonic from 1 within the page in emission order, `TS` = the record's own parsed RFC3339 timestamp (zero if absent — never `time.Now()`), `Extension` = the full original record bytes on every frame, translated or raw.
- Ids: user `u-<record id>`, assistant `a-<record id>`, tool calls use the `toolCall` content's own `id`. Reader ids intentionally differ from live-path ids; do not try to match them.
- Within one assistant record: `message.start`, then one delta per content block in content order (`thinking`→`thought.delta`, `text`→`text.delta`, full block text), then `message.end`, then one `tool.start` per `toolCall` block in content order. A `toolResult` record emits its `tool.end` at the record's own file position. A message whose content is only images still emits `message.start` + `message.end` with no deltas; image blocks emit nothing.
- File validation: first non-empty line must decode as a record with `type == "session"`, else error `not a pi session file: <path>`. Header-only file: valid; meta with empty `Name`/`FirstUserText`, empty history page. Completely empty file: the same not-a-session-file error. Corrupt trailing line: last good record wins, page ends there, `Warnings` notes it.
- Errors: `ctx` first parameter, wrapped with `%w`, no `context.Background()` inside. Read-only enforced with `os.Open` (never `os.OpenFile` with write flags); no child process anywhere in this code path.
- Test methodology (the acceptance comparison): generate a session with the scripted model under a temp `--data-dir`, collect the live path's frames, then read the file back and compare the two sequences by (event type + payload content: text/summary/status) at each position — normalized, not byte-for-byte; ids, seq, ts and extension bytes are expected to differ. Do not modify the reader to make ids match the live path. A tool-calling turn consumes two scripted responses. The large-file paging fixture is handcrafted JSONL lines (no real pi needed for that one); assert memory-bounded behavior via window size, not by measuring allocations.

### Working rules for the implementer
- The implementation contract above is binding: where it differs from what seems "reasonable", the contract wins. Do not redesign the API, add options, or generalize beyond what is written.
- Follow the repo Go rules in `AGENTS.md` (typed structs for JSON payloads — no `map[string]any`/`any` dodges; `context.Context` first on every I/O function; every error wrapped with `%w` or handled — never `_ =`; stdlib only, no new dependencies).
- A task is not finished until `./scripts/check.sh` passes in full (gofmt, `go vet`, golangci-lint with `.golangci.yml`, `gosec`, `govulncheck`, gitleaks, `go test -race`). Do not bypass the pre-commit hook; if a tool is missing, run `./scripts/install-tools.sh`.
- Every test uses its own `t.TempDir()` data dir; never point a test at a real session directory, and never run more than one process against one live session file.
- If something in this ticket is genuinely impossible as pinned (not merely inconvenient), stop and report the conflict with the exact section — do not silently deviate.
