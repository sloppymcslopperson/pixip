# Press release FAQ — working notes

Derived from the discussion. Status tags are for the audit:
**[settled]** decided, **[building]** in progress, **[planned]** later,
**[verify]** claim to check against current or in-ticket behavior.

This file explains the PR; it does not override it.

## Positioning

**What is PixiP?**
A self-hosted web front-end for Pi coding agents, running on your own hardware.
It starts, watches, answers and resumes sessions from a phone or desktop. Not a
hosted service, not a replacement for Pi.

**Who is it for?**
One technical person running several sessions on a machine they control, plus
trusted collaborators. Not teams, not multi-tenant, no roles. **[settled]**

**Is it a Pi replacement?**
No. Pi is the agent; PixiP is the workspace around it. **[settled]**

## Pi

**Do I need Pi installed?**
Yes. PixiP does not ship or embed a Pi binary; it spawns a Pi or Pi-Bolt
executable you provide. Select it with `--pi`, `PIXIP_PI`, or `[pi].bin` in
`<data-dir>/pixip.toml`; without one configured, startup fails with an install
hint instead of falling back to a global `pi` on `PATH`. **[settled]**

**Does it use my existing Pi setup?**
Yes. The configured executable reads the same Pi agent configuration,
extensions, provider connections and auth; PixiP isolates session files with
`--session-dir <data-dir>/sessions`. **[settled]**

**Can I use my own Pi?**
That is the only mode. Every child is your configured Pi or Pi-Bolt executable,
selected by `--pi`, `PIXIP_PI` or `[pi].bin`; the active binary and version are
shown in session diagnostics. A2UI and extension panels use the shared direct
channel, so they work with stock Pi when the opt-in extension and `pixip-panel`
are installed. **[settled]**

**Why not bundle Pi?**
PixiP deliberately has no embedded Pi SDK or bundled binary. Every child uses
the baseline `rpc-v1` + `print-titles` capability contract, and `/reload`
respawns children from their JSONL through the configured executable instead of
needing a host handshake or in-place reload command. Your Pi's version,
extensions and updates stay under your control. **[settled]**

**What is different from a bundled-Pi setup?**
There is no bundled mode to switch from: the embedded host is retired and every
configured Pi/Pi-Bolt gets the same baseline contract and direct panel channel.
Diagnostics expose the executable, Pi version, distribution identity and
`models.json` compatibility rather than host-specific diagnostics. **[settled]**

**Will my extensions work?**
They load from your Pi's normal directories because the configured Pi executable
loads them. PixiP's own agent tools (questionnaire, A2UI, show-image, inbox,
agents, wait) are opt-in local checkouts installed with `pi install <path>`, not
bundled built-ins. PixiP does not pin an older bundled Pi; diagnostics show the
configured version and `models.json` compatibility so skew is visible. **[settled]**

## Security and deployment

**Does PixiP authenticate users or sandbox agents?**
No. Authentication, authorization and sandboxing are the host's job. **[settled]**

**How do I know who sent a message?**
It does not attribute messages to users today: PixiP does not parse
`X-Forwarded-User` and has no per-user identity. Multiple trusted devices share
the same session as the same user. **[settled]**

**Can I expose it to the internet?**
It is designed to sit behind your tunnel, VPN or proxy. If you bind it publicly,
that is your call and your responsibility, and the app says so. **[settled]**

**What does the process need?**
No root. Node >= 22.19, a configured Pi/Pi-Bolt executable, and a writable
`--data-dir`; it writes state, sessions, runtime-dir fallback and reports only
under that directory (never `$HOME`). It binds only to the `--host`/`--port`
given at startup (default `127.0.0.1:8137`), and the endpoint surface is
documented in `docs/API.md` with an Origin/CSRF guard and optional inbox bearer
token, though no user login. Wrapping it in Docker, a MicroVM or a VPS still
needs Node and a mounted data dir; it is not a single static binary. **[verify]**

**Are the HTML reports safe?**
Reports are sanitized and guarded, and a browser-level regression proves it:
`tools/browser-check.mjs` opens a report in a fresh page and checks no scripts,
frames or remote resources, an inert form click neither navigates nor submits,
and no request reaches `/api/` or another origin; `test/inboxReport.test.ts`
checks the validator, full security-header set (including the locked-down CSP),
redirect, traversal and 404s. Creating a report uses the opt-in `pixip-inbox`
extension's `inbox` tool, not a base-install built-in. **[settled]**

## Sessions and devices

**What happens when the network drops?**
Transcripts are durable in JSONL; reconnecting uses a durable cursor and asks only
for the delta, so history is not resent. A turn in flight when the daemon stops is
lost, so it resumes from the last completed record. **[settled]**

**Can I use more than one device?**
Session activity is broadcast to connected devices, so several trusted devices
can view and type into the same session; there is no explicit handoff control and
two devices sending at once is the hard case. **[verify]**

**Is pair-programming supported?**
Only in the sense that multiple trusted people/devices can share the same
sessions. There are no roles, per-user permissions, message attribution or
`X-Forwarded-User` parsing. **[verify]**

**What about notifications?**
There is no push or mobile notification mechanism today. Web Push is tracked in
the backlog and depends on HTTPS/PWA; in-app state (header dot, inbox bar) only
shows while a tab is open. **[settled]**

## Features and status

**Worktrees?**
Create, join, list, remove and prune are current, plus an explicit safe merge
command (`pixip worktree merge <path> [--into <branch>]` and
`POST /api/worktrees/merge`): both trees must be clean, the main checkout is
never switched, merges fast-forward or use git's default merge commit, and
conflicts are aborted and restored. There is no dashboard merge button. **[settled]**

**Hot reload?**
`/reload` (or `pixip reload`) swaps client assets, command policy, session index
and daemon code in place when idle, respawns live children from JSONL, and
refuses busy sessions with a pause opt-in instead of interrupting. `--watch` is
off by default, debounces `src/` and `extensions/` by 200 ms and uses the same
gate; dev mode otherwise re-reads client assets per request. **[settled]**

**Sysadmin lock-down?**
There is no single lock-down flag. `--serious-mode` only serves the startup
client-asset snapshot and disables the dev panel fixture; `/reload` and config
edits remain available. **[verify]**

**Config format?**
`<data-dir>/pixip.toml` is current for admin program defaults (`host`, `port`,
`idle_ms`, `title_model`, `public_url`, the optional `[pi]` pin and the
`[pending_ui]` timeouts), read once at startup with CLI flags winning. It is
limited to those keys; `pixip.json` is the separate per-data-dir command policy.
There is no extensive `config.toml`. **[settled]**

**PWA?**
Current as an installable no-cache shell: web app manifest, Home Screen icons and
a registration-only service worker on an HTTPS origin. It has no offline cache
or fetch handler by design, asks for no notification permission, and web push
remains backlog; hot reload still goes straight to the daemon's `no-store`
assets. **[settled]**

**What is not current today?**
Known absent: admin lock-down flag, user authentication/per-user attribution,
web push/mobile notifications (the PWA shell itself is current, without
notifications), desktop-specific surface, and `@file` completion. TOML admin
defaults are current as `pixip.toml`. To verify: Windows/macOS support.
**[verify]**

**How is it built?**
PixiP is developed in PixiP. Features are proven in the current prototype first;
the rewrite re-implements proven behavior. Offline caching and web push remain
the deliberate PWA exceptions. **[settled]**

## Remaining open items for the audit

Reconciled against current master: Pi is user-provided only (no bundled binary or
embedded host); reports are sanitized/guarded and covered by
`test/inboxReport.test.ts` and `tools/browser-check.mjs`; worktree merge is
current as CLI/REST; `pixip.toml` admin defaults are current; extensions are
opt-in local checkouts.

1. Platforms: Windows/macOS/Linux — current or in-ticket? Unverified.
2. Notifications: the no-cache PWA shell is current, but web push is not;
   confirm the PR drops the mobile-notifications claim.
3. Pair-programming: attribution and roles do not exist; confirm the PR narrows
   the claim to trusted shared devices.
4. Lock-down flag: no single flag; confirm `--serious-mode` is not overstated.
5. Desktop surface: still a backlog shape, not current; confirm the PR scopes
   the claim to phone-first responsive.
