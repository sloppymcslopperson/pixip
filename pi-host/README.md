# pixip-pi-host

An embedded [Pi](https://github.com/earendil-works/pi) RPC host for pixip.

The host imports `@earendil-works/pi-coding-agent` in-process and serves Pi's
RPC v1 protocol on stdin/stdout, so pixip can stop spawning `pi --mode rpc`
without patching or vendoring Pi. It adds a startup `hello` record and a
`reload` command that stock Pi RPC does not have. Inline extension panels do not
use a host RPC method: extensions reach pixip's generic direct channel through
`pixip-panel`, so stock Pi and this host both work.

This package is a workspace member of the pixip repository. The root
`npm run check` includes it; the package can also be checked on its own from
this directory.

```bash
npm install                 # from the repository root
npm run check               # from pi-host/
npm run smoke               # real SDK, temp data dir, no model call
```

## Spawn arguments

The host accepts the arguments pixip already passes to `pi --mode rpc`:

| argument            | meaning                                                                         |
| ------------------- | ------------------------------------------------------------------------------- |
| `--mode rpc`        | Accepted and ignored. Only RPC mode exists here.                                |
| `--session-dir <p>` | Session directory passed to Pi's `SessionManager`. Relative to `process.cwd()`. |
| `--session <p>`     | Resume one JSONL session file. Relative to `process.cwd()`.                     |
| `--name <p>`        | Set the session name at startup through `appendSessionInfo()`.                  |

`process.cwd()` is the session cwd, exactly as it is for the `pi` child today.
Without `--session`, the host creates a new session in `--session-dir` (or Pi's
default session directory). Unknown arguments are errors on stderr; the host
exits non-zero without writing a partial protocol line.

## Protocol

Framing is strict JSONL: one JSON object per LF, one optional trailing CR
stripped. Split only on LF — U+2028/U+2029 are legal inside JSON strings.

The host is Pi RPC v1 plus these additions:

### `hello`

The first stdout record is:

```json
{ "type": "hello", "protocol": 1, "piVersion": "1.5.2", "capabilities": ["reload", "print-titles"] }
```

`protocol` is an integer, `piVersion` is the SDK version in use, and
`capabilities` lists protocol features beyond Pi RPC v1. `reload` adds the
`{"type":"reload"}` command that calls `session.reload()` for `/reload`;
`print-titles` declares the one-shot `--print` path used for automatic session
labels. The hub always treats Pi RPC v1 as baseline and gates optional extras on
these declarations.

All command, response, event and extension UI shapes are unchanged from Pi RPC.
The command surface also includes `reload`, and covers `prompt`, `steer`, `follow_up`, `abort`,
`clear_queue`, `get_state`, `get_entries`, `get_tree`,
`get_last_assistant_text`, `get_session_stats`, `get_available_models`,
`set_model`, `cycle_model`, `get_available_thinking_levels`,
`set_thinking_level`, `cycle_thinking_level`, `set_steering_mode`,
`set_follow_up_mode`, `compact`, `set_auto_compaction`, `set_auto_retry`,
`abort_retry`, `bash`, `abort_bash`, `new_session`, `switch_session`, `fork`,
`clone`, `get_fork_messages`, `set_session_name`, `export_html`, `get_commands`,
plus `get_messages` and a clean `shutdown` that responds, disposes the runtime
and exits 0. Unknown commands get a normal unsuccessful response.

`message_update` events use Pi's RPC transform: cumulative `partial` snapshots
are stripped and `toolcall_start` carries `id`/`toolName`. Extension failures
are emitted as `extension_error` records. The host never writes logs to stdout.

## Shared Pi state

The host currently uses the user's default Pi agent directory: existing
settings, auth, models, skills, prompt templates and the configured extension
set. It does not create a second config directory, change login, or copy
`auth.json`/`models.json`. Plugin and login isolation are deliberately later
work.

Built-in extension factories for MCP, codemode and tool search are installed
with the same names and replacement flags as the Pi CLI, so a user extension can
still take over any of them. `--session-dir` is the test isolation boundary; the
smoke script passes a temporary directory and never touches the user's sessions.

## Upgrading Pi

There are two Pi installs to keep in mind:

- **Managed `pi` (the system binary):** run `pi update`. The installer keeps
  the previous release under `~/.pi/agent/install/releases/`; the `pi` launcher
  reads `~/.pi/agent/install/current-version`.
- **The embedded SDK:** `@earendil-works/pi-coding-agent` is pinned in
  `pi-host/package.json` and the four extension `devDependencies`. Bump all
  five together, run `npm install`, then `npm run check` and
  `npm --prefix pi-host run smoke`.

Existing v3 session JSONL files load across these versions, and live children
keep their loaded SDK until they are stopped or respawned; new sessions and
reattaches pick up the new one. Pi 1.10 changed `SessionManager.open(path)`
without a `sessionDir` to create later `new_session`/`fork`/`clone` files in
`~/.pi/agent/sessions`. The hub therefore always passes `--session-dir` with
`--session`, and this host defaults a bare `--session` to the opened file's
folder, keeping every new session inside the pixip data dir.

## Boundary

The host speaks only to the pixip hub. The hub remains the only process that
owns the browser protocol; the host adds no server, no auth, and no client
surface. Inline extension panels arrive at the hub over the extension-to-hub
direct channel (`POST /api/extension/ui`), not as a host RPC method.
`src/protocol.ts` is the pure protocol loop (fake-runtime testable);
`src/runtime.ts` is the real SDK wiring.
