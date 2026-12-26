---
grilled: true
---

Add an admin options TOML that sets program defaults, including the pending-UI timeouts, with CLI flags overriding it. This is the settings file requested during the panel UX work; it should not be confused with the existing `pixip.json` command-policy file.

### Proposed shape

- Location: `<data-dir>/pixip.toml` (same root as sessions, pid, log; isolated per instance). Create a commented example only when missing.
- Read once at daemon startup/restart; no hot reload.
- Precedence: TOML defaults < CLI flags.
- Start with pending UI, then expand to other program defaults only when needed:

```toml
[pending_ui]
timeout_ms = 18000000
open_timeout_ms = 36000000
more_time_ms = 120000
reask_reply_ms = 60000
```

### Decisions

Owner answers (questionnaire, 2026-04-22); these resolve the three open questions:

- Parser: add a TOML dependency. `smol-toml@^1.9.1` is now the only new
  runtime dependency; parsing/validation stays in one module (`src/optionsFile.ts`)
  so it can be ported or replaced later.
- Malformed file: fail startup, naming the file path. No silent fallback to
  defaults; unknown keys and wrong types are startup errors too.
- Key scope: pending UI plus program settings. Supported keys are `host`, `port`,
  `idle_ms`, `title_model` and the `[pending_ui]` table (`timeout_ms`,
  `open_timeout_ms`, `more_time_ms`, `reask_reply_ms`).

### Implementation

- `src/optionsFile.ts`: `OPTION_DEFAULTS`, `parseOptionsFile()` (path-carrying
  errors), `loadOptionsFile()` (seeds a commented example with `wx` when
  missing, never overwrites), `withOptionsFile()` (defaults + file layer).
- `bin/pixip.ts`: only `run`/`daemon`/`restart` read the file, before flag
  parsing, so explicit flags win. Added `--pending-ui-reask-reply-ms` (the hub
  already had `reaskReplyMs`) and wired it through `serveArgs`/`Hub`.
  `PIXIP_TITLE_MODEL` still beats the file, like a flag.
- Restart genuinely re-reads the file: `serveArgs` stores only flags that were
  actually on the command line in `pixip.state.json`, so file-derived values are
  no longer frozen into a restart. A restart from an older state file keeps the
  old materialized args once.
- `README.md` and `ARCHITECTURE.md` document the file, the keys and precedence.

### Tests

`test/options-file.test.ts` covers valid/full/empty documents, malformed TOML,
unknown keys, wrong types and ranges, missing-file example seeding (and not
overwriting a bad file), the defaults+file merge, file values applying on
daemon start, an edited file applying on `pixip restart`, CLI-wins precedence,
and startup failure naming the path. Full `npm run check` is green.

### Acceptance

- Admin can set the pending-UI defaults without CLI flags.
- CLI flags still win over the file.
- Malformed or unknown keys are reported with the file path.
- `ARCHITECTURE.md` / `README.md` document the file and precedence.
- Tests cover precedence, missing file, valid file and malformed values.
