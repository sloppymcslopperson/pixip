# HTTP and WebSocket API reference

Complete developer-facing reference for the current pixip daemon: every HTTP
route in `src/server.ts`, the WebSocket route and all wire frames, auth and
cross-site rules, payload limits, and download/report behavior. Behavior here is
checked against the source by `test/route-docs.test.ts`.

Base URL: `http://127.0.0.1:8137/` by default (`--host`/`--port`, or
`pixip.toml`). Responses are UTF-8 JSON unless noted, carry
`cache-control: no-store`, and errors are `{"error":"..."}` with the route's
status code. Semantics below are the current implementation, not a promise of
user authentication; see [Security boundaries](#security-boundaries).

## Contents

- [Security boundaries](#security-boundaries)
- [Limits and error model](#limits-and-error-model)
- [REST routes](#rest-routes)
  - [Static and daemon control](#static-and-daemon-control)
  - [Direct extension channel](#direct-extension-channel)
  - [Sessions and archive/trash](#sessions-and-archivetrash)
  - [Attachments and exports](#attachments-and-exports)
  - [Directories, worktrees and agents](#directories-worktrees-and-agents)
  - [Inbox and reports](#inbox-and-reports)
- [WebSocket `/ws`](#websocket-ws)
  - [Handshake and attach/park/resume](#handshake-and-attachparkresume)
  - [Hub to client frames](#hub-to-client-frames)
  - [Client to hub frames](#client-to-hub-frames)

## Security boundaries

- **Bind and authentication.** The default bind is `127.0.0.1:8137`; a
  non-loopback `--host` is an explicit opt-in and logs a warning. There is no
  user authentication on the browser API or WebSocket today. The optional seams
  documented below (`--inbox-token`, `PIXIP_SESSION_TOKEN`, the per-page CSRF
  token, and the reload nonce) are capabilities, not user login.
- **Cross-site guard (CSRF/Origin).** The daemon mints a 32-byte hex CSRF token
  at startup and injects it into served `index.html` as
  `<meta name="pixip-csrf" content="...">` (alongside
  `<meta name="pixip-reload-nonce">`). Every `POST`, `PUT`, `PATCH` and `DELETE`
  request is checked before routing, and the `/ws` upgrade is checked before
  accepting. When an `Origin` header is present, its host must equal the
  request's `Host` header, and the token must match (`?csrf=<token>` on `/ws`,
  `x-pixip-csrf` header or `csrf` query parameter on HTTP) using a timing-safe
  comparison. A refused request returns `403 {"error":"cross-site request
  refused"}`. A request with no `Origin` header (curl, CLI, tests, native
  extension clients) is allowed without the token. `X-Forwarded-Proto` and
  `X-Forwarded-Host` are never consulted by this guard; they only inform
  `publicUrl` display/discovery (see `/api/info` and `/api/agents`). GET/HEAD
  routes are not challenged by the guard.
- **`POST /api/refresh` is additionally host-local or token-gated.**
  `refreshAllowed` accepts a loopback peer (or the exact non-wildcard bind
  address) or any peer presenting the page CSRF token via `x-pixip-csrf` or
  `?csrf=`. Other peers get `403`.
- **Reload nonce.** WebSocket `reload`, `restart` and `pause_cancel` frames must
  carry the exact current `<meta name="pixip-reload-nonce">` value in `nonce`;
  missing/stale nonces are refused with a `notice` frame, never a state change.
  A successful `/reload` rotates the nonce.
- **Inbox bearer token (optional).** `--inbox-token <t>` or
  `PIXIP_INBOX_TOKEN` enables `Authorization: Bearer <t>` on the whole
  `/api/inbox` prefix (including `GET /api/inbox`, every `/api/inbox/...`
  mutation, and `POST /api/inbox/extension`). Missing/wrong tokens return
  `401 {"error":"inbox token required"}`. When unset the check is off. This does
  not authenticate the WebSocket, reports, or other REST routes.
- **Direct extension capability token.** Every spawned Pi child receives a
  random 32-byte hex `PIXIP_SESSION_TOKEN` in its environment. `POST
  /api/extension/ui` requires `Authorization: Bearer <token>`; the session is
  resolved from the token, never from a body field. Missing/unknown token is
  `401`, a known token whose session is no longer live is `409`. Revoked on
  stop/child exit/respawn/shutdown; preserved by a `/new` rekey. This endpoint
  adds no CORS relaxation: the normal cross-site guard still runs first.
- **Reports and downloads have no extra authentication.** `/reports/:name/...`
  is served on the same trust boundary as the dashboard (the optional inbox
  token does not protect it). Attachments are validated/ served from the data
  dir; report documents are validated and served with a locked-down CSP.
- **Data-dir isolation.** `--data-dir` is the only write root for pixip state
  (sessions, index, inbox, reports, uploads, exports, pending UI). The child is
  passed `--session-dir <data-dir>/sessions`; tests never touch the user's live
  `~/.pi/agent/sessions`.

## Limits and error model

Common error statuses: `400` (missing/malformed field, invalid filter or JSON),
`401` (missing/invalid bearer token), `403` (cross-site guard, refresh refused,
outside-home path), `404` (unknown route/session/message/report/file), `409`
(conflict/refused state), `413` (payload over cap), `415` (unsupported image),
`500` (unhandled/hub domain error, including unknown-session errors that do not
carry an HTTP status). Route-specific notes list the known codes.

Explicit body caps:

| area | cap | failure |
| --- | --- | --- |
| `POST /api/extension/ui` body | 1 MiB (`1024 * 1024` bytes) | `413` |
| Display surface `payload` (`surface.*`) | 256 KiB serialized; 16 surfaces per session | `413` / `409` |
| Attachment upload body (`POST /api/sessions/:id/uploads`) | 100 MiB (`MAX_UPLOAD_BYTES`) | `413` |
| Attachment image download (`GET /api/sessions/:id/files`) | file must be <= 100 MiB; magic bytes only PNG/JPEG/GIF/WebP | `413` / `415` |
| Inbox message subject | 200 characters, trimmed, non-empty | `400` |
| Inbox message body | 8 KiB (`MAX_INBOX_BODY_BYTES`) UTF-8 | `413` |
| Inbox store capacity | 200 messages by default; evicts archived, then read, then unread | oldest logged |
| Report name | `[A-Za-z0-9][A-Za-z0-9._-]{0,63}` | `400` |
| Report HTML / each asset | 1 MiB each; 10 MiB total per report directory | `413` |
| Report asset filename | one safe top-level name; letters/digits/dash/underscore/dot | `400` |
| Report draft lifetime | unattached draft swept after 24 hours | automatic |
| Plain JSON control routes other than the above | read without an explicit byte cap | — |

## REST routes

All mutating routes (`POST`/`PUT`/`PATCH`/`DELETE`) have the **CSRF** guard
described above; the tables mark any extra auth. `GET` routes have no CSRF
challenge. `{}` indicates no body/query fields. Dynamic segments in paths are
URL-decoded before use.

### Static and daemon control

| Method | Path | Auth / guard | Request | Response / notable statuses |
| --- | --- | --- | --- | --- |
| `GET` | `/` | none | — | Serves `index.html` with injected `pixip-reload-nonce` and `pixip-csrf` meta tags. Any other client asset path (for example `/app.js`, `/styles.css`, `/manifest.webmanifest`, `/icon-192.png`, `/sw.js`) is served as a static file from the client dir; missing -> `404`. In dev mode assets are read per request; otherwise from the startup asset snapshot. Content types cover `.html`, `.js`, `.css`, `.svg`, `.json`, `.webmanifest` (`application/manifest+json; charset=utf-8`) and `.png` (`image/png`). |
| `GET` | `/index.html` | none | — | Same injected page as `/`. |
| `GET` | `/health` | none | — | `200 {ok:true, wire, pid, startedAt, reloads, generation, pauseResult?}`. `wire` is `WIRE_VERSION` (`1`); `pauseResult` appears after a restart/pause result. |
| `POST` | `/api/refresh` | CSRF guard + `refreshAllowed` (loopback/exact bind or CSRF token) | body ignored | `200 {ok:true, reloaded:string[], reloads:number}` (soft refresh: assets, config, index, commands); `403 {error}` when not local and no token. |
| `GET` | `/api/info` | none | — | `200 {ok:true, wire, defaultCwd, home, publicUrl}`. `publicUrl` is the resolved browser-facing origin (configured > observed > request headers > bind). |
| `GET` | `/api/dev/panel-fixture` | none; **dev mode only** | query `fixture=long\|tabs\|questionnaire\|tool` (default `a2ui-panel.json`) | `200` raw JSON fixture from `test/fixtures/...`; `404 {error}` if missing; route absent when `--serious-mode`/not dev. |

### Direct extension channel

| Method | Path | Auth / guard | Request | Response / notable statuses |
| --- | --- | --- | --- | --- |
| `POST` | `/api/extension/ui` | CSRF guard + `Authorization: Bearer <PIXIP_SESSION_TOKEN>` | JSON, max 1 MiB. `{"method":"panel","payload":...}` blocks until the browser answers; `{"method":"surface.show"\|"surface.update","surfaceId":string,"payload":...}` or `{"method":"surface.delete","surfaceId":string}` manage non-blocking display surfaces. `surfaceId` non-empty trim, <= 200 chars. | `401` missing/invalid token; `409` session not live, too many surfaces, or unknown update surface (`404` for `surface.update` missing); `413` body/payload too large; `400` bad JSON/shape/unsaved surface payload; panel success `200 {value:...}` (undefined becomes `null`) or `200 {cancelled:true}` (client disconnect/timeout); surface success `200 {ok:true, surfaceId}`. See [Direct panel channel](ARCHITECTURE.md#direct-panel-channel). |

### Sessions and archive/trash

`SessionInfo` fields used by session routes: `id`, optional `logicalId`, `cwd`,
optional `name`, `state` (`starting|idle|busy|stopped|error`),
`model?`, `thinkingLevel?`, `messageCount?`, `sessionFile?`, `backend?`,
`branch?`, `repo?`, `worktree?` (`{repo,path,branch,pixipActive}`), `peers?`,
`protected?`, `awaitingUser?`, `interrupted?`, `lastActivity`.

| Method | Path | Auth / guard | Request | Response / notable statuses |
| --- | --- | --- | --- | --- |
| `GET` | `/api/sessions` | none | — | `200 SessionInfo[]`. |
| `POST` | `/api/sessions` | CSRF guard | JSON `{cwd?, name?, worktree?:{branch:string, base?:string}}`; `cwd` defaults to daemon `process.cwd()` | `200 SessionInfo` (spawns child and creates worktree when requested); validation/git/spawn errors -> `500 {error}` (generic handler). |
| `GET` | `/api/archived` | none | — | `200 StoredSessionInfo[]` (`state:"stopped"`, `archivedAt`, plus SessionInfo fields and `protected?`). |
| `GET` | `/api/trash` | none | — | `200 StoredSessionInfo[]` (`state:"stopped"`, `deletedAt`, `expiresAt`, plus SessionInfo fields). |
| `POST` | `/api/sessions/archive-inactive` | CSRF guard | JSON optional `{ids?: string[]}`; omitted/absent `ids` selects every stopped, unprotected session; provided array filters by Pi or logical id | `200 {ok:true, archived:number, failed:[{id,error}], sessions:SessionInfo[]}`. Never archives protected or non-stopped sessions. |
| `POST` | `/api/sessions/:id/stop` | CSRF guard | — | `200 SessionInfo` (detached, JSONL kept); unknown session `500 {error}`. |
| `POST` | `/api/sessions/:id/protect` | CSRF guard | JSON `{protected?:boolean, value?:boolean}`; default true; only literal `false` clears | `200 {ok:true, session:SessionInfo}` with `protected` reflected (or absent when cleared). |
| `POST` | `/api/sessions/:id/archive` | CSRF guard | — | `200 {ok:true, session:SessionInfo}`; moves JSONL/index to archive; busy/starting refused with `500 {error}`. |
| `DELETE` | `/api/sessions/:id` | CSRF guard | — | `200 {ok:true, session:SessionInfo, undo:{token:string, expiresAt:number}}`; moves to trash with undo grace; busy/starting refused with `500 {error}`. |
| `POST` | `/api/archived/:id/restore` | CSRF guard | — | `200 {ok:true, session:SessionInfo}`; moves archived files back to active sessions. Errors -> `500 {error}`. |
| `DELETE` | `/api/archived/:id` | CSRF guard | — | `200 {ok:true}`; permanently purges archived directory. Unknown -> `500 {error}`. |
| `POST` | `/api/trash/:id/restore` | CSRF guard | — | `200 {ok:true, session:SessionInfo}`; restores from trash. Errors -> `500 {error}`. |
| `DELETE` | `/api/trash/:id` | CSRF guard | — | `200 {ok:true}`; permanently purges trash entry. Unknown -> `500 {error}`. |

### Attachments and exports

| Method | Path | Auth / guard | Request | Response / notable statuses |
| --- | --- | --- | --- | --- |
| `POST` | `/api/sessions/:id/uploads` | CSRF guard | Raw binary body (not JSON), max 100 MiB; query `name` defaults to `file`; name sanitized to a safe filename. Stored under `<data-dir>/uploads/<logical-session>/<uuid>-<safeName>`. | `200 {ok:true, path:string, name:string, size:number}`; oversized body `413 {error:"file is too large (max 100 MB)"}`; unknown/not-attached session -> `500 {error}`. Cleared on `/new`, archive and delete; kept across stop/attach. |
| `GET` | `/api/sessions/:id/files` | none | query `path` must be absolute | `200` raw image with `content-type` from magic bytes, `content-length`, `content-disposition: attachment; filename="<safe basename>"`, `cache-control: no-store`. `400` non-absolute/ non-regular file; `404` unknown session or file not found; `413` file > 100 MiB; `415` not a supported PNG/JPEG/GIF/WebP image. |
| `GET` | `/api/sessions/:id/export.html` | none | — | `200` rendered HTML with `content-type: text/html; charset=utf-8`, `content-disposition: attachment; filename="<basename>"`, `cache-control: no-store`. Generates/caches `<data-dir>/exports/<slug>-<8-char-id>.html` via Pi `export_html` when needed. `404 {error:"not found"}` if the session/file is absent; missing live child can surface `500`. |
| `GET` | `/api/sessions/:id/export.jsonl` | none | — | `200` the session JSONL unmodified with `content-type: application/x-ndjson`, `content-disposition: attachment; filename="<basename>"`, `cache-control: no-store`; `404 {error:"not found"}` when no session file exists. |

### Directories, worktrees and agents

| Method | Path | Auth / guard | Request | Response / notable statuses |
| --- | --- | --- | --- | --- |
| `GET` | `/api/dirs` | none | query `path?` (`~`/`~/...`/relative resolves under home; default home) | `200 {path, home, parent:string\|null, entries:[{name,path,repo:boolean}]}`; dot-directories and files omitted; entries sorted repos first then name. `403` outside home/unreadable; `404` not a directory; `400` bad input. |
| `POST` | `/api/dirs` | CSRF guard | JSON `{path?, name}`; `name` is one visible segment, no dot-prefix/traversal/separators, <=255 chars | `200 {path:string}` for the created folder; `400` invalid name, `403` outside home, `404` parent missing, `409` already exists. Malformed JSON falls through to `500`. |
| `GET` | `/api/worktrees` | none | query `cwd` required (any path inside repo) | `200 {repo:string, worktrees:WorktreeEntry[]}` where entry is `{repo,path,branch,head?,bare,detached,dirty,changedFiles,pixipActive}`; `400 {error}` missing cwd or git error. Follows bind like other dashboard routes; no token. |
| `DELETE` | `/api/worktrees` | CSRF guard | JSON `{cwd:string, worktree:{branch:string}, force?:boolean}` | `200 {ok:true, worktree}` on removal; `409 {error, reason, worktree, sessions?}` with `reason:"referenced"\|"dirty"\|"external"`; `400 {error}` missing cwd/branch; other errors `500`. `force` only overrides dirty, never references/external. |
| `POST` | `/api/worktrees/merge` | CSRF guard | JSON `{path:string, into?:string}` | `200 {merged:true, status:"merged"\|"already-merged", worktree, target, commit, fastForward}`; `409 {error, merged:false, reason, message, worktree, target?, tree?, changedFiles?, conflicts?}` for refusal/conflict (`reason`: `external\|dirty\|detached\|target-not-checked-out\|unborn\|conflict`); `400 {error}` malformed JSON/missing path/invalid into/git errors. Never pushes or removes tree. |
| `GET` | `/api/agents` | none | query filters: `all` (`1/true/0/false`), `cwd`, `repo`, `state` (`starting\|idle\|busy\|stopped\|error`), `query`, `self`; unknown/empty/bad filter -> `400` | `200 {agents:AgentInfo[], count:number, publicUrl:string}`. Each row: `id, logicalId, name, state, cwd, repo?, branch?, worktree?, awaitingUser, lastActivity, isSelf, url, stored?("archive"\|"trash"), archivedAt?, deletedAt?, expiresAt?, lastDelivery?`. `all=1` includes archive/trash rows; active rows carry latest `lastDelivery`. URLs use `<publicUrl>/#s=<routeId>`. |
| `POST` | `/api/agents/:target/messages` | CSRF guard | path target (percent-encoded; exact id/logical id wins, then unique active name/id prefix; archive/trash require exact id); JSON `{message:string, sender?:string}` (`text` also accepted as message fallback; sender defaults `local-shell`, <=128 chars, no control chars) | `200 AgentSendAck {deliveryId, target:{id,name,url,stateBefore,stateAfter}, delivered, woken, streaming, at}`; `400` invalid body/target/sender; `404` unknown target; `409` ambiguous target with `{error,candidates}`. Invalid percent-encoding -> `400`. |

### Inbox and reports

The whole `/api/inbox` prefix (including the exact base and all sub-routes) runs
the optional **inbox bearer token** check first, then the normal CSRF guard for
mutations. `InboxMessage`/`InboxView` fields: `id, subject, body,
purpose, createdAt, readAt:string|null, archivedAt:string|null,
sender:{logicalId,name,cwd?,branch?,piId?}, reportName?, senderStatus:
"running"|"idle"|"stopped"|"archived"|"deleted"`. Purposes are
`attention-needed`, `deliverable`, `reports`, `extra-info`, `no-rush`.

| Method | Path | Auth / guard | Request | Response / notable statuses |
| --- | --- | --- | --- | --- |
| `GET` | `/api/inbox` | inbox token if enabled | query `archived=1`, `all=1`, `filter=all\|unread\|read`, `purpose=<one of the five purposes>`; invalid/unknown values are ignored | `200 InboxList {messages:InboxView[], unread:number, total:number, limit:number, deleted?:[{id,deletedAt}]}`. `deleted` tombstones appear only with `all=1`. Default lists non-archived newest-first. |
| `POST` | `/api/inbox` | inbox token + CSRF guard | JSON `{subject:string, body:string, purpose?:string, sessionId?:string, reportName?:string}`; `subject` and `body` required; missing/non-string -> `400`; purpose defaults `attention-needed` | `200 {ok:true, message:InboxView}`; `400` empty/too-long subject or invalid purpose; `413` body > 8 KiB or report limits; `404/409` missing/unwritten report; request errors via generic handler where unhandled. Sender is resolved from `sessionId`/`PIXIP_SESSION_ID` or labelled `local shell`. |
| `POST` | `/api/inbox/reports` | inbox token + CSRF guard | JSON `{action:"new"\|"write"\|"add_asset"\|"remove_asset"\|"show", name, html?, existingHtml?, path?, filename?, asset?}` | `200 {ok:true, report}` where report is action-specific: `new` -> `{name,url,bytes:0}`, `write` -> `{name,url,bytes}`, `add_asset`/`remove_asset` -> `{name,url,asset}`, `show` -> `{name,url,html,assets:string[],attached:string[]}`. Report validation/conflict/limit errors use `400/404/409/413`. `write` requires exact `existingHtml` when overwriting; `add_asset` needs absolute local path. |
| `POST` | `/api/inbox/extension` | inbox token + CSRF guard | — | `200 {ok:true, announced:boolean}`; `announced` is true only on the first announce per daemon run (in-memory, reveals the empty inbox bar). |
| `POST` | `/api/inbox/read-all` | inbox token + CSRF guard | — | `200 {ok:true, read:number}` count of active (non-archived) unread messages marked read. |
| `POST` | `/api/inbox/:id/read` | inbox token + CSRF guard | path id (special `all` also supported) | `200 {ok:true, read:number}` changed count; unknown id `404 {error}`. |
| `POST` | `/api/inbox/:id/archive` | inbox token + CSRF guard | path id | `200 {ok:true}`; unknown id `404 {error}`. |
| `POST` | `/api/inbox/:id/restore` | inbox token + CSRF guard | path id | `200 {ok:true}`; unknown id `404 {error}`. |
| `DELETE` | `/api/inbox/:id` | inbox token + CSRF guard | path id | `200 {ok:true}`; records a tombstone; unknown id `404 {error}`; deleting/evicting the last message referencing a report removes that report when unreferenced. |
| `GET` | `/reports/:name` | none | path name; optional query preserved in redirect | `301` with `location: /reports/<name>/` (no-store); no body. |
| `GET` | `/reports/:name/` | none | — | `200` report `index.html` with `content-type: text/html; charset=utf-8`, `content-length`, `cache-control: no-store`, `content-security-policy` (`REPORT_CSP`: `default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; connect-src 'none'; media-src 'none'`), `x-content-type-options: nosniff`, `referrer-policy: no-referrer`. Missing report/HTML or invalid name -> `400/404` JSON `{error}`. |
| `GET` | `/reports/:name/:asset` | none | path asset is one top-level filename (`index.html` maps to the document; nested paths are rejected `404`) | `200` raw top-level report asset with the report's content type and the same no-store/CSP/nosniff/no-referrer headers; `404 {error}` for unknown/missing/nested asset. |

Report sandbox summary: accepted HTML is parsed and allowlisted (`parse5`) to
structural/content tags and safe attributes; scripts, iframes, objects/embeds,
event handlers, `javascript:` URLs, meta refresh and form submission are
rejected. CSS rejects `@import`, `expression()`, `behavior`, `-moz-binding` and
`javascript:`, and `url()` must target a top-level asset or a small base64
image; SVG `<use>` is same-document only; raster assets are checked by magic
bytes. Limits: 1 MiB HTML, 1 MiB per asset, 10 MiB per report directory, names
`[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. Reports are agent-only (written through
`POST /api/inbox/reports`), referenced by inbox `reportName`, and unreferenced
drafts are removed after 24 hours or when the last referencing message is
deleted/evicted.

## WebSocket `/ws`

### Handshake and attach/park/resume

- **Route:** `GET /ws` with WebSocket upgrade. The upgrade handler rejects any
  other path by destroying the socket. The same cross-site guard applies: a
  browser `Origin` must match `Host` and present the page token as
  `?csrf=<token>`; a request with no `Origin` is allowed without it. On upgrade
  the hub observes the browser origin for `publicUrl` (in memory).
- **Query:** `csrf` (page token for origin-bearing requests), optional
  `session=<id>` (omit for the dashboard/session-less socket), optional
  `since=<entry-id>` (durable cursor for reconnect delta).
- **Session-less socket:** immediately sends `hello` and `inbox`, then streams
  `sessions` and `inbox` updates; accepts session-control frames (`create`,
  `stop`, `reload`, `restart`, `watch_cancel`, `pause_cancel`) and rejects
  session-only frames with an `error` frame (`"<type>" needs a session`).
- **Session socket:** without `since`, first paints the bounded JSONL window
  (`snapshot`, with a stopped session shown as `starting`), then attaches/spawns
  the child and sends `policy`, addon/UI replay, queued/pending inputs, display
  surfaces, the catch-up `snapshot` (`resume:true`), footer and commands. With
  `since`, skips the provisional window and sends the cursor delta
  (`resume:true`). `park` always keeps the socket and rekey listener; it drops
  the list watcher, and mutes the session subscription only for busy/yellow
  sessions (green/idle subscriptions stay for the client's warm cache).
  `resume {since?}` resubscribes/replays or answers a warm green resume with
  silence. A `/new`, `new_session`, `fork`, `clone` or `import` rekey sends
  `opened` with `rekey:true`. Unknown frame types -> `error`.
- **Wire version:** `WIRE_VERSION` is currently `1`; `v` appears on `hello`
  and `sessions`. Frames are JSON text objects with `t`; unknown additive
  fields are ignored. Events are forwarded verbatim inside `{"t":"event","ev":<raw Pi record>}`.

### Hub to client frames

| frame (`t`) | fields | purpose |
| --- | --- | --- |
| `hello` | `v`, `sessions`, `defaultCwd`, `home` | first frame on a session-less socket |
| `sessions` | `v`, `sessions` | dashboard session list refresh |
| `snapshot` | `session`, `entries`, `leafId`, `more`, `resume?`, `replace?` | place or append the transcript window; `replace` drops pre-replacement windows |
| `entry` | `id`, `entry` or `error` | answer to lazy full-entry expansion; `entry:null` with reason when not on disk yet |
| `history` | `entries`, `more` | answer to `earlier`: preceding window |
| `search` | `requestId`, plus search payload | answer to full-history `search` (snippets) |
| `search_entry` | `requestId`, `id`, `entry`, `error?` | answer to one search-entry preview |
| `status` | `session` | session state/name/model/status change |
| `event` | `ev` (raw Pi record) | verbatim Pi RPC event |
| `opened` | `session`, `rekey?` | reply to `create`; `rekey:true` after `/new`/fork/clone/import/id change |
| `copy` | `text` | answer to `copy`: last assistant text or `null` |
| `policy` | `policy:{allow,deny,bash}` | effective per-session command policy, sent on attach |
| `commands` | `commands:[{name,description?,source}]` | live `/` command menu, sent on attach |
| `queue` | `steering`, `followUp` | answer to `clear_queue`: restored texts removed from Pi's queue |
| `queue_state` | `steering`, `followUp` | hub-owned queue cache replayed on attach/resume |
| `pending_input` | `op` (`add`/`remove`/`reset`), `id?`, `session`, `text?`, `kind?`, `at?`, `inputs?` | hub-owned accepted prompt/steer echo; `reset` on reconnect |
| `tree` | `tree`, `leafId` | answer to `tree` (read-only session tree) |
| `fork` | `text`, `cancelled` | answer to `fork`; new session arrives as `opened` with `rekey` |
| `clone` | `cancelled` | answer to `clone`; same rekey path |
| `import` | `cancelled` | answer to `import`; switched session arrives as `opened` |
| `export` | `html`, `jsonl` (null if no JSONL exists) | download URLs for export routes |
| `bash` | `id`, `command`, `excludeFromContext?`, `output?`, `exitCode?`, `cancelled?`, `truncated?`, `fullOutputPath?`, `error?` | terminal `!`/`!!` result or failure |
| `footer` | `footer` (`FooterData`: cwd, home, branch?, name?, tokens, cost, context, autoCompact, model, thinking, providerCount) | raw status-line data |
| `models` | `models`, `current` | model picker contents |
| `thinking` | `levels`, `current` | thinking-level picker contents |
| `inbox` | `inbox` (`InboxSummary`: unread, total, limit, newest?, extension?) | inbox badge/summary update |
| `live_thinking` | `text`, `active` | derived in-progress thought restored on attach |
| `ui_need_time` | `id`, `method`, `title`, `timeoutMs` | ask whether to keep a blocking dialog alive |
| `panel_draft` | `id`, `draft` | restore a shelved panel draft |
| `ui_timeout` | `id` | drop expired UI surface without answering it |
| `ui_withdraw` | `id` | drop a withdrawn/direct request silently |
| `display_reset` | `surfaces`, `activeId` | authoritative display-surface cache replay |
| `display_show` | `surface`, `activeId` | one display surface shown/updated |
| `display_delete` | `surfaceId`, `activeId` | one display surface deleted |
| `display_active` | `surfaceId` | active display surface switched |
| `display_state` | `surfaceId`, `state` | synced data-model state for one display surface |
| `reasks` | `requests` | timed-out requests recorded for re-ask cards |
| `notice` | `text` plus reload/restart/pause/watch fields (`reload?`, `restart?`, `status?`, `blockers?`, `pause?`, `pauseKind?`, `paused?`, `pauseResult?`, `watchDeferred?`, `watchError?`, `at?`, `resumed?`, `skipped?`) | ephemeral local notice (never a Pi record) |
| `restarting` | — | old daemon is being replaced |
| `error` | `message` | protocol/command failure |

### Client to hub frames

| frame (`t`) | fields | maps to / answer |
| --- | --- | --- |
| `create` | `cwd?`, `name?`, `worktree?` | spawn a new session; answer `opened` |
| `stop` | — | detach the child, keep JSONL; answer `status` |
| `reload` | `nonce`, `pause?` | daemon-wide asset/policy/code reload; requires page nonce; notice on refusal/result |
| `restart` | `nonce`, `force?`, `pause?`, `now?` | replace the daemon; requires page nonce; notice frames |
| `watch_cancel` | — | cancel a deferred `--watch` reload |
| `pause_cancel` | `nonce`, `mode?: "resume"\|"keep"` | cancel/resume a timed-out pause plan; requires page nonce |
| `prompt` | `text`, `streamingBehavior?`, `requestId?`, `images?` | Pi `prompt`; idle or with explicit `streamingBehavior` (`steer`/`followUp`); `requestId` joins pending echo |
| `steer` | `text`, `requestId?`, `images?` | Pi `prompt` with `streamingBehavior:"steer"`; queue cache/replay |
| `clear_queue` | — | Pi `clear_queue`; answer `queue` |
| `bash` | `id`, `command`, `excludeFromContext?` | Pi `bash`; streamed updates via events, final `bash` frame |
| `abort` | — | Pi `abort` |
| `abort_bash` | — | abort running bash |
| `continue` | — | user-gated continuation of an interrupted turn (one fixed prompt; second refused) |
| `entry` | `id` | lazy full JSONL entry; answer `entry` |
| `earlier` | `before` | preceding JSONL window; answer `history` |
| `search` | `requestId`, `options` | full-history search; answer `search` |
| `search_entry` | `requestId`, `id` | one full entry for a search hit; answer `search_entry` |
| `models` | — | Pi available models; answer `models` |
| `thinking` | — | Pi thinking levels; answer `thinking` |
| `set_model` | `provider`, `modelId` | set model directly |
| `set_thinking` | `level` | set thinking level directly |
| `set_model_query` | `query` | resolve exact/unique suffix/prefix then set model |
| `set_thinking_query` | `query` | resolve then set thinking level |
| `compact` | `instructions?` | Pi `compact` with optional custom instructions |
| `set_session_name` | `name` | Pi `set_session_name` |
| `copy` | — | Pi last assistant text; answer `copy` |
| `tree` | — | Pi `get_tree`; answer `tree` |
| `fork` | `entryId` | Pi `fork`, then rekey (`opened` with `rekey`); answer `fork` |
| `clone` | — | Pi `clone`, then rekey; answer `clone` |
| `import` | `path` | copy JSONL into session dir, switch/rekey; answer `import` |
| `export` | — | Pi `export_html`; answer `export` with download URLs |
| `resnapshot` | — | full `snapshot` with `replace:true` |
| `display_action` | `surfaceId`, `value` | forward a display-surface action to the session |
| `display_select` | `surfaceId` | switch active cached display surface |
| `display_draft` | `surfaceId`, `draft` | persist in-progress display-surface draft |
| `ui` | `id`, `value`/`confirmed`/`cancelled` | `extension_ui_response` (or resolves a held direct panel HTTP response) |
| `ui_draft` | `id`, `draft` | keep a panel draft on live/persisted pending request; never answers it |
| `ui_more_time` | `id`, `more`, `draft?` | extend or shelve a pending dialog |
| `reask` | `id`, `action` (`ask` default) | ask the agent to re-issue a timed-out request |
| `park` | — | keep socket open, drop session/list subscriptions per colour rules; stays resumable |
| `resume` | `since?` | re-subscribe/resume from cursor or wake a green-parked socket (no-op with silence when warm) |

For the narrative attach, replay, re-key, background-cache and pending-UI
guarantees, see [ARCHITECTURE.md](ARCHITECTURE.md#wire-protocol-v1) and
[docs/feature-inventory/90-host-protocol.md](feature-inventory/90-host-protocol.md).
Report and inbox behavior is detailed in
[docs/feature-inventory/60-inbox-reports.md](feature-inventory/60-inbox-reports.md).
