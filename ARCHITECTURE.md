# Architecture

Goal: a supervisor plus a browser client for `pi --mode rpc`, small enough to
port to Rust without redesign, and fast enough that the UI never feels like a
remote terminal.

## Invariants

1. **No PTY, no terminal emulation.** The unit of data is Pi's structured record
   (message, delta, tool execution, UI request), never a byte stream of screen
   cells. This is what removes tmux-shaped impedance.
2. **Events are never re-encoded.** `src/rpc.ts` parses a line to correlate
   responses, then hands the _original string_ to the hub. The hub splices it into
   `{"t":"event","ev":<raw>}`. In Rust this is `serde_json::value::RawValue`; the
   hub never builds a value tree for the hot path.
3. **Pi's JSONL files are the source of truth.** The hub keeps process state, not
   conversation state. Restart the hub, or detach an idle session, and
   `--session <file>` brings it back.
4. **Bounded memory.** No transcript history server-side: the client gets a
   snapshot from `get_entries` and then deltas. Tool output is forwarded once, not
   retained.
5. **Plugin transparency.** The hub spawns the real `pi` binary with the user's
   own settings. No shims, no plugin rewrites, no private extension API. An
   extension that calls `ctx.ui.confirm` gets `extension_ui_request` on stdout,
   which the phone answers, which goes back as `extension_ui_response`. That path
   is exercised today (the smoke test observes extension UI requests arriving over
   the socket). Blocking UI requests (`select`, `confirm`, `input`, `editor` from Pi,
   plus synthetic `panel` requests from the direct extension channel) are cached
   on the live session and replayed to a reattaching client before its snapshot, and written to
   `<data-dir>/pending-ui/<logical-id>.json` the moment they arrive (atomic
   temp file + rename). Direct extension panels use the same cache and wire
   shape via `POST /api/extension/ui` (see Direct panel channel below). The
   record is removed when the request is answered, cancelled, re-asked or
   dismissed; a Pi-origin request survives a stop, child exit, crash or hub
   restart because the question was never answered, while a direct-origin
   `live` record is ignored after restart because its HTTP request is gone.
   After a hard restart an unanswered Pi request comes back as the same re-ask
   card, worded “still waiting” instead of “timed out”; a request the live
   child still holds is replayed from the in-memory cache only, never
   duplicated from the record. Panels report their in-progress draft to the
   hub (`ui_draft`, debounced), so a recovered card carries the unsent answer.
   Timeout is owned
   by the hub, not by A2UI or the extension: a request waits 5 hours with no
   browser attached and 10 hours while one is attached
   (`--pending-ui-timeout-ms` / `--pending-ui-open-timeout-ms`, `0` disables;
   `<data-dir>/pixip.toml` can set both, see Options file below).
   On timeout the hub sends `cancelled: true`, asks the agent whether the
   request should be offered again on resume, waits 60 seconds for a YES/NO
   (default yes), and records the raw request under
   `<data-dir>/pending-ui/<logical-id>.json`. Reopening the session shows a
   read-only re-ask card; the button prompts the agent to issue the same call
   again. A live pending request or a recorded re-ask (even for a stopped
   session) sets `SessionInfo.awaitingUser`; the header subtitle says
   `waiting for you` with a pink-red dot, and dashboard rows use the same dot.
   `error` outranks waiting, which outranks `idle`, `busy`, `stopped` and
   `starting`; both status and sessions frames are refreshed when it changes.
   The client renders active requests in a collapsible inline surface
   between `#log` and the composer, not as a modal: history stays scrollable,
   the composer is hidden while any blocking request is up, and a second
   pending request is queued behind a Replace banner. App-owned sheets stay
   modal.
6. **Isolation for development.** `--data-dir` sets `--session-dir`; nothing in
   `~/.pi/agent/sessions` is read or written by tests.

## Security model

pixip is a local control surface for real Pi sessions, so the model is thin at
the bind layer and deliberate at the request layer. Two owner-approved rules
shape it (`closed/00-agents-rule-approvals`):

- **Loopback by default.** A non-loopback bind is an explicit opt-in that logs a
  warning. There is no authentication today; that is the current posture, not a
  target, and it may not be cited to skip security work.
- **Seams, not walls.** pixip's own model must not interfere with, and must
  facilitate, a user adding their own authentication on top of it, and with
  sandboxing the daemon, the Pi children or the browser.

### Cross-site guard

Any web page can reach a loopback port, so the HTTP and socket layers carry a
guard that assumes no authentication exists but refuses cross-site browser
traffic:

- The daemon mints a 32-byte CSRF token at startup and injects it into the
  served `index.html` as `<meta name="pixip-csrf">`, next to the reload nonce. A
  cross-origin page cannot read the page, so it cannot read the token.
- `/ws` requires `?csrf=<token>`; REST mutations (POST/PUT/PATCH/DELETE)
  require `x-pixip-csrf`.
- A request is refused when `Origin` is present and either its host differs from
  the request's `Host` or the token does not match (`timingSafeEqual`). A request
  with **no** `Origin` is a native client (CLI, curl, tests) and is allowed:
  browsers always send `Origin` on cross-site requests, so an absent `Origin`
  cannot be cross-site browser traffic.
- Refusal happens before any hub work and returns 403; the token is never
  logged. `X-Forwarded-Proto`/`X-Forwarded-Host` are never consulted by this
  guard: they only feed the informational public-origin display described under
  Agent discovery, and are kept in memory, never written to disk.

This is not authentication. It is the floor that makes "no auth" survivable on
loopback, and the place a real scheme plugs in (bind, Origin/CSRF checks,
headers, a proxy in front).

### Direct extension capability token

The direct panel endpoint is server-to-server, so it uses a per-child
capability instead of the browser CSRF token:

- `hubLive` mints a random 32-byte hex token for every spawned Pi child and
  injects it as `PIXIP_SESSION_TOKEN` (alongside `PIXIP_DAEMON_URL` and
  `PIXIP_SESSION_ID`). The hub keeps only the token-to-live-session map in
  memory; a `/new` rekey keeps the same child/token, and stop, child exit,
  respawn and shutdown revoke it. A new child always gets a fresh token.
- `POST /api/extension/ui` requires `Authorization: Bearer <token>` and resolves
  the session from the token, never from a body-supplied session id. Missing or
  unknown tokens return 401; a recognized token whose session is no longer live
  returns 409.
- The endpoint accepts no browser CORS/Origin relaxation. It sits behind the
  same cross-site guard as every mutating REST route, so a browser cross-site
  request is still refused while a native/extension request with no `Origin`
  passes. The capability token is not user authentication and does not replace
  the bind/Origin/auth seams above.
- Request bodies are capped at 1 MiB (413); malformed JSON or a method other
  than `panel` is 400. The `payload` is opaque to the hub: it is never parsed,
  validated or interpreted as A2UI, and is only serialized into the normal
  blocking `extension_ui_request` frame.

### Sandboxing

Nothing on the hub or spawn path may require a capability a sandbox removes:

- The runtime dir is an owned `XDG_RUNTIME_DIR`, else `<data-dir>/run`. `$HOME`
  is never written, and a read-only `$HOME` is a supported environment.
- The port is unprivileged, and the bind address is a flag rather than a baked
  default, so a proxy or restricted network namespace can sit in front.
- `--data-dir` is the only write root. The child inherits the user's own
  environment and Pi config, so it can be wrapped, restricted or run inside a
  container without pixip knowing.

## Options file

`<data-dir>/pixip.toml` holds admin program defaults for one instance. It is not
the command policy file (`pixip.json`): that one is per-session and restrict-only.
`src/optionsFile.ts` parses the file with `smol-toml` and validates every key.

- Supported keys: `host`, `port`, `idle_ms`, `title_model`, `public_url`, and the
  `[pending_ui]` table (`timeout_ms`, `open_timeout_ms`, `more_time_ms`,
  `reask_reply_ms`).
- Read once at startup/restart (`run`, `daemon`, `restart`); no hot reload.
- CLI flags win: `--host`, `--port`, `--idle-ms`, `--title-model`,
  `--public-url`, `--pending-ui-timeout-ms`, `--pending-ui-open-timeout-ms`,
  `--pending-ui-more-time-ms`, `--pending-ui-reask-reply-ms`.
- A missing file is filled with a commented example; a malformed file or an
  unknown key fails startup with the file path, before the daemon binds, rather
  than silently running on different timeouts.
- A detached daemon stores only the flags that were actually passed in
  `pixip.state.json`; `pixip restart` re-reads the file, so an edit applies on
  the next restart without freezing file values into the state.

## Live thinking

Pi streams reasoning as `message_update` records whose `assistantMessageEvent`
is `thinking_start`, `thinking_delta`, or `thinking_end`. Thinking is elided
from main chat: the live data path (`state.liveThought`, the derived
`live_thinking` frame, and the pure `thinkingStream.js` reducer) feeds the
current live activity owner and the shared activity drawer. In the drawer a
thought renders through the same `details.block.meta.thinking-indicator`
component, keeping line breaks, wrapping and ANSI styling as it streams;
reconnect restores the in-progress thought collapsed while a same-tab reconnect
keeps its open choice. A message with no thinking text leaves no empty thought
box behind.

The hub keeps one volatile buffer per attached session for the current assistant
message (`src/liveThinking.ts`): aggregate text by content block, capped at
256 KB newest-first, cleared at `message_end`, `tool_execution_start`, and
`agent_settled`, and never written to disk. The hot path still forwards the
original Pi record; only attach reads this buffer. After the snapshot the server
sends one derived `live_thinking` frame so a reloaded page can restore the
in-progress thought collapsed; a same-tab reconnect keeps its open choice.
Thinking events carry a monotonic sequence so buffered deltas already folded into
the derived frame are not appended twice. Completed thoughts are not replayed:
they come from the normal transcript snapshot.

## Activity grouping, drawer and search

`src/client/activity.js` is the pure, Node-tested grouping model shared by
snapshot and live paths. Visible human-readable boundaries are assistant
messages with non-empty answer text or an error, and visible tool results.
`isVisibleTool(name)` is the single visible-tool policy seam and contains only
`show_image_to_user`; unknown/future tools default to elided, bash is always
elided, and the visible image card stays in main chat. Thinking blocks,
non-visible tool calls/results and `bashExecution` entries are activity items:
a tool call and result merge by `toolCallId` in call order, item ids derive from
entry ids so windowing/full-entry replacement stays stable, and compaction,
branch summary and custom blocks remain inline without creating or splitting an
owner. Every boundary message owns the activity since the previous boundary;
tool-only/thinking-only assistant messages paint no empty bubble and their
activity attaches to the next boundary, while trailing unowned activity gets a
standalone wrench affordance. Entry-id lookups map search hits to the owning
owner/item.

Main chat renders only visible blocks, with the message action buttons inline
with the speaker byline. Each owner with elided activity gets a keyboard-
accessible wrench button showing its tool-call count in that action-button row,
selected state, and click-to-open-drawer behavior; visible tool cards carry the
same wrench in their summary. While a turn is live a temporary activity row at
the bottom of `#log` represents unowned live activity; the overflow menu toggles
its display, persisted at `pixip.activityAffordance` (default `icons`): a
wrapping row of compact chips (thinking/tool/bash, with accessible
name/status/duration labels) or one summary button (`agent is working · made 2
tool calls`). At a visible tool result boundary the visible card owns preceding
activity and the temp row resets to activity since the boundary; a steering user
message freezes the temp row into a trailing owner before the user block and
starts a fresh row after it; at the final
human message the temp row is replaced by that message's wrench, or remains a
trailing wrench when the turn settles without a human message. When a busy
snapshot arrives, its final trailing owner seeds the live row instead of staying
as a second transcript affordance; replayed tool starts dedupe by `callId`, and
same-tab reconnects preserve live drawer selection, expansion and follow state.

`#activity-drawer` is one shared slot between `#log` and the extension display/
blocking surfaces, inside `#session` and north of `#dock`. It is hidden until an
affordance or the live temp row is clicked; the composer stays visible and
usable, and extension surfaces keep their own slots. The drawer is content-sized
with a max-height cap leaving a transcript sliver, and its log is a deliberate
second scroll container (the only other internal scroll besides `#log`) while
`#log` remains the transcript scroll container. Entries reuse the collapsible
thinking, folded tool card and bash card HTML in model order; each entry is
individually collapsible and truncated items keep their entry id for `load
full` via the existing `entry` frame, updating in place without losing open
state or scroll position. Opening a historical owner never auto-follows a live
turn. Live owners auto-follow only while the reader is at the bottom; scrolling
up pauses follow and returning to the bottom resumes it. When the live owner
finishes, the drawer stops following, stays open and shows `message sent` with a
close button; clicking the selected owner again, the close button, or Escape
while focus is inside closes it. If the selected owner leaves the loaded
snapshot window the drawer closes cleanly.

Search keeps its server-side JSONL scan and thinking/tool toggles. Clicking a
hit for a visible block still jumps to its node in `#log`; clicking a hit for an
elided thinking/tool/bash field resolves the owning owner/item through the
activity model, opens the drawer on that owner, expands the matching entry,
scrolls it into view and flashes `.search-hit`. Multiple items sharing an entry
are disambiguated by field kind and snippet text. A hit outside the loaded
window keeps the existing full-entry search preview; previews still render
thinking/tool/bash content.

## Inline panel surface and A2UI

The inline surface is a dedicated slot between the transcript and the composer,
not a modal and not part of the append-only transcript. It is expanded by
default, collapses to its header, leaves `#log` as the transcript's only scroll
container (the activity drawer is a separate capped internal scroll slot),
queues a second blocking request behind a Replace banner, and is replayed from
the hub's pending-UI cache when a client reattaches. Only unanswered requests
replay; answered panels are dropped. Timed-out requests are stored separately
and appear as re-ask cards, never as a live Pi dialog. The composer is hidden
for every blocking method and an unsent draft is preserved; a submit while the
surface is up is refused. A2UI panels hide an in-panel `Text` node that repeats
the surface header title.

`src/client/panelHost.js` is the transport boundary. A renderer registers with
`registerPanelRenderer({ modes, mount })`; `mount(payload, api)` returns
`{snapshot, restore, destroy}`, and the host owns the frame, collapse, draft
`sessionStorage` (keyed by request id) and the fallback card. With no renderer,
or a payload that throws, the user sees a visible fallback instead of a blank
surface.

A2UI panels use `mode: "a2ui"` and an opaque payload
`{messages, surfaceId?, title?, mode}`. `messages` is the ordered A2UI v1.0
array; the surface id comes from the payload or the `createSurface` message. The
hub never parses A2UI: it forwards the payload and returns whatever action the
client sends.

`src/client/a2ui.js` is the only module that knows the renderer. It lazily
imports `src/client/vendor/a2ui.esm.js` on the first A2UI panel, so page load
never fetches it; the asset is 486 KB minified (~136 KB gzip) and committed with
its license and rebuild note beside it (`vendor/a2ui.README.md`, Apache-2.0).
The bundle pins `@a2ui/web_core` and `@a2ui/lit` 0.15.0, protocol `1.0`, Basic
catalog (`@a2ui/web_core/catalogs/basic/v1`); `tools/build-a2ui.mjs` rebuilds it
with a pinned `npx esbuild`, and CI only reads the committed output. Component
types are checked against the catalog before mounting, and unknown types or
processor errors produce the fallback card.

The action sent back is a JSON string with `name`, `surfaceId`,
`sourceComponentId`, `timestamp`, and a `context` whose `@path` bindings are
resolved from the data model, or `{cancelled: true}` for an explicit cancel. The
extension parses it; the hub treats it like any other `extension_ui_response`.

A2UI is data, not code: only catalog components render, strings are never
injected as HTML, media URLs go through the catalog's sanitizer, and custom
catalogs or model-generated surfaces are out of scope. Completed surfaces are
not written to session history; only a pending panel replays from the hub's
cache.

## Direct panel channel

Extensions in a stock Pi or Pi-Bolt process can present a blocking
opaque panel through the hub without a custom host RPC method:

- `POST /api/extension/ui` with JSON `{"method":"panel","payload":...}` and
  `Authorization: Bearer $PIXIP_SESSION_TOKEN`. The hub mints a unique
  `direct-<uuid>` request id and appends a normal pending-UI entry/frame with
  method `panel`, so the existing client panel host/A2UI renderer, collapse,
  draft sync, attach replay, Replace queue, `awaitingUser`, more-time and
  timeout paths are unchanged. Direct panels mix with Pi-origin dialogs in
  arrival order; multiple direct panels may be outstanding on one session.
- The HTTP connection stays open until the browser answers (`200 {"value":...}`),
  cancels or the request times out (`200 {"cancelled":true}`), the extension
  aborts/withdraws its request, or the child/session stops or shuts down. A
  withdrawn direct request broadcasts the silent `ui_withdraw` frame and is
  never recorded as a re-ask; its late browser answer is ignored. Every child
  exit, stop and hub shutdown settles all held direct waiters cancelled and
  clears their pending UI.
- Pi-origin `ui` responses still go to `live.proc.send({type:
"extension_ui_response",...})`; direct-origin responses resolve the held HTTP
  response instead and never send to Pi. Timeout still follows the existing
  hub-owned re-ask flow: direct requests resolve cancelled and broadcast
  `ui_timeout`, then the agent is asked whether to keep the request. Persisted
  records carry `origin: "direct"`; a restart ignores direct `live` records
  (the HTTP handler/extension call is gone) but keeps direct timed-out records
  for a later re-ask prompt. In-memory reattach while the extension is still
  waiting replays the panel and accepts the browser answer.

## Non-blocking display surfaces

`POST /api/extension/ui` also accepts `surface.show`, `surface.update` and
`surface.delete` with the same per-child bearer token, cross-site guard and
1 MiB body cap as the blocking `panel` method. `show` upserts and activates by
`surfaceId`; `update` replaces an existing surface and errors when missing;
`delete` is idempotent. The hub caps a session at 16 surfaces and 256 KiB per
serialized payload, returns immediately after accepting, and never writes
surfaces to Pi session history.

The hub owns the display cache per logical session, ordered most-recently-active
first. It persists to `<data-dir>/display-surfaces/<logical-id>.json` atomically,
survives hub restart, explicit session stop and child crash/exit, and is removed
on explicit delete or when the session leaves the board (archive/delete). A
reattach replays the whole cache as one `display_reset` frame; live changes use
`display_show`, `display_delete`, `display_active` and `display_state`.

The client renders the active surface in a dedicated `#display-surface` slot
between the transcript and the blocking `#surface` slot, so a non-blocking
surface and a blocking dialog coexist; the display never hides the composer or
sets `awaitingUser`. Multiple cached surfaces share one visible slot with a
compact tab/chip switcher in the header. The slot reuses `panelHost.js` and the
A2UI renderer, including lazy bundle loading and fallback cards.

Interactive components work on display surfaces: A2UI actions arrive as
`display_action`, and the hub delivers them to the session as a normal prompt
when idle or a steer when busy, formatted as a human summary plus the action
JSON in a fenced block. The surface stays live after an action until updated or
deleted. Input data-model changes sync through `display_draft` / `display_state`
so reattach and restart restore the in-progress state. The agent-facing
non-blocking tool mode is a follow-up ticket; this path is the direct extension
API.

## System Pi backend boundary

pixip spawns a user-provided system Pi or Pi-Bolt executable for every child.
There is no embedded Pi SDK and no `pixip-pi-host` package: configure the
executable through `--pi`, `PIXIP_PI`, or a `[pi].bin` pin in
`<data-dir>/pixip.toml`. Precedence is `--pi`, then `PIXIP_PI`, then
`[pi].bin`. With none configured, startup fails with an install/configuration
hint instead of resolving a global `pi` from `PATH`.

A `[pi]` table can also pin `version`, `pi_version` and `sha256`: a
missing/non-executable binary refuses startup, and mismatches warn clearly and
continue. The daemon remembers the executable fingerprint and warns on the next
spawn if `pi-bolt update`/`compile` replaced it after startup; every child gets
`PIBOLT_NO_AUTO_UPDATE=1`. These flags and pins select the executable, arguments
and update guard only, never which features the hub uses. See
[docs/pi-bolt.md](docs/pi-bolt.md) for the support matrix, runtime behaviour and
live acceptance run.

### Backend contract and capabilities

Every Pi-speaking child — stock Pi, Pi-Bolt, or another RPC v1 distribution — is
a plain subprocess with the same baseline contract and diagnostics, recorded as
`SessionInfo.backend`:

```json
{
	"kind": "rpc",
	"command": "/opt/pi-bolt/pi",
	"piVersion": "1.10.0",
	"distribution": { "name": "Pi-Bolt", "version": "1.6.0" },
	"versionSource": "probe",
	"capabilities": ["rpc-v1", "print-titles"],
	"compatibility": {
		"status": "compatible",
		"configPath": "/home/me/.pi/agent/models.json",
		"issues": []
	}
}
```

A distribution that names itself and its Pi version (today Pi-Bolt prints
`Pi-Bolt 1.6.0, Pi 1.10.0, linux-x64-baseline, JIT off`) is parsed so
`piVersion` is the embedded Pi version and `distribution: {name, version}` is
reported separately. `command` is the configured executable path; the hub never
guesses a brand from the binary name.

| capability     | source          | meaning / hub use                                                                                                  | without it                                                        |
| -------------- | --------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `rpc-v1`       | always baseline | Pi RPC v1 framing and command surface                                                                              | not a usable child                                                |
| `print-titles` | always baseline | one-shot `<command> --print --no-session --no-tools --no-extensions ...` is available for automatic session labels | skip the model title call, log once and use local `fallbackTitle` |

There is no `hello` handshake and no declared in-place `reload` capability:
every child gets `rpc-v1` + `print-titles`, and `/reload` always respawns a
child from its JSONL through the current spawn configuration. Extension panels
still arrive through the direct channel described above, not a host RPC method,
and join `select`/`confirm`/`input`/`editor` in the pending-UI cache and replay
path.

The Pi version comes from a cheap `<command> --version` probe run
asynchronously after attach with a 1 s timeout, cached per command path for the
daemon lifetime (success and failure). It never blocks cold attach, and failure
logs once while leaving the version unknown and the baseline capabilities
intact. Session diagnostics ride the existing `SessionInfo` on
status/snapshot/opened, `/api/sessions`, worktree session listings and reload
responses; the field is additive so `WIRE_VERSION` stays 1. The hub remains the
only process that owns the browser protocol.

### Pi version policy and `models.json` guard

Both Pi 1.10 (Pi-Bolt 1.6.0) and Pi 1.11 (stock Pi) are allowed as an
experimental mixed runtime, but compatibility is always decided from the
child's effective Pi version in the capability/version layer (`src/backend.ts`
and `src/modelsCompat.ts`), never from the executable name.

`models.json` entry types `classifier` and `image` require Pi 1.11.0+. The guard
reads the child's effective `<agent-dir>/models.json` (`PI_CODING_AGENT_DIR`
from the child environment, otherwise `~/.pi/agent/models.json`) without
copying, sanitizing or modifying it. Rules:

- Known `classifier`/`image` entries on a semver Pi older than 1.11.0: refuse
  the child spawn/attach with a clear error naming the config path, version and
  entries; Pi 1.10 never silently treats them as chat models.
- Known typed entries with no determinable version (probe failed/none): fail
  closed and refuse the child for the same reason.
- Known typed entries with a present but uncomparable version token (for
  example `fake-version`): log a warning and continue; diagnostics record it.
- Unknown/future entry types (anything outside `chat`, `classifier`, `image`):
  log a warning and continue, recording the issue in diagnostics.
- Missing `models.json`: compatible. Unreadable or malformed JSON: warn and
  continue (Pi reports its own config error).

When version-sensitive entries exist the cached `--version` probe is awaited
before spawn so an incompatible child is never started; other configs keep the
asynchronous non-blocking probe. The result is the additive
`SessionInfo.backend.compatibility`
`{status: "compatible" | "warning" | "blocked", configPath, issues}` diagnostic;
there is no config knob to bypass it. Once Pi-Bolt ships a matching Pi 1.11+
runtime, raise the pinned Pi minimum/support threshold, keeping the guard as a
general version-aware check.

Every Pi-speaking child is spawned through `src/spawnEnv.ts`: it copies the
inherited environment, drops `PI_SESSION_ID` and `PI_SESSION_FILE` (which
describe whichever Pi session started or restarted the daemon), and then applies
per-child values such as `PIXIP_SESSION_ID`, and sets
`PIBOLT_NO_AUTO_UPDATE=1` so a compiled Pi-Bolt install cannot auto-update under
a running daemon. The hub also injects `PIXIP_DAEMON_URL` (working RPC base) and
`PIXIP_PUBLIC_URL` (resolved browser-facing origin; configured > observed >
fallback, snapshot at spawn). Pi fills in its own session variables for its own shell tools,
so no child starts with another session's identity; config, provider auth, PATH
and proxy variables pass through untouched.
The CLI restart helper and `startDaemon` use the same helper, so a daemon started
from inside a Pi session is clean as well.

Measured on 2026-12-23 (Node 22.23.5, Pi-Bolt 1.6.0 / Pi 1.10.0
`linux-x64-baseline`, real extension set, temp data dir; full run in
[`tools/pi-bolt-acceptance.mjs`](tools/pi-bolt-acceptance.mjs)):

| metric                        | stock Pi-Bolt 1.6.0 | note                          |
| ----------------------------- | ------------------- | ----------------------------- |
| spawn to `get_state` (median) | 125-136 ms          | direct child spawn over runs  |
| daemon cold create / attach   | 205-226 ms          | `/api/sessions` create        |
| daemon reattach (stop/resume) | 0.2-0.4 s           | WebSocket snapshot after stop |

`/reload` respawns the child from JSONL; Pi 1.10 sessions are v3 and load under
Pi 1.11 too. The mixed-version policy keeps Pi-Bolt 1.10 usable as experimental,
while the version-aware `models.json` guard refuses classifier/image configs on
a Pi 1.10 child rather than letting Pi treat them as chat models (see Backend
contract above).

## Data flow

```
 phone browser                    hub (pixip)                     pi child
 ─────────────                    ───────────                     ─────────
 open /ws?session=<id> ──────▶  window()
                                  ├─ read JSONL tail ───────────┐ (200 entries or
                                  │                             ▼  256 KB, text capped)
 bytes ◀─ bounded window ────────┤
                                  ├─ spawn pi --mode rpc ───────▶  process
                                  ├─ get_state           ───────▶  session id
                                  └─ get_entries since=<leaf> ◀───  delta
 bytes ◀───── resume delta ──────┤
                                  │  stdout line (raw)  ◀────────  event
 bytes ◀── {"t":"event","ev":…} ──┤  (no parse/re-encode)
 {"t":"prompt","text":…} ───────▶ ┤─ prompt              ───────▶  command
                                                                    │
 {"t":"ui","id":…,"value":…} ───▶ ┤─ extension_ui_response ──────▶  ctx.ui
```

One child process per _attached_ session. `--idle-ms` detaches it; the list still
shows the session as `stopped` from the JSONL header, and opening it reattaches.

### Crash recovery

An unexpected child exit is not the same as an intentional detach. `stop`,
`shutdown`, archive/delete and `respawnSession` remove or replace the live entry
before closing the child, so their exit never reaches the recovery path. Any
other exit is a crash: `onExit` captures the child state first (busy turn, live
thinking, running bash, running tool, pending dialog), deletes the live entry
and schedules at most two automatic respawns from the same JSONL through the
normal `spawn` path, after 500 ms and then 2 s. Waiting sockets are adopted by
the replacement, so an open transcript keeps streaming. A child that keeps
exiting spends the budget and the hub stops with a terminal `error`; a child that
ran longer than 30 s before exiting gets a fresh budget. Opening the session or
sending a prompt is always a user-driven attach and cancels any pending retry.

When the captured state was unsettled, the crash is an interrupted turn, not a
silently idle session: `SessionInfo.interrupted` is set on the error status and
on the replacement, and `<data-dir>/interrupted/<logical-id>.json` records it
atomically so a daemon restart or a later attach still shows the marker. The
client paints one local transcript row with a single Continue action; `continue`
sends exactly one prompt (`The previous turn was interrupted. Continue from where
you left off.`) and clears the marker synchronously, so a second frame is
refused. Tools are never replayed. Archive/delete remove the marker; an
intentional stop keeps it, so reopening can still continue after a user attach.

Opening a session is a two-step paint. The hub reads the JSONL tail **before**
spawning (`src/hub.ts` `window()`): up to the last 200 entries, starting with
~256 KB of raw line bytes and growing the read like `earlier` (bounded at 4 MB)
until the window holds 200 entries with visible main-chat content or reaches the
file start. Each entry's text is truncated to 8 KB and marked `truncated: true`.
That snapshot goes out with `state: "stopped"` mapped to `starting`, so the
transcript is readable while the child boots; a live green/yellow session keeps
its real `idle`/`busy` state, so the composer is usable immediately. When the
child answers, the hub asks Pi only for `get_entries since=<JSONL leaf>` and
sends that delta as a `resume` snapshot. Pi's full history is never requested:
on an 11 MB session that call took 4.6 s and an 8.4 MB frame, while the bounded
window is tens of milliseconds. If a capped window still lacks visible content
(or an older daemon returned a short raw-byte tail), the client fallback
requests up to three preceding `earlier` windows, so a reload never shows only
the live row or the current turn's latest prompt.

A reconnect that carries a durable cursor skips the JSONL window entirely and
requests only the delta. Resume deltas are capped and marked the same way. Older
history comes from the JSONL through `earlier` windows of 200 entries.

Attaching mid-tool adds one replay step. A running call has no JSONL entry yet
(only its assistant `toolCall`, which the snapshot renders without a tool card),
and the original `tool_execution_start` predates the socket. Each live session
keeps the raw start frame per `toolCallId` (`runningTools`, in start order,
deleted on `tool_execution_end` and cleared on `agent_start`/`agent_settled`), and
the attach path replays those frames verbatim right after the first snapshot
frame and before the buffered delta flush. That puts the running card on the
first paint and lets a buffered `update`/`end` land on it, while the client keeps
one card per `toolCallId` so a start that is also in the attach buffer cannot
duplicate. The cache is bounded by the concurrently running tools and holds no
output: partial output is never retained server-side.

Switching away from a live green/yellow session **parks** its socket instead of
closing it. The client keeps keyed connections: the session-less dashboard key
stays separate, and the active session plus up to two parked sessions
(`PARKED_LIMIT = 2` in `src/client/transport.js`) are live WebSockets. `park`
always keeps the WebSocket and its rekey listener and always drops the list
watcher, but the session subscription depends on the colour:

- **Yellow (busy): muted.** The session subscription goes too, so no event,
  status, footer or policy frame reaches a parked phone. A streaming turn is
  exactly the traffic that must not be pushed to a parked device.
- **Green (idle): kept.** The session subscription stays, so the rare, small
  idle frames (status, footer, a queue or name change, a pending UI request)
  keep arriving. The client files them, verbatim, in the per-session store
  (`src/client/backgroundStore.js` over `state.sessionCache`) instead of the
  DOM. The server mutes the socket the moment the session leaves `idle`: the
  busy status frame is the last one forwarded, and it is what tells the client
  its store is now cold. If the user already woke the socket it keeps the
  subscription and the turn continues normally.

`resume {since}` replays policy and addon frames, re-subscribes (which also
replays unanswered UI requests), requests `snapshot(since=<lastEntryId>)`
through the same buffer/coverage path used by attach, then sends footer and
commands. A parked socket that dies is evicted silently: only the active socket
owns the reconnect/backoff path, and a parked close or parked-pool eviction
marks that session's store cold. A `/new` in another tab still reaches a parked
socket as `opened` with `rekey`; the client closes it, drops the cache entry, and
activation reconnects normally.

Returning to a **cold** session repaints the cached transcript synchronously and
sends `resume` on the warm socket, so the network cost is one round trip plus the
delta rather than a WebSocket handshake. Returning to a **warm** green session
sends one cursorless `resume` and nothing else: the client replays the store's
buffered frames through the same protocol adapter (one render path, no second
implementation of Pi's JSONL semantics) and the server answers a green-parked
wake with silence, so there is no round trip and no snapshot. The frame log is
bounded (600 frames / 256 KB); overflow, a socket close, parked-pool eviction, a
rekey, a daemon restart or any status that leaves `idle` marks the store cold
and falls back to the bounded resume delta. The tradeoff is spelled out under
[background session state](#background-session-state). The client
keeps windows the user already loaded, dedupes by entry id and holds
`scrollHeight - scrollTop` constant so a prepend never moves the view. Expanding
a truncated block asks for that one full entry (`entry` frame), read backwards
from the JSONL in growing bounded chunks; entries not yet flushed by a live turn
keep their capped text and can be retried after the turn settles.

Transient states are explicit: `starting` (child booting, provisional paint),
`busy` (agent running), `idle`, `stopped` (JSONL only), `error` (child died).

A stopped session keeps its name: the disk scan reads the JSONL header (first
line) plus `session_info` records from the first ~20 lines and from a bounded
16 KB tail, so a rename late in the session still shows. Header and name share
one mtime-cached entry per file; no whole-file read is needed to list.

## Background session state

This is the data/one-RTT tradeoff behind a warm green park. On the owner's cell
link an HTTP round trip is 123 ms median / 266 ms p95, and a WebSocket
handshake is 239 ms median; a return that still sends `resume` pays one RTT plus
the delta even though the page already holds the transcript. Parking green
sessions with their subscription alive removes that RTT for the common case.

The cost side, per parked green session:

- The session subscription keeps a `Set` entry and delivers whatever an idle
  session emits. In practice that is a `status` frame on a state change, the
  150 ms-debounced `footer`, a `queue_state`/`queue_update` from another device,
  a rename, or an extension `ui` request. These are tens to hundreds of bytes
  and rare; the list watcher (the `sessions` fan-out) is still dropped, so a
  dashboard change never multiplies across parked sockets.
- A busy session is muted at the first frame that leaves `idle`, so a streaming
  turn (the only unbounded traffic) never reaches a parked phone. Background-busy
  would need an explicit opt-in for cell data and is not implemented.
- The client keeps the frames verbatim in a bounded log (600 frames / 256 KB per
  session, at most 8 cached sessions). Overflow marks the store cold and clears
  the log rather than applying a partial delta, so the cost stays bounded no
  matter how long the tab sits on the dashboard.
- The store's `entries` are the last painted window, not a re-derived JSONL.
  The live turn is painted from events on top of those entries, so the cache
  also keeps a bounded tail of the transcript frames since the last snapshot
  (`isTranscriptFrame` in `backgroundStore.js`); a warm return replays the tail
  and then the background frames through the normal protocol adapter, so Pi's
  event semantics have exactly one implementation and the event→paint budget is
  unchanged for the active route. Frames with side effects (a UI dialog
  request, `compaction_end`) stay out of the tail so a replay cannot re-open or
  re-request anything. Without the tail a warm return would paint only the last
  snapshot and show a blank pane after a live turn.

Latency after the change: a green return replays the buffered frames in the same
task as the route change and sends one cursorless `resume` that the server
answers with silence, so the transcript is local and the RTT is zero (a one-way
frame, no response). A cold return is unchanged: cached paint plus `resume`
delta. The warm path is what makes the 123 ms median RTT disappear from a
switch-back; if the store is cold for any reason the old path is still there.

## Pending input convergence

Two tabs on one session used to keep independent optimistic state: only the
sender painted its prompt, so the other tab looked like it had missed the send
until Pi's user echo landed. The hub now owns the accepted prompt/steer echo:

- A client sends one optional `requestId` with `prompt`/`steer`. The hub
  registers `{ id, session, text, kind, at }` on the live session and broadcasts
  `pending_input` before awaiting Pi, so another attached tab paints the block
  in the same frame. A rejected command retires it again.
- Pi's user echo carries text, not the request id, so the hub retires the oldest
  pending input with matching text (FIFO for identical texts from two tabs).
  When a queued steer appears in `queue_update`, the pending block folds into
  the existing queue chip. Exactly one representation remains.
- Every reconnect attach (a cursor or resume, so the page already has this
  transcript) sends one `pending_input` reset with the session's current
  accepted list, after the snapshot and queue replay. A reconnect therefore
  cannot resurrect a block Pi already delivered. A fresh page attach has no
  cache to correct and does not replay an un-echoed prompt as a stale block;
  rekey, `/new` and a daemon restart clear it.
- Client state lives on the one per-session store: the `state.sessionCache`
  entry gains `pending` next to `warm` / `frames` / `tail`. The active route
  mirrors it in `state.pendingInputs`; a warm return restores it locally, a cold
  attach replaces it from the reset frame. The frames are additive, so
  `WIRE_VERSION` stays 1.

## Wire protocol v1

All frames are JSON text on one websocket. `v` is bumped on breaking change.
The complete route and frame reference, with CSRF/token rules and payload
limits, is [docs/API.md](docs/API.md).

Hub → client:

| frame           | fields                                                                                                             | notes                                                                                                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hello`         | `v`, `sessions`, `defaultCwd`, `home`                                                                              | sent on a session-less socket                                                                                                                                                                       |
| `sessions`      | `sessions`                                                                                                         | list refresh                                                                                                                                                                                        |
| `snapshot`      | `session`, `entries`, `leafId`, `more`, `resume?`, `replace?`                                                      | (re)places the window; `more` = older entries exist, so "load earlier" is offered; `resume` means append only the cursor delta; `replace` drops windows loaded before a compaction or `/new`        |
| `entry`         | `id`, `entry` \| `error`                                                                                           | answer to a lazy full-text request; `entry` is `null` with a reason when the JSONL does not have it yet                                                                                             |
| `history`       | `entries`, `more`                                                                                                  | answer to `earlier`: the window just before the oldest held entry                                                                                                                                   |
| `status`        | `session`                                                                                                          | state/name/model changes                                                                                                                                                                            |
| `event`         | `ev`                                                                                                               | **verbatim** Pi record                                                                                                                                                                              |
| `opened`        | `session`, `rekey?`                                                                                                | reply to `create`; `rekey` when `/new` moved the session to a new Pi id                                                                                                                             |
| `copy`          | `text`                                                                                                             | answer to a `copy` frame: Pi's last assistant text (`null` if none)                                                                                                                                 |
| `policy`        | `policy` (`allow`, `deny`, `bash`)                                                                                 | effective per-session command policy                                                                                                                                                                |
| `commands`      | `commands` (`name`, `description?`, `source`)                                                                      | live `get_commands` entries for the `/` menu; sent once per attach, cached by the client                                                                                                            |
| `queue`         | `steering`, `followUp`                                                                                             | answer to `clear_queue`: the texts Pi removed, restored into the composer unsent                                                                                                                    |
| `queue_state`   | `steering`, `followUp`                                                                                             | hub-owned latest queue, replayed on every attach/resume (even empty) so a drain while parked cannot leave stale chips; also carries a queue restored from `<data-dir>/queue/` after a respawn       |
| `pending_input` | `op` (`add`/`remove`/`reset`), `id?`, `session`, `text?`, `kind?`, `at?`, `inputs?`                                | hub-owned accepted prompt/steer echo; `add` paints the block on every tab, `remove` retires it on Pi's echo/queue/rejection, `reset` replaces the client list on attach (additive, no version bump) |
| `tree`          | `tree`, `leafId`                                                                                                   | answer to `/tree`: Pi's read-only session tree                                                                                                                                                      |
| `fork`          | `text`, `cancelled`                                                                                                | answer to `/fork`; the new session itself arrives as `opened` with `rekey`                                                                                                                          |
| `clone`         | `cancelled`                                                                                                        | answer to `/clone`; same re-key path                                                                                                                                                                |
| `import`        | `cancelled`                                                                                                        | answer to `/import`; the switched-to session arrives as `opened`                                                                                                                                    |
| `export`        | `html`, `jsonl`                                                                                                    | download URLs served by the export REST route (`jsonl` is `null` when Pi has no file yet)                                                                                                           |
| `bash`          | `id`, `command`, `excludeFromContext`, `output`, `exitCode`, `cancelled`, `truncated`, `fullOutputPath?`, `error?` | terminal result for `!`/`!!`; chunks arrive as `event`                                                                                                                                              |
| `error`         | `message`                                                                                                          | protocol/command failure                                                                                                                                                                            |

Client → hub:

| frame                                    | fields                                      | maps to                                                                                                                                                                                                                                                              |
| ---------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create`                                 | `cwd`, `name?`                              | spawn a new session                                                                                                                                                                                                                                                  |
| `prompt`                                 | `text`, `streamingBehavior?`, `requestId?`  | `prompt` (`"steer"` while busy: extension commands must still execute); `requestId` joins the pending echo broadcast                                                                                                                                                 |
| `steer`                                  | `text`, `requestId?`                        | `prompt` with `streamingBehavior: "steer"` (RPC `steer` only queues, so an idle steer would never run); the hub caches and replays each complete `queue_update` as `queue_state` and mirrors it to `<data-dir>/queue/`; `requestId` joins the pending echo broadcast |
| `clear_queue`                            | –                                           | `clear_queue`; answered with a `queue` frame carrying the restored texts, and removes the persisted record                                                                                                                                                           |
| `tree`                                   | –                                           | `get_tree`, answered with a `tree` frame                                                                                                                                                                                                                             |
| `fork`                                   | `entryId`                                   | `fork`; the hub re-reads `get_state`, re-keys and the socket sends `opened` with `rekey`                                                                                                                                                                             |
| `clone`                                  | –                                           | `clone`; same re-key path                                                                                                                                                                                                                                            |
| `import`                                 | `path`                                      | copy a JSONL into `<data-dir>/sessions/`, `switch_session`, re-key                                                                                                                                                                                                   |
| `export`                                 | –                                           | `export_html` under `<data-dir>/exports/`, answered with download URLs                                                                                                                                                                                               |
| `bash`                                   | `id`, `command`, `excludeFromContext`       | `bash`; `id` is repeated on streamed updates and the final frame                                                                                                                                                                                                     |
| `compact`                                | `instructions?`                             | `compact` (`customInstructions`)                                                                                                                                                                                                                                     |
| `set_session_name`                       | `name`                                      | `set_session_name`                                                                                                                                                                                                                                                   |
| `new_session`                            | –                                           | `new_session`; the hub re-keys and sends `opened` with `rekey`                                                                                                                                                                                                       |
| `park`                                   | –                                           | keep the WebSocket open and drop the list watcher; a busy session also drops its session subscription (muted), a green one keeps it so the client store can apply frames; the socket stays eligible for `resume`                                                     |
| `resume`                                 | `since` (entry id, optional)                | re-subscribe, replay policy/addon/pending UI, then send a `resume` snapshot with the cursor delta; footer and commands follow. A wake of a green-parked socket with no `since` is answered with silence (nothing was missed)                                         |
| `resnapshot`                             | –                                           | full `snapshot` with `replace: true`                                                                                                                                                                                                                                 |
| `copy`                                   | –                                           | `get_last_assistant_text`, answered with a `copy` frame                                                                                                                                                                                                              |
| `set_model_query` / `set_thinking_query` | `query`                                     | resolve against `get_available_models` / levels, then set                                                                                                                                                                                                            |
| `abort`                                  | –                                           | `abort`                                                                                                                                                                                                                                                              |
| `continue`                               | –                                           | user-gated continuation of an interrupted turn: send one fixed prompt, clear the live/persisted marker; a second frame is refused because the first clears it synchronously                                                                                          |
| `earlier`                                | `before` (entry id)                         | hub reads the preceding window from the JSONL and replies with `history`                                                                                                                                                                                             |
| `entry`                                  | `id` (entry id)                             | hub reads that one full entry from the JSONL and replies with `entry`, or an error while it is not on disk                                                                                                                                                           |
| `stop`                                   | –                                           | detach process, keep JSONL                                                                                                                                                                                                                                           |
| `ui`                                     | `id`, `value` \| `confirmed` \| `cancelled` | `extension_ui_response`                                                                                                                                                                                                                                              |
| `ui_draft`                               | `id`, `draft`                               | keep the panel's in-progress draft on the live request and its persisted pending-UI record; never answers the request                                                                                                                                                |

REST is for discovery, process verbs, downloads and the direct extension panel
capability: `GET /api/sessions`,
`GET /api/agents?all=&cwd=&repo=&state=&query=&self=`,
`POST /api/sessions`, `GET /api/dirs?path=`, `POST /api/dirs`,
`POST /api/extension/ui` (Bearer `PIXIP_SESSION_TOKEN`, bounded 1 MiB JSON
`{method:"panel",payload}`, returns `{value}` or `{cancelled:true}`),
`POST /api/sessions/:id/stop`,
`POST /api/sessions/:id/archive`, `POST /api/sessions/archive-inactive`,
`DELETE /api/sessions/:id`, `GET /api/archived`, `POST /api/archived/:id/restore`,
`DELETE /api/archived/:id`, `GET /api/trash`, `POST /api/trash/:id/restore`,
`DELETE /api/trash/:id`, `GET /api/worktrees?cwd=`, `DELETE /api/worktrees`
(JSON `{cwd, worktree: {branch}, force?}`), `POST /api/worktrees/merge`
(JSON `{path, into?}`),
`GET /api/sessions/:id/export.html` and `GET /api/sessions/:id/export.jsonl`
(both `Content-Disposition: attachment`), `GET /api/info` (`ok`, `wire`,
`defaultCwd`, `home`, `publicUrl`), `GET /health`
(`pid`, `startedAt`, `reloads`) and `POST /api/refresh`. Refresh accepts a local
peer (loopback or the exact bind address) and any peer that presents the page
token;
the worktree routes follow the server bind like the rest of the dashboard, because
managing a tree is a normal session action rather than a host-local admin verb.
Streaming never uses HTTP requests.

## Agent discovery

`GET /api/agents` is the read-only contract shared by `pixip agents list` and
the opt-in `pixip-agents` extension. It returns
`{"agents":[...],"count":N,"publicUrl":"..."}` for live, attached and stopped
sessions; archive and trash rows are hidden unless `all=1`, and then carry
`stored: "archive"` or `stored: "trash"`. Each row has the current Pi id,
stable logical id, name, state, cwd, repo, branch/worktree, `awaitingUser`,
`lastActivity`, `isSelf` and an absolute `url` of `<public origin>/#s=<current-pi-id>`
(logical id as the fallback).

The browser-facing origin is resolved configured > observed > current request >
fallback (see `src/publicUrl.ts`): `public_url`/`--public-url` wins; otherwise
the hub remembers the last origin a browser reached it through (page `GET`/`HEAD`
of `/` or `/index.html`, accepted `/ws` upgrade, or a request carrying
`X-Forwarded-Proto`/`X-Forwarded-Host`); then the current request's
`Host`/forwarded headers; then the daemon bind URL, with `http://127.0.0.1` as
the last resort. Observed origins live in Hub memory only, are never written to
disk, and never feed authentication, `Origin` checks or the CSRF guard. Scheme
comes from `X-Forwarded-Proto` (`http`/`https`, default `http`), host from
`X-Forwarded-Host` when valid else `Host`; malformed, path-bearing or
userinfo-bearing values are ignored. The same origin is exposed to children as
`PIXIP_PUBLIC_URL` (alongside the unchanged `PIXIP_DAEMON_URL`), on
`/api/info` as `publicUrl`, and in the agent-list envelope, so agents can state
or link to the public address without reading config. Live observation needs no
restart; a child's environment is fixed at spawn, so later observations show up
in `/api/info` and API links rather than retroactively in its environment.

`cwd` and `repo` match resolved absolute paths exactly, `state` is one of the
canonical states, and `query` is a case-insensitive substring over name/id/cwd/
repo/branch. `self` is the caller's `PIXIP_SESSION_ID` (or a Pi id); matching
rows are marked and sorted first, then repo/worktree grouping, newest
`lastActivity`, name and id. Bad filters return 400 with a readable message; an
empty result is a normal 200. Discovery never creates, wakes, stops, archives
or deletes anything.

## New-session directory picker

The dashboard's `browse` action fills the new-session path field from a bottom
sheet; it never creates a session itself. Listing is a discovery REST call
(`GET /api/dirs?path=`), so the hot websocket path is untouched.

Browsing is fenced to `$HOME`: `src/dirs.ts` resolves both the requested path
and home with `realpath`, refuses anything outside, and hides symlinks whose
target escapes. Dot-directories and files are never listed. A child with a
`.git` entry is a repo root and sorts first with a badge; the rest are
case-insensitive alphabetical. `POST /api/dirs` creates one visible path
segment under the current directory (`mkdir`, no `-p`) and rejects traversal,
collisions and names starting with a dot. Paths are absolute or `~`-relative;
relative input is resolved against home.

## Worktrees, repo groups and peers

A worktree is a parallel working directory, never a sandbox: agents share the
user, network and filesystem. Isolation is the administrator's container or VPS,
not a property of the tree. `src/worktree.ts` shells out to git and stays the
only git boundary; the hub adds `repo` (main repository root) to sessions in any
git repo and `worktree` (`{repo, path, branch, pixipActive}`) only for linked
worktrees. Both are persisted in the session index, so stopped rows keep their
group after a restart. `pixipActive` means pixip created the tree or mounted a
session in it; it is not a security boundary.

New trees live at `<repo-parent>/pixip_worktrees/<repo-name>/<slug>`, created
from the main repo's current `HEAD` (or an explicit base) with branch
`pixip/<slug>`. The slug is the directory name and is validated before any git
mutation. Joining an existing tree never runs `worktree add`: the hub detects a
linked worktree from the session cwd and inherits its metadata, so a manually
opened path joins the right group. A non-repo worktree request fails with git's
message and creates no session.

The dashboard home lists one project card per repository or plain directory
group, with its combined state dot, session/worktree/active counts and the
repository branch. Opening a card routes to `#p=<group key>`, a project page
that shows its direct sessions and worktree children (a manually opened worktree
synthesizes its parent from `worktree.repo`). On that page `+` opens an anchored
menu: a repo parent offers `new` and `new with worktree`, a worktree child
offers `new` (same directory, no git mutation) and `delete`. The home
new-session form has both buttons; `new with worktree` fetches
`GET /api/worktrees` first, then shows an editable slug with the resulting
directory and `pixip/<slug>` branch.

Delete is explicit and never automatic: stop, archive and session delete leave
the tree alone. `DELETE /api/worktrees` refuses a tree referenced by any listed
session (returning those sessions for its actions), refuses `pixipActive: false`
trees even with `force`, and requires `force` for a dirty tree after showing the
changed-file count. The main worktree is never removable. The CLI applies the
same rules (`pixip worktree remove <path> [--force]`), except that `--force`
only overrides dirty state: references and external trees always refuse.

Merge is explicit and also never automatic. `POST /api/worktrees/merge` takes
`{path, into?}` and merges the exact pixip-active linked tree into the main
repository's checked-out branch; the main tree is never switched, so detached
HEAD (`detached`) and a non-checked-out `--into` (`target-not-checked-out`) are
refused. Both trees must be clean including untracked files (`dirty`, with
`tree` and `changedFiles`), external trees refuse (`external`), unborn branches
refuse (`unborn`), and an ancestor source returns `already-merged` with no
mutation. Otherwise `git merge --ff --no-edit` fast-forwards or makes a merge
commit; a conflict lists `diff --diff-filter=U` files, aborts the merge, restores
the target clean, and returns 409 `conflict`. Merge never pushes or removes the
tree.

The CLI keeps git logic in `src/worktree.ts` rather than duplicating commands:

- `pixip worktree list [<path>] [--json]` resolves the repository, lists every
  tree with owner (`pixip`/`external`), live agent count, dirty count and session
  names. With a running data-dir daemon it fetches `GET /api/worktrees` plus
  `GET /api/sessions`; offline it instantiates the `Hub` with startup trash
  cleanup disabled and calls the same list functions.
- `pixip worktree remove <path>` requires the exact worktree root, resolves the
  repo and delegates to the hub remove path (REST when a daemon is running,
  otherwise the offline Hub). Safe refusals exit `2`; usage/git/daemon errors exit
  `1`.
- `pixip worktree merge <path> [--into <branch>] [--json]` requires the exact tree
  root and delegates to the hub merge path (REST when a daemon is running,
  otherwise the offline Hub). It prints merged/already-merged with the commit
  sha, or the refusal reason; safe refusals exit `2`.
- `pixip worktree prune [<path>]` resolves the repo and runs `git worktree prune`
  through `src/worktree.ts`, printing the pruned repository. Prune only clears git
  admin records for trees whose directories disappeared; it never deletes a live
  worktree and is not part of normal session teardown.

Peers are a directory property: live sessions are compared by realpath cwd and
each `SessionInfo` carries reciprocal `peers: [{id, name}]`, refreshed on
create/stop/archive/child-exit. The client shows one inline transcript banner per
open session naming every peer, with a tap to open one and a dismiss that lasts
for that session. A changed peer set does not resurrect a dismissed banner.
Sharing one directory means agents can overwrite each other's files.

## Instant new-session window

Every dashboard new-session affordance (the `new` form button, `new with
worktree`, and a group's `+`)
does not wait for the child. It pushes a synthetic `#new` route, paints the
session shell with `starting session…` in the history and a disabled composer,
then sends the existing `create` frame on the dashboard socket. When the hub
answers `opened`, the client replaces the URL with the real
session id and opens a normal session socket; a failed create paints the error
and a back action instead of a dead id. The `#new` route only survives while the
create is in flight: a reload falls back to the dashboard. No protocol or hub
change is involved, and `/new` inside a session keeps its current behaviour.

## Archive, trash and session deletion

Archive and delete are file moves, not in-memory flags: the active scan only
looks at `<data-dir>/sessions`, so an archived session cannot reappear through a
restart. One logical session owns every JSONL in its index `piIds`; moving it
moves all of them plus its `sessions.json` record. Before any file moves, every
child of that logical session is closed, not just the one whose id the caller
named: a `/new` rekey, an index-only reattach or a stale live entry can leave the
real child running under an older Pi id, and such a child must not keep writing
to a moved JSONL (or recreate the index record after it is dropped).

Fresh sessions allocate a logical id that no record in `sessions.json`, `archive/`
or `trash/` owns, so an archived identity never comes back as a new session. A
restore normally keeps its logical id; if an active record already holds it, the
restore is refused when both records share a Pi id (the same history needs a
deliberate decision), and otherwise runs in parallel under a fresh logical id.

- **archive** → `<data-dir>/archive/<logical-id>-<random>/`: the JSONL files and
  a `meta.json` recording each file's original path. It stays until restored or
  permanently deleted from the settings archive sheet.
- **delete** → the same layout under `<data-dir>/trash`. The client confirms,
  shows a ~10 s undo toast, and the hub purges the directory after 60 s
  (`trashGraceMs`); startup empties any leftover trash from a previous process.
- **restore** moves the files back to their original paths, adding
  `.restored-N` only when a path is now occupied, then re-inserts the index
  record. Identity, name and cwd are preserved.
- **bulk archive** takes stopped sessions across all groups and continues on
  per-session failures. A group with no active session keeps its newest stopped
  session, so archiving cannot make that cwd group disappear. Busy/starting
  sessions are refused; idle ones are stopped first for a single action. A live
  session that is archived or deleted from another tab disappears from the
  `sessions` frame, and that tab returns to the dashboard with a toast.

The settings sheet reads the archive/trash metadata and offers restore and
permanent delete. Nothing enters the transcript or the model context.

## Status line and session controls

The footer mirrors Pi's own footer component
(`dist/modes/interactive/components/footer.js`) rather than inventing a summary.
It sits **below** the composer (both inside the sticky `#dock`), so the command
menu and the queue own the space above the input:

- line 1: `~/cwd (branch) • session name`;
- line 2: `↑in ↓out R<cacheRead> W<cacheWrite> $cost` + `percent%/window (auto)`
  (warning above 70 %, error above 90 %), right-aligned `model • thinkingLevel`.

The hub sends **raw numbers** (`get_session_stats`, `get_state`, plus
`git -C cwd branch --show-current` cached per session) and the client formats, so
the rules live in one tested place (`src/client/footer.js`,
`test/footer.test.js`) and the hub stays a passthrough a Rust port can copy.

Model and thinking are plain RPC passthroughs (`get_available_models`,
`set_model`, `get_available_thinking_levels`, `set_thinking_level`); the footer is
the one place that shows and changes them. `thinking_level_changed` events keep it
in sync when the change happens elsewhere.

## Reload and restart

`bin/pixip.ts run` serves in the foreground (the bare command defaults to it);
`daemon` spawns that same entry with `run` detached, stdio to
`<data-dir>/pixip.log`, and polls `/health` until it
answers. One daemon per data dir: `pixip.pid` holds the pid, `pixip.state.json`
holds `{pid, host, port, url, startedAt, dataDir, args, env}` (args and the
extra environment, so `restart` reproduces the configuration). `status`, `stop` and `refresh` read those files; a
dead pid is stale and gets cleaned rather than reported.

### Soft refresh

Soft refresh (`pixip refresh`, `POST /api/refresh`) must never disturb a turn.
`SIGHUP` is logged and ignored so an external signal cannot refresh behind the
user's back:

1. re-resolve the command policy for every live session — two-phase, so a
   malformed file fails the refresh before any policy is swapped;
2. re-read `sessions.json` and drop the header cache;
3. swap the client asset map;
4. push the new `policy` frames and a fresh `sessions` frame to connected
   sockets.

Children and websockets are untouched by a soft refresh; `/health` exposes
`startedAt`, a `reloads` counter and the current daemon `generation`, so the CLI
or the agent can verify it happened. The endpoint is host-local admin: a local
peer is accepted, and a remote peer only with the page's CSRF token, so the
reload control works from a phone on the VPN. It answers
`{reloaded: ["assets", "config", "index", "commands"], reloads}`; the catalog is a
client asset, so `commands` rides on the asset re-read.

### `/reload`: assets, policy and daemon code in place

Daemon-wide `/reload` is the in-place step above soft refresh. It is daemon-wide:
one request swaps assets/policy for every socket and reloads every live child.
The gate refuses when any live session is not `idle`/`stopped`, has a pending UI
request, is running bash, or has an unsettled turn; a refusal lists every blocker
and changes nothing. `/reload` never forces.

The transaction imports the next daemon code generation first and fails closed.
`bin/pixip.ts` registers `src/reload/register.ts` as a Node resolve hook; it
propagates `?gen=<N>` from the importing parent to every project `src/`
specifier, so one import creates a fresh hub/server/hubControl graph while `bin/`
and `node_modules/` stay shared. `src/reload/manager.ts` keeps the serving
generation and a separate attempt counter. A failed import burns its attempt
number, because Node caches a rejected dynamic import by URL; the next attempt
after a fix uses a fresh URL. Nothing live changes before the import succeeds.

The commit point then does `Object.setPrototypeOf(existingHub, NewHub.prototype)`
and installs the new `state.impl = {handleHttp, handleSocket, refresh, reload}`.
The listener, every open socket and every live child stay up: socket callbacks and
HTTP requests read `state.impl` at call time, and hub methods stay `this`-state
only (the former module-level `pendingReask` write map now lives on the hub). A
new generation's hub methods therefore apply to an already-open socket, while
wiring created once per connection (the socket handler chain) needs a reconnect
to pick up a changed frame shape. Retired generations are retained only by the
sockets/handlers that still reference them; the manager keeps the current
generation plus report metadata, so old graphs are collectable once their
sockets close.

After the code swap it re-reads the client assets, re-applies policy/index (the
same two-phase soft-refresh path), commits assets and rotates the browser nonce,
then respawns every live child through `respawnSession` from its JSONL. Child
failures are reported per session and do not roll the code or assets back. A pre-import failure and a post-import/pre-commit failure
both restore the previous prototype/impl; the report has `status: "error"` and
the old generation keeps serving.

The browser sends the nonce from the served `index.html` meta tag; the CLI uses
`SIGUSR1` and polls `<data-dir>/pixip.reload.json`. A successful reload
broadcasts an ephemeral `notice` frame (never JSONL), forces a page reload so
every client picks up the new assets/nonce, and restores the row once from
`sessionStorage`. The report includes the committed `generation`; changes to
`bin/pixip.ts`, serve flags, `HubOptions` or the environment are not reloadable
and add `requiresRestart` rather than pretending the swap covered them.

A `/reload` refusal paints an inline card naming the blockers with an unchecked
`Pause and resume sessions` opt-in. Checking it re-sends the reload with
`pause: true`: the daemon steers each blocker with a pause prompt, waits up to
30 s for the gate to clear, then runs the normal reload and steers each paused
session back with `Reload is finished, please resume.`. If the gate does not
clear, the card offers `Wait longer` or a cancel that either keeps the pause
requests or sends the resume prompt immediately. The reload report names the
resumed and skipped sessions.

### `--watch`: debounced reload for development

`--watch` is off by default and accepted on `run` and `daemon` (the detached
start records it in the serve args). `src/reload/watch.ts` watches `src/` and
`extensions/` recursively from the package root, ignores `node_modules`, `.git`,
`fit/` and `tmp/`, and debounces bursts for 200 ms. It holds one reload in
flight and coalesces edits that arrive during it into one pending rerun.

It reads the same reload gate. When a session is busy it does not interrupt:
it polls roughly once a second, logs the deferral once, and after 60 s broadcasts
an ephemeral `watchDeferred` notice that paints a local card. Polling continues
while the card is up, `Keep waiting` dismisses it until the next 60 s prompt, and
`I'll reissue later` sends `watch_cancel` to drop the pending reload. A
successful reload broadcasts the normal reload notice, so the card disappears
with the page refresh. A failed reload keeps the daemon alive, logs the error
and broadcasts a notice; the next file change retries, which is what makes a
half-written TypeScript save harmless. The CLI owns the watcher and closes it on
shutdown, so the test suite never starts one.

### `/pixup-restart`: replace the process

`/pixup-restart` is deliberately different: it replaces the daemon process
through the detached restart helper. The browser control is user-only; it is an
affordance, not an authentication boundary, consistent with the unauthenticated
UI posture. A default request refuses and paints an inline card naming every
blocking session (non-idle/`stopped`/`error`, pending UI, running bash); an
unsettled thinking turn alone does not block. The card's Force action re-sends
the request with `force` and interrupts those turns.

The request travels as a `restart` WebSocket frame carrying the same reload
nonce. The daemon persists the logical ids of sessions that were live, spawns
`restart --detached`, and the old daemon announces `{"t":"restarting"}` before
it closes. The browser reconnects with its durable cursor. The new daemon
reattaches the persisted live set on startup, so the dashboard's hot/warm
grouping does not visibly change; it then answers `/health` with the new `pid`
and `startedAt`, and the client paints an ephemeral
`daemon restarted (pid, uptime)` row. Nothing is lost that the JSONL does not
already hold.

A forced restart can opt into the same pause/resume flow through the card's
`Pause and resume sessions` checkbox. The daemon steers the restart blockers,
waits up to 30 s for them to settle, and only then spawns the restart helper; a
timeout repaints the card with `Force restart anyway`, which records the pause
plan and restarts immediately. The plan (child id, logical id, name, pre-op
state) is persisted in `<data-dir>/pixip.pause.json` before the helper runs. The
replacing daemon consumes it after reattaching the live set: a target that is
missing, changed logical id, errored, or still busy is skipped and named, and
only live `idle`/`stopped` sessions receive `Reload is finished, please
resume.` as a steering prompt. The outcome rides on `/health` once so the
reconnected client paints a single ephemeral row even though the broadcast
happened before the socket came back.

A hard restart from the CLI is explicit: `pixip restart` refuses while any other
session is busy, `--force` overrides that only from a shell outside pixip, and
`--when-idle` waits for every session to be idle (bounded by `--timeout`, default
300 s, exit 2 on timeout). It refuses from inside a pixip session with exit 2,
because an agent-triggered restart can kill another in-flight agent. Replacement
from a session goes through the browser's nonce-gated `/pixup-restart` card,
which is user-only; its Force action can interrupt busy turns. `pixip stop` from
inside a session likewise refuses with a user-only message; a shell outside
pixip still stops for real. Unexpected daemon crashes have no frame; the same
socket-close reconnect path applies, without
claiming a planned restart.

### Backend and port boundary

The default and only child backend is the configured system Pi CLI
`pi --mode rpc` executable, selected by `--pi`, `PIXIP_PI`, or `[pi].bin`.
There is no silent fallback to a global `pi`. `/reload` and `/pixup-restart`
keep the executable choice, and `/reload` respawns every child from JSONL
through the daemon's current spawn configuration.

Reload is a Node affordance, not a protocol requirement. A Rust port may
implement the same user-visible contract as a supervised restart; the wire
frames, JSONL truth and durable reconnect cursor stay the same.

## Built-in slash commands

The classifier in `src/client/commands.js` marks the RPC-drivable TUI built-ins;
`src/client/app.js` keeps one handler per name and the hub is a thin wrapper:

- `/compact [instructions]` → `compact`; while Pi compacts, the client shows a
  persistent `compacting context (<reason>)… Ns` row and locks the composer
  (the draft stays). The row carries a cancel control over the existing `abort`
  frame: `cancel` for a manual compaction, and `cancel compaction and stop turn`
  for threshold/overflow, which asks once because abort also ends the running
  turn. A successful `compaction_end` sends `resnapshot`, which keeps the full
  history and paints a collapsed boundary with the summary, tokens before/after
  when known, duration and time. Aborted or failed compactions add no boundary,
  send no resnapshot and only toast the outcome. Automatic threshold/overflow
  compaction takes the same path and refreshes the footer;
- `/name [name]` → toast the name, or `set_session_name` (the header follows the
  status frame);
- `/session` → local meta sheet from the snapshot `session` and the footer;
  no RPC, nothing added to the model context;
- `/copy` → `get_last_assistant_text`; `navigator.clipboard` with a sheet
  fallback for browsers without it;
- `/model [provider/model]`, `/thinking [level]` → the footer sheets, or a
  server-side resolve (exact provider/id, exact id, unique suffix / unique
  prefix) and a toast with the closest matches when unknown or ambiguous;
- `/new` → `new_session` in the same child; the hub mutates the live session in
  place (so the event closure survives), moves it to the new Pi id, appends the
  id to the index `piIds`, and sends `opened` with `rekey` to every tab, which
  then asks for a replacement snapshot;
- `/tree` → RPC `get_tree`, rendered as a read-only sheet (nesting indentation,
  branch labels, current-branch mark, fork/copy actions on user messages); no
  navigate command exists, so in-place leaf switching stays TUI-only;
- `/fork [entryId]` → RPC `fork`, also reachable from the small `fork`
  affordance on a snapshot user block; `/clone` → RPC `clone`. Both reuse the
  `/new` re-key path (re-read `get_state`, move the live map entry, append
  `piIds`, `opened` + resnapshot); cancellation is a toast;
- `/import <path>` → copy the JSONL into `<data-dir>/sessions/` (header id/cwd
  untouched, source never modified), index it as its own logical session, then
  `switch_session` and re-key;
- `/export` → `export_html` writes under `<data-dir>/exports/`; the `export`
  frame carries download URLs for the HTML and the session's own JSONL, both
  served as attachments;
- `/reload` → daemon-wide in-place reload of assets, policy and daemon code; the
  browser sends the served nonce, refuses while blocked, then reloads the page
  for the new assets/nonce;
- `/pixup-restart [force]` → replace the daemon process. Without `force` it
  refuses with an inline blocker card; the card's Force action sends `force`.
  The reconnect paints the new pid/uptime row;
- `/resume` → the session list; `/quit` → `stop` (detach) then the list.

Every handler is only reachable through the `00` classifier, so the per-session
policy and the TUI-only notices apply unchanged.

## Composer commands, `!`/`!!` and policy

The composer classifies a submitted line in one pure module
(`src/client/commands.js`, covered by `test/commands.test.js`):

- a name in the catalog is a pixip built-in (`02-builtin-commands`) or TUI-only
  (local notice, never sent to the model);
- any other `/…` line — extension commands like `/fit`, templates, skills,
  unknown names — is forwarded verbatim to `prompt`, exactly like the TUI;
- `!cmd` / `!!cmd` run through RPC `bash`, with `excludeFromContext` set for
  `!!`. The client paints the card optimistically and supplies its own id on the
  `bash` frame; Pi repeats that id on every `bash_execution_update` (forwarded
  verbatim as `event`) and the hub's final `bash` frame carries output, exit
  code, cancellation, truncation and the full-output path. `!`/`!!` with no
  command is a no-op, and only one bash runs per session at a time;
- plain text is `prompt` when idle and `prompt` with `streamingBehavior: "steer"`
  while busy. Both the slash and the plain-text path deliberately avoid RPC
  `steer`: it only queues, so an idle steer would never start a turn (and RPC
  `steer` also never executes an extension command). `streamingBehavior` is
  additive — Pi ignores it when idle and starts a normal turn.

The pending queue itself is hub-owned: the latest complete `queue_update` is
cached on the live session and mirrored to `<data-dir>/queue/<logical-id>.json`
(text only, no images). `clear_queue`, an empty `queue_update`, archive and
delete remove the record. On attach/resume the hub replays one `queue_state`
frame; when the live child reports nothing but a record exists (respawn, forced
restart or hub reload), the restored texts come back as the same chips. They are
never put into the composer and never sent automatically, so `Pi` cannot run
them twice. A later complete `queue_update` replaces the restored queue.

`prompt` and `bash` are exempt from the 20 s RPC response timeout (extension
handlers block on user dialogs; a build can run for minutes), and a late or
failed prompt response is advisory — logged, never an error toast.

Policy is per session and restrict-only: `<data-dir>/pixip.json`,
`<cwd>/.pixip.json` and the CLI flags (`--allow-command`, `--deny-command`,
`--no-bash`) merge in `resolvePolicy()` (the same client module the hub imports),
and the hub serves the result as a `policy` frame on the session socket. Denied
and TUI-only commands produce a local notice and are never sent to the model.

## Attachments

One attachment may be pending in the composer at a time: an image or an
arbitrary file. The `+` menu opens an image picker (`accept="image/*"`, no
`capture`, so the phone offers camera or library) or a generic file picker;
clipboard paste uses the same paths. Picking another attachment replaces the
pending one.

Images are decoded in the browser, downscaled to at most 1600 px on the longest
edge, and encoded as JPEG (PNG fallback). The base64 `ImageContent` rides the
existing WebSocket `prompt`/`steer` frame, exactly as Pi's RPC expects, and the
hub independently rejects anything not PNG/JPEG/GIF/WebP, over 8 MB decoded or
over ~11 MB base64. Pi normalizes and persists the image in the session JSONL;
a reload renders the recorded user-message image as a thumbnail that opens a
larger sheet, with no re-upload.

Non-image files never travel through the websocket. The client POSTs raw bytes
to `/api/sessions/<id>/uploads?name=<filename>` (100 MB cap), and the hub writes
`<data-dir>/uploads/<logical-session>/<uuid>-<safe-name>`. The prompt text gets
`Attached file: <absolute path>` after the typed text (or as the whole prompt for
an attachment-only send), so the agent can read, copy or move the file. Uploads
survive stop and reattach, and are cleared on `/new`, archive and delete.

A pending attachment blocks builtin commands and `!`/`!!` with an inline notice;
plain prompts and passthrough extension commands carry it. While Pi is busy the
image rides the same `prompt` + `streamingBehavior: "steer"` path, so a steer
never silently drops it.

## Agent-shown images

`extensions/pixip-show-image` registers `show_image_to_user({ path, caption? })`.
It is a separate tool on purpose: pixip renders image blocks only for this tool,
so an incidental image in a `read` or other tool result stays text. The path must
be absolute and names one PNG/JPEG/GIF/WebP file. Up to 1 MB the image is
returned unchanged; over 1 MB (to 20 MB) the extension returns a thumbnail
(longest edge 1024 px, at most 512 KB) and says the original is over the limit;
over 20 MB, or when no thumbnail can be made, it returns a link only. Pi's own
tool-result image normalization still runs after the tool returns.

The tool result carries `details: { path, caption?, bytes, thumbnail,
overSourceLimit, tooLarge }`. The client renders the first image as a visible
strip on the tool card with the text output folded below it; tapping opens the
same sheet as a user image. Snapshot, live `tool_execution_end` and the lazy
full-entry path use the same `toolResultParts()` rules. The tool's text keeps a
`file://` link for other hosts; in pixip the client rewrites it to
`GET /api/sessions/<id>/files?path=<absolute>` so the browser can download the
original. That route streams one regular image file (magic-byte checked,
`Content-Disposition: attachment`, 100 MB cap) and refuses relative paths.

## Inbox HTML reports

An inbox message may carry `reportName`, a hub-owned directory at
`<data-dir>/reports/<name>/` with `index.html` plus top-level assets. The agent
never edits those files directly: `extensions/pixip-inbox` exposes one
`inbox` tool whose `report` action takes `reportAction` values `new`, `write`,
`add_asset`, `remove_asset` and `show` (and whose other actions send, list and
read messages). Each write is validated before the previous state is replaced, so the
serving path does no parsing. `write` requires the exact previous HTML in
`existingHtml` when overwriting, which makes edits optimistic-concurrency-safe;
`add_asset` copies and validates one local file and returns its top-level
filename; `remove_asset` refuses while HTML or CSS still references it.

`src/inboxReport.ts` owns the directory, the JSON marker (created/updated/
attached timestamps), and validation. `parse5` parses HTML and SVG into an
allowlist of tags and attributes; scripts, iframes, objects/embeds, event
handlers, `javascript:` URLs, meta refresh, external/root-relative resources and
form submission are rejected. CSS `url()` may reference only top-level assets or
small `data:image/*`; `@import` and executable CSS are rejected. Form markup is
allowed but inert. Limits are 1 MiB for `index.html`, 1 MiB per asset and 10 MiB
per report. Assets are PNG/JPEG/GIF/WebP/SVG/CSS/WOFF/WOFF2/TTF/OTF; raster
images over 1 MiB are rejected (the agent must downscale, matching
`show_image_to_user`).

`GET /reports/<name>/` serves `index.html`, `/reports/<name>` redirects to the
slash, and `/reports/<name>/<asset>` serves one top-level file. Responses carry
a locked-down CSP (`script-src 'none'`, `object-src 'none'`, `frame-src 'none'`,
`form-action 'none'`, local styles/images/fonts only), `nosniff` and
`no-referrer`. There is no report auth, matching the dashboard trust boundary.

Messages may share a report. Deleting or evicting the last message that
references it removes the directory; a 24-hour sweep removes unattached drafts.
The client renders a `view report` link on the message card and opens the report
in a new tab.

## First-prompt session labels

A new session with no messages and no name gets a label from its first user
prompt. When that prompt is a slash command, the hub waits for the expanded user
message Pi actually runs (an extension command such as `/fit work` sends one
itself) and labels that text, so the alias is never mistaken for the task. The
hub starts a separate short-lived `pi --print --no-session` child
with tools, extensions, skills, prompt templates, context files and MCP disabled,
then applies the reply with `set_session_name`. The real session's transcript and
model context are untouched, and the call runs beside the prompt rather than on
its path.

Labels are normalized to sentence case, 3-5 words and 40 characters. The title
prompt ignores slash-command process boilerplate (board paths, review/commit
steps, tool names) and asks for the concrete feature, bug or decision, so a
`/fit work` session is named for its ticket rather than for the command. Ticket
ids and revisions remain useful context when they help identify the task. The
model is the session's current model; `--title-model` / `PIXIP_TITLE_MODEL`
overrides it. A failed, slow or empty call falls back to an explicit `title:`
field when the prompt has one, otherwise to its first meaningful words. A
configured override that no longer resolves falls back to the session model.

`sessions.json` records `nameSource: "auto" | "manual"`. Any name already present
at first prompt skips labeling, and a manual rename always wins; the automatic
label is never applied over a name that appeared while the one-shot call ran.

## Measured latency (this box, 1 vCPU)

`tmp/smoke.mjs` against a local daemon, one prompt, `deepseek-v4.1-flash`:

| step                                                            | time                              |
| --------------------------------------------------------------- | --------------------------------- |
| attach/spawn → `get_state` (Pi cold start)                      | **1.3 s**                         |
| attach → snapshot (8 entries)                                   | +23 ms                            |
| prompt sent → `agent_start`                                     | **6 ms**                          |
| prompt sent → user `message_end` echoed                         | **18 ms**                         |
| prompt sent → first `text_delta`                                | 1539 ms (model/provider, not hub) |
| `stop` (graceful detach)                                        | **46 ms**                         |
| reattach after stop (cold spawn)                                | ~1.3 s                            |
| reconnect → bounded JSONL window (11 MB / 1,200 entries)        | **8–45 ms**                       |
| switch green/yellow → window + resume delta                     | **7–43 ms**                       |
| reconnect with durable cursor → delta                           | **5–24 ms**                       |
| park/resume on one warm socket → delta (loopback)               | **~3 ms**                         |
| warm green return (buffered frames, cursorless wake; loopback)  | **local paint, no response**      |
| soft refresh (`POST /api/refresh`, idle daemon)                 | **15.8 ms** median / 20.1 p95     |
| `/reload` including daemon code generation swap                 | **152 ms** median / 152.6 p95     |
| create → composer ready, alone                                  | **0.94–1.05 s**                   |
| create → composer ready, another agent busy streaming           | **1.28 s**                        |
| "load earlier" (200 entries from the JSONL, 17 MB session)      | 54–77 ms                          |
| cold page load (browser, empty session) → transcript painted    | ~230 ms                           |
| cold page load (browser, 200-entry window) → transcript painted | ~430–550 ms                       |

The owner's phone over cell measured HTTP RTT median **123 ms** (p95 266, max 490) and a WebSocket handshake median **239 ms**, against a loopback baseline of
4.7 ms and 13.6 ms. Park/resume removes the handshake from a switch-away/back, so
that return is roughly one RTT plus the delta instead of a handshake plus the
window; a warm green return (background session state) removes that RTT too, so
only a cold return still pays it. The warm-return row was not re-timed on a cell
link in this checkout; it is zero-response by construction (local replay plus a
cursorless `resume` that the server answers with silence), so the remaining cost
is the browser paint of the cached window.

The reconnect/create rows are from `tools/reconnect-bench.mjs` on an 11 MB
synthetic session, median of five socket runs against a local daemon with a real
`pi` child. The reload rows are from `tools/reload-bench.mjs` on an idle daemon
with no live children, five runs: the soft refresh baseline is 15.8 ms median
(20.1 ms p95) and the full `/reload` with a fresh daemon generation is 152 ms
median (152.6 ms p95), so the rough import/swap cost is ~136 ms. Reload is an
explicit operator action, not on the prompt or event path. The bench also
measures `park`/`resume` on one socket and a browser
switch-away/back when Chromium is available. Before the bounded window, the authoritative `get_entries` call took
4.6 s warm / 7.2 s cold and produced an 8.4 MB frame. The browser paint rows are
older measurements from a synthetic 17 MB session; the bench measures paint too
when `PIXIP_CHROME` is set, but the CI box in this checkout had no Chromium
dependencies, so the current paint number was not re-taken here. The first paint
only lays out the newest ~24 KB of the window; the rest fills in above in chunks
(32 KB per task) without moving the scroll position.

So hub overhead is single-digit milliseconds; the perceived cost is now Pi
process startup, provider latency and the browser's own load. Budgets to keep:

- prompt → `agent_start` under 15 ms local;
- switch/reconnect green/yellow → readable transcript under 250 ms target,
  500 ms acceptable (browser paint, app already loaded);
- open a stopped session → readable transcript under 300 ms (the child boot
  continues behind the bounded window);
- create a session → usable composer under 1.5 s;
- event → frame emitted in the same tick (no queueing, no batching server-side);
- event → DOM paint within one rAF;
- no request per keystroke, no polling, no server-side transcript re-sends.

Startup cost is hidden rather than removed: the JSONL bounded window paints
first, and the child's 1.3 s boot no longer blocks the transcript. A warm pool is
still the only way to make the child itself fast, and is deliberately not done
(1 vCPU, 2 GB); reconnect no longer depends on it.

## UI strategy (responsiveness on a phone)

- dashboard sessions are grouped hierarchically by repository and worktree
  (`src/client/sessionGroups.js`, pure and unit-tested). The home route renders
  one project card per top-level group; `#p=<key>` renders that project's page
  with direct rows and child worktree sections. A parent repo group counts all
  descendants; plain directories stay flat. A collapsed worktree group keeps
  every hot (`busy`/`starting`) or warm (`idle`) direct session plus its newest
  direct session visible. Collapse state and the pinning toggle are device-local
  (`localStorage`), and group paths are shortened with `home` from
  `/api/info`/`hello`;
- each group header carries the git branch for its cwd. The hub resolves it once
  per distinct cwd on the session-list path (`git rev-parse --abbrev-ref HEAD`,
  cached ~5 s) and sends `branch` on the session info; subdirectories, worktrees
  and submodules show the enclosing repo, detached HEAD shows the short SHA, and
  a non-repo cwd has no chip. It is dashboard state only: nothing is added to the
  streaming path or the transcript;

- append-only DOM for live events; deltas buffered and flushed in one rAF
  (`textContent += …`), never a full re-render per delta;
- snapshot only on connect/reconnect: one `innerHTML` for the newest slice, then
  older chunks prepended in tasks (24 KB first paint, 32 KB per chunk);
- collapsed `<details>` for visible cards and drawer entries (thinking/tool
  output stays elided behind the per-message wrench until the drawer is opened; incoming
  tool output is still ANSI-converted once on end);
- `#log` is the only scroll container; sticky composer; `dvh` units; safe-area insets;
- optimistic user block on send, replaced by Pi's own echo when it arrives;
- text input 16 px so iOS does not zoom; Enter sends on fine pointers, newline on
  coarse ones (Shift+Enter always newlines).

## Memory policy

- Idle detach: `agent_settled` (or a fresh attach that is already idle) starts a
  timer; on expiry the child is closed and its JSONL kept.
- Reattach is on demand: opening the session re-spawns with `--session <file>`.
- No server-side transcript buffering; one socket per route (dashboard plus
  active/parked sessions); no fan-out copies.
- Measured: hub 92 MB RSS with one live child on this box (Node baseline is most
  of it).

## Module map

The hub and client are split along the same seams a Rust port needs, so the
protocol path is still one obvious place to start:

| module                                                                      | owns                                                                                                                                            |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/agents.ts`                                                                 | agent discovery shapes, filtering, target resolution, URL building and `agentBaseUrl()` resolution                  |
| `src/publicUrl.ts`                                                              | pure public-origin validation and precedence: configured > observed `X-Forwarded-*`/Host > request > bind fallback |
| `src/backend.ts` + `src/modelsCompat.ts`                                    | spawn seam, backend identity/baseline capabilities, cached `--version` probe, and the version-aware read-only `models.json` compatibility guard |
| `src/directUi.ts`                                                           | direct panel HTTP contract: 1 MiB body cap, explicit errors, opaque result type                                                                 |
| `src/rpc.ts`                                                                | LF framing, response correlation, original-record passthrough                                                                                   |
| `src/hub.ts`                                                                | public `Hub` facade and shared state; one method per operation                                                                                  |
| `src/hubLive.ts`                                                            | one child: spawn, records/events, pending UI timers, footer, idle detach, bounded crash recovery                                                |
| `src/recoveryStore.ts`                                                      | durable `<data-dir>/interrupted/<logical-id>.json` marker for an interrupted turn (write, read, remove)                                         |
| `src/hubStore.ts`                                                           | `sessions.json`, JSONL disk scan, archive/trash store, restore                                                                                  |
| `src/queueStore.ts`                                                         | durable `<data-dir>/queue/<logical-id>.json` record for the hub-owned pending queue (replace, read, remove)                                     |
| `src/hubControl.ts`                                                         | snapshot/history, prompt/steer, queue/bash, policy, soft refresh                                                                                |
| `src/hubSession.ts`                                                         | model/thinking/name, tree/fork/clone/import, `/new` re-key, UI replay                                                                           |
| `src/jsonl.ts`                                                              | pure parse/window/truncate/coverage helpers (unit-tested)                                                                                       |
| `src/inboxReport.ts`                                                        | hub-owned report directories, `parse5` allowlist validation, cleanup and serving lookup                                                         |
| `src/sessionIndex.ts`                                                       | index/archive/trash record shapes and normalization                                                                                             |
| `src/worktree.ts` / `src/hubWorktree.ts`                                    | the git boundary (detect/create/list/remove/merge/dirty/merged) and hub list/remove/merge safety rules                                          |
| `src/wire.ts`                                                               | the frame constructors; the protocol table above is authoritative                                                                               |
| `src/client/app.js`                                                         | composition root: boot, DOM listeners, transport/navigation wiring; imports all features and exports nothing                                    |
| `src/client/frames.js`                                                      | protocol adapter: one frame switch, routed to feature handlers, plus socket-close reconnect                                                     |
| `src/client/navigation.js`                                                  | explicit route/navigation intents (`openSession`, `showList`, session cache helpers) installed by the composition root                          |
| `src/client/kernel/state.js`                                                | the one flat shared state container; slices are connection, dashboard, session, composer, addon/panel                                           |
| `src/client/kernel/ui.js`                                                   | the `$` helper and static element map for the shell in `index.html`                                                                             |
| `src/client/{sheetShell,clipboard,sendState}.js`                            | small seams: modal shell primitives, clipboard helpers, composer send-state selectors                                                           |
| `src/client/dashboard.js`                                                   | dashboard surface: list shell, archive/delete actions, settings entry                                                                           |
| `src/client/dashboardApi.js`                                                | dashboard HTTP surface: sessions, archives, directories, uploads                                                                                |
| `src/client/dashboardList.js`                                               | dashboard project cards, project pages and worktree groups                                                                                      |
| `src/client/dashboardPicker.js`                                             | directory picker sheet transitions and DOM                                                                                                      |
| `src/client/dashboardSettings.js`                                           | settings, archive and trash sheets                                                                                                              |
| `src/client/dashboardModel.js`                                              | pure dashboard view model (no DOM, HTTP or kernel state)                                                                                        |
| `src/client/dashboardWorktree.js`                                           | worktree create confirm and manage/delete sheet, including refusal states                                                                       |
| `src/client/session.js`                                                     | open/cache/restore and the new-session shell                                                                                                    |
| `src/client/sessionEffects.js`                                              | snapshot/restart/status/re-key/socket-close frame effects                                                                                       |
| `src/client/sessionPlan.js`                                                 | pure frame-effect plans used by `session.js` and `sessionEffects.js`                                                                            |
| `src/client/transcript.js`                                                  | snapshot/windows, live events, footer, thinking/activity state                                                                                  |
| `src/client/activity.js`                                                    | pure activity grouping/visibility model, visible-tool policy, live helpers and search-hit resolution                                            |
| `src/client/activityView.js`                                                | activity wrench buttons, live temp-row DOM, mode preference, selected-owner state and live-temp-row transitions                                 |
| `src/client/activityDrawer.js` / `activityDrawerModel.js`                   | shared activity drawer DOM (follow, message-sent, full-entry updates) and its pure state transitions                                            |
| `src/client/sheets.js`                                                      | app-owned modal sheets (settings/model/tree/export/directory/notices) and `notify` routing                                                      |
| `src/client/surface.js`                                                     | inline blocking-request surface: queue, collapse, Replace banner, answer/cancel                                                                 |
| `src/client/surfaceQueue.js`                                                | DOM-free active/queued request queue used by `surface.js`                                                                                       |
| `src/client/panelHost.js`                                                   | generic `panel` renderer registry, fallback card, draft snapshot/restore in `sessionStorage`                                                    |
| `src/client/a2ui.js`                                                        | A2UI adapter: lazy bundle import, v1.0 lifecycle, action JSON, fallback and draft hooks                                                         |
| `src/client/vendor/a2ui.esm.js`                                             | prebuilt A2UI v1.0 Lit renderer + Basic catalog, lazy-loaded; license and rebuild note beside it                                                |
| `src/client/composer.js`                                                    | composer orchestration, built-in commands                                                                                                       |
| `src/client/composerAttachments.js`                                         | attachment choose/render/prepare/upload lifecycle                                                                                               |
| `src/client/composerBash.js`                                                | optimistic bash activity items plus the hub's authoritative result                                                                              |
| `src/client/scroll.js`                                                      | shared transcript scroll seam: the only writer of the `#log` reading position                                                                   |
| `src/client/menuView.js`                                                    | command-menu visibility seam shared by composer/session/dashboard                                                                               |
| `src/client/composerInput.js`                                               | composer field clear/resize primitives shared by composer and bash                                                                              |
| `src/client/queueView.js`                                                   | queue-chip rendering shared by dashboard/session/menu/transcript                                                                                |
| `src/client/transcriptView.js`                                              | append-only transcript DOM primitives other features may use                                                                                    |
| `src/client/sessionView.js`                                                 | header/status/footer chrome and the busy indicator                                                                                              |
| `src/client/configure.js`                                                   | `installDeps` for the per-module `configureX({ ...callbacks })` boundaries                                                                      |
| `src/client/{addonUi,transcriptScale,transcriptScroll,transcriptWindow}.js` | addon status/widget cache, transcript text scale, pure scroll math, window planning                                                             |
| `src/client/{directoryPicker,sessionCache,sessionInfo,sessionGroups}.js`    | pure path math, session cache persistence, session info, cwd grouping                                                                           |
| `src/client/backgroundStore.js`                                             | pure warm/cold rules and the bounded frame log for a parked green session's store                                                               |
| `src/client/{markdown,render,attachments,commands,tree,footer}.js`          | pure/markup helpers: markdown, HTML painting, attachment encoding, command catalog, session tree, footer formatting                             |     | `src/client/{menu,controls,toast,transport}.js` | menus/queue, scale/refresh controls, notices, keyed websocket manager with park/resume |
| `tools/check-client-imports.mjs`                                            | client import-graph guard: cycles, `app.js` imports and feature-cluster boundaries                                                              |
| `tools/browser-check.mjs`                                                   | scripted client flows at 390x844 and 1280x900 against an in-process fixture Hub                                                                 |
| `tools/shot.mjs` / `tools/build-a2ui.mjs`                                   | screenshot/layout probe, and the pinned A2UI bundle rebuild                                                                                     |

CSS is split into `base`, `transcript`, `list`, `status`, `composer`, `sheets` and
`surface` files loaded in that order: one asset set, no bundler and no
per-breakpoint markup. The hub modules are intentionally thin over the same shared state; the
public `Hub` API and the wire protocol are unchanged by that split.

The client keeps one state container in `kernel/state.js`. Its keys are grouped
into five documented slices — connection, dashboard, session, composer, and
addon/panel — but the object is deliberately flat, with no reactive framework
and no per-feature stores. `kernel/ui.js` owns the single element map; feature
modules import state or UI nodes from the kernel instead of re-querying the DOM
or reaching into `app.js`.

`src/client/app.js` is the only composition root: it imports the features,
installs their `configureX({ ...callbacks })` boundaries, wires transport and
navigation, then boots. `frames.js` is the only protocol adapter: it may import
feature handlers because it routes each hub frame to them, and features never
import it. Everyone else — including other features — talks to a feature through
the callbacks its `configureX` function accepts; there is no global ports
object, no service locator and no event bus. Shared code moves down into a
module both sides import (kernel, pure helpers, and the `scroll`, `menuView`,
`composerInput`, `queueView`, `transcriptView` and `sessionView` seams) rather
than becoming another callback.

The feature clusters are dashboard (`dashboard`, `dashboardApi`,
`dashboardList`, `dashboardPicker`, `dashboardSettings`, `dashboardModel`,
`dashboardWorktree`),
session (`session`, `sessionEffects`, `sessionPlan`) and composer (`composer`,
`composerAttachments`, `composerBash`). Allowed edges: features may import
kernel, pure/domain helpers, shared seams, and same-cluster siblings; they must
not import another cluster. Only `app.js` and `frames.js` may import a feature
module at all. Nothing imports `app.js`, and the graph has no cycles.

`tools/check-client-imports.mjs` is the executable copy of that rule; the
cluster map lives in that file and nowhere else. `npm run check:imports` fails
on a cycle, an `app.js` import, a cross-cluster feature import, or a non-feature
module importing a feature handler. `tools/browser-check.mjs` is the runtime
counterpart: it drives the real client through dashboard, worktree create/delete
refusal, peer notice, composer, inline `select`, A2UI panel, transcript-window,
activity-drawer and search-hit flows at 390x844 and 1280x900, failing on
page/console errors or horizontal overflow.

## Rust port map

The split exists so this is mechanical:

| here            | Rust                                                                                                                                                                  |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/rpc.ts`    | `tokio::process::Child` + `tokio_util::codec::LinesCodec` (LF only, strip `\r`), `HashMap<Id, oneshot::Sender<Response>>`; do **not** use a Unicode-aware line reader |
| `src/hub.ts`    | `HashMap<SessionId, Session>` behind one `mpsc` command loop; `SessionState` as an enum; `tokio::time::sleep` for idle                                                |
| `src/wire.ts`   | `#[serde(tag = "t")]` enums; event passthrough with `RawValue`                                                                                                        |
| `src/server.ts` | `axum` router + `axum::extract::ws`; `include_bytes!` for the static client; reload is a supervised restart, not a module swap                                        |
| `src/reload/*`  | Node-only: generation-tagged `import()` plus `module.register`. The port may discard it and restart under supervision while keeping the same user-visible contract.   |
| `src/client/*`  | unchanged (static assets)                                                                                                                                             |
| tests           | `cargo test` for framing/frames; the same JS tests keep guarding the client                                                                                           |

Rules that keep the port cheap: no dynamic dispatch in the protocol layer, no
Node-specific APIs beyond `child_process`/`http`, explicit state enum, one writer
per child, and raw bytes/strings on the hot path.

## Open design questions

Reload/restart closed the old “hub restart kills live children” question:
`/reload` keeps sockets and respawns children from JSONL, while `/pixup-restart`
persists the live set and the new daemon reattaches it, so the dashboard's
hot/warm grouping does not change. There is no separate resume-all-on-start
path.

1. Cold attach is 1.3 s. Warm pool of one idle child per cwd? The bounded JSONL
   window hides it for reads, but a create still waits for the child; the pool
   would remove that wait (see the Pi hot-swap spike in the ticket board).
2. Worktree create/list/remove/prune are implemented across the dashboard, REST
   and CLI; the remaining worktree gaps belong to the options TOML and desktop
   surface tickets, not the lifecycle.
3. Ordering: snapshot + live events have a small race window; a durable cursor
   (`get_entries?since=<leafId>`) on reconnect closes it properly.
4. Multi-client: today each socket is independent; two phones on one session both
   get full streams (fine) but neither sees the other's optimistic input.
