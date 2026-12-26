# pixip-inbox

An opt-in Pi extension that registers one `inbox` tool with `send`, `report`,
`list` and `read` actions, so an agent can leave a durable message in the pixip
dashboard inbox, manage an HTML report, and read messages (including a copied
`[pixip-ref=inbox/<id>]` tag) without shell quoting or opening the web UI.

```ts
inbox({
	action: "send",
	subject: "Review the migration",
	body: "The staging build is green; the logs are at /tmp/deploy.log.",
	purpose: "attention-needed",
});
inbox({ action: "list" });
inbox({ action: "list", filter: "unread" });
inbox({ action: "list", archived: true });
inbox({ action: "read", ref: "[pixip-ref=inbox/<id>]" });
inbox({ action: "read", ref: "<id>" });
```

## Send

Purposes are `attention-needed`, `deliverable`, `reports`, `extra-info` and
`no-rush`. The message outlives the session and appears in the dashboard inbox
sheet; the hub attributes it to the calling session through `PIXIP_SESSION_ID`.

Use it for something worth surfacing outside ordinary session conversation — a
result, a decision to weigh, or a time-sensitive question the user should see even
after the session stops. It is **not** a replacement for a blocking questionnaire
or dialog: if you need the answer to continue the current turn, ask in-turn and
keep the session waiting. When the user does reply from the inbox, the sender link
reopens this session with a `[pixip-ref=inbox/<id>]` chip in the composer, and the
user's send is what resumes a stopped session — the message alone never wakes an
agent.

## List and read

`inbox({ action: "list" })` returns message summaries (id, ref tag, subject,
purpose, sender and sender status, time, read/archived flags, and any attached
report name). It never marks anything read. Filters: `filter` is `all` (default),
`unread` or `read`; `archived: true` lists archived messages instead of active
ones; `purpose` narrows to one purpose.

`inbox({ action: "read", ref })` accepts a full `[pixip-ref=inbox/<id>]` tag, a
bare message id, or a unique id prefix. It returns subject, purpose, sender,
time, active/archived and read/unread state, any attached report, and the body
capped at 4 KB with a truncation note. Reading is non-mutating by default; pass
`markRead: true` to mark the message read in the dashboard. A deleted message
reports "was deleted", an unknown one "unknown inbox message", and an ambiguous
prefix lists its matches — the same outcomes as `pixip ref`, as a tool error
instead of a crash.

## Offline

The tool is a thin REST client: it requires `PIXIP_DAEMON_URL` (normally injected
by the hub into every Pi child) and never reads or writes `<data-dir>/inbox.json`
itself. With no daemon running, resolve a copied tag offline with
`pixip ref '[pixip-ref=inbox/<id>]'` against the same `--data-dir`. Outside pixip,
`inbox` returns an actionable tool error saying the daemon is unreachable and
pointing at `pixip ref`.

## HTML reports

`inbox({ action: "report", ... })` creates and edits an HTML report attached to an
inbox message. Call `action: "report"` with no `reportAction` for the built-in
help. The agent never edits the report files directly; every write is validated
by the hub.

```ts
inbox({ action: "report", reportAction: "new", name: "migration" });
inbox({ action: "report", reportAction: "add_asset", name: "migration", path: "/tmp/chart.png" });
inbox({ action: "report", reportAction: "write", name: "migration", html: "<!doctype html>…" });
inbox({
	action: "send",
	subject: "Migration report",
	body: "The staging run is green.",
	purpose: "deliverable",
	reportName: "migration",
});
```

- `reportAction: "write"` requires `existingHtml` (the exact output of
  `reportAction: "show"`) when overwriting an existing report; the first write
  omits it.
- `add_asset` copies a local PNG/JPEG/GIF/WebP/SVG/CSS/WOFF/WOFF2/TTF/OTF into
  the report and returns the top-level filename to reference. Images are capped
  at 1 MiB, `index.html` at 1 MiB and the whole report at 10 MiB.
- HTML is parsed and allowlisted: no JavaScript, iframes, objects/embeds,
  event handlers, external resource loads or form submission. External `<a>`
  navigation links are allowed; download remote images and add them with
  `add_asset`.
- The report is served at `/reports/<name>/` with a locked-down CSP. A report can
  be referenced by more than one message; the directory is removed when the last
  referencing message is deleted or evicted.

## REST boundary

The tool is a thin client for `${PIXIP_DAEMON_URL}/api/inbox`:

- `PIXIP_DAEMON_URL` is required and normally injected by the hub into every Pi
  child. Outside pixip, set it explicitly; the extension never guesses an
  address and never writes `<data-dir>/inbox.json`.
- `PIXIP_INBOX_TOKEN` is sent as `Authorization: Bearer` only when it is set.
- A missing daemon, wrong token, oversized body, unknown action, missing required
  field or field belonging to another action comes back as an actionable tool
  error string, not a crash. For example `action "send" requires subject, body,
purpose`, `action "list" does not accept ref`; unrecognized extra fields are
  ignored.
- `send`, `report` and `read` with `markRead: true` POST to the routes above;
  `list` and `read` use `GET /api/inbox` (with `all=1` for `read`, which also
  exposes deleted ids so a tombstone reads as "deleted").

## Install / opt in

```bash
pi install /path/to/pixip/extensions/pixip-inbox
# or load it for one run:
pi -e /path/to/pixip/extensions/pixip-inbox/src/index.ts
```

pixip does not auto-register extensions: it spawns the real `pi` binary, so the
tool is available only in sessions whose extension set includes this package.
Existing extensions and the hub's plugin-transparency invariant are untouched.

## Develop

```bash
npm run check --workspace pixip-inbox
```
