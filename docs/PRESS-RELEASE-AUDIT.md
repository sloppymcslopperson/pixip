# Press release deviation audit

Source: `docs/PRESS-RELEASE.md` (unedited draft).
Reality: current `master` (after merged tickets through archive-stale-menu and the PWA shell), strict FIT board.
Legend: **current** = runs on master; **in-ticket** = a ticket or branch exists;
**missing** = neither current nor ticketed; **wording** = true but overstated.

## Must fix: claims that are not true today

| PR claim | Today | Evidence | Fix |
| --- | --- | --- | --- |
| "available for free, right now, from NPM or Github" | Not published. `private: true`, no release workflow, no npm package. | `package.json`, no `.github/workflows` | "will be available" or publish first. |
| "just run the program ... and begin prompting" | Needs Node >= 22.19, `npm install`, a configured Pi or Pi-Bolt executable (`--pi`, `PIXIP_PI`, or `[pi].bin`; startup fails with a hint when none is configured), and a configured model provider. Agent tools are opt-in local-checkout extensions installed with `pi install <path>`. No published bin. | `package.json` engines; README install/backend sections; `bin/pixip.ts`; `src/optionsFile.ts` | State the prerequisites, or ship an installer/npx path. |
| "Windows, Mac, or Linux" | No CI matrix, no platform ticket, daemon uses `SIGTERM`/`SIGKILL` and POSIX-style signals. Unverified. | no `.github`; `src/daemon.ts` | Verify and ticket, or scope the claim. |
| "support for mobile notifications" | No notification code and no notification permission request. The no-cache PWA shell is current, but Web Push remains backlog and is not wired up. | `src/client/sw.js`, `src/client/pwa.js`; backlog Web Push ticket (`90-web-push-notifications`) | Remove, or say "in-app while a tab is open" if that is what ships. |
| "pair-programming ... X-Forwarded-User ... show who sent user messages" | No header parsing anywhere. Multiple trusted clients can attach to one session; there is no attribution, per-user identity or roles, and no ticket for the header. | `grep` finds `X-Forwarded-User` only in the PR draft/working notes | Narrow to "multiple trusted devices can share a session"; ticket the header with proxy-trust rules if wanted. |
| "a single flag locks it down" | No lock-down flag. `--serious-mode` only serves the startup asset snapshot and disables the dev fixture; `/reload` and config edits remain available. | `bin/pixip.ts` help, `src/server.ts` `options.dev` | Implement a real lock flag, or drop the claim. |
| "extensive ... config.toml" | Current config is `<data-dir>/pixip.toml` for limited admin program defaults (`host`, `port`, `idle_ms`, `title_model`, `public_url`, optional `[pi]` pin, `[pending_ui]` timeouts), read once at startup with CLI flags winning. `pixip.json` is the separate per-data-dir command policy. Not extensive and not named `config.toml`. | `src/optionsFile.ts`; README Options file; closed `60-options-toml-defaults` | Name `pixip.toml` and its actual limits, or drop "extensive". |
| "streamlined agentic merge workflow" | Qualified: explicit CLI/REST merge exists (closed `12-worktree-merge-command`), but there is no dashboard merge button and both trees must be clean. | README Worktrees; `bin/pixip.ts`; `src/worktree.ts`; `docs/feature-inventory/70-worktrees.md` | Say "safe explicit merge command", not a one-click workflow. |
| "bespoke A2UI implementation" | The renderer is vendored `@a2ui/lit` 0.15.0, fetched on first panel. Styling is still a backlog ticket. A first-party renderer is not ticketed. | `src/client/vendor/a2ui.esm.js`; backlog `02-a2ui-styling` | Say "A2UI support" until the new renderer exists. |
| "built-in questionnaire tool" | `pixip-questionnaire` is a local-checkout, unpublished extension; the README tells you to `pi install` it. It is not a built-in factory. | README inline panels/questionnaire; `extensions/pixip-questionnaire` | Say "optional questionnaire extension". |
| "built-in mailbox to which agents can send" | The hub inbox is built-in. The agent side is an opt-in local-checkout extension, `extensions/pixip-inbox`, whose unified `inbox` tool has send/report/list/read actions. | README Inbox; `extensions/pixip-inbox` | Split the claim: built-in mailbox, optional agent tool. |
| "sanitized, safe HTML reports" | Report hosting is current: a hub-owned directory served at `/reports/<name>/` with HTML validated by an allowlist and a locked-down CSP (`REPORT_CSP`), no scripts/frames/forms/connect. Closed `09-report-sandbox-proof` added HTTP header/traversal tests and a browser regression proving no script execution, form navigation or request to `/api/` or another origin. Creating one needs the opt-in `pixip-inbox` extension (`inbox` tool's `report` action), so it is not built into the base install. | `src/inboxReport.ts`; `src/server.ts` reports route; `test/inboxReport.test.ts`; `tools/browser-check.mjs`; `extensions/pixip-inbox` | Say "sanitized and guarded reports" with the optional report extension. |
| "look great at any resolution ... access functionality ... actual hardware" | Current desktop is still one responsive column; a desktop surface is backlog. The new shell is an in-progress mockup. | backlog `25-desktop-surface`, `20-responsive-layout` | Narrow to "phone-first and responsive" until desktop lands. |
| "PixiP bundles it" (Pi binary) | False. There is no embedded Pi SDK or bundled Pi binary; every child is a user-provided system Pi/Pi-Bolt executable selected by `--pi`, `PIXIP_PI` or `[pi].bin`, and startup fails clearly when none is configured. Optional PixiP agent tools are opt-in local checkouts, not bundled. | README backend section; `bin/pixip.ts`; `src/backend.ts`; `src/optionsFile.ts`; `extensions/*` | Say Pi is required and user-provided; list optional local-checkout extensions separately. |

## In-ticket, but not current

| Claim | Ticket | State |
| --- | --- | --- |
| Mobile notifications | backlog `90-web-push-notifications` | Web push is explicitly later; the PWA shell itself is current without notification permission or handlers. |
| A2UI styling | backlog `02-a2ui-styling` | Panel styling still "looks odd". |
| Desktop surface | backlog `25-desktop-surface` | Undecided shape. |
| Fresh-server install | backlog `40-fresh-server-install-story` | Not designed yet. |
| Bind/auth posture changes | backlog `80-vpn-bind-and-auth-posture` | Current loopback default/CSRF/origin/optional inbox bearer are documented in `docs/API.md`; changing the posture is an owner decision. |

## True but needs qualification

- **"No network security or access models"**: not absolute. State-changing REST calls and the WebSocket upgrade require an `Origin` allowlist plus a per-page CSRF token; `/api/refresh` accepts local peers or a CSRF token; `--inbox-token` enables a Bearer check on the inbox API. They are narrow and not user login, but the sentence is false as written.
- **"No special permissions"**: true; no root. It does `chmod 0700` on its own data directories and runtime-dir fallback (`<data-dir>/run`), and spawns children without writing outside `--data-dir` (no `$HOME` runtime-dir write).
- **"Only accepts inbound connections via the exact parameters"**: true for the bind address and port.
- **"Wrapped in Docker/MicroVM/VPS without loss"**: plausible, not proven. A container needs Node >= 22.19, the repo/workspace layout and `node_modules`, mounts for data dir and worktrees, and a configured Pi/Pi-Bolt executable; it is not a single static binary.
- **"Instant device handoffs"**: multiple clients share the session via broadcast; there is no explicit handoff mechanism.
- **"Server down ... resume where it left off"**: sessions resume from JSONL, but an in-flight turn is lost. Say "resume from the last completed record".
- **"Hot reload ... immediately"**: real (`/reload`, `--watch`), but `/reload` refuses while busy (offering a pause opt-in) and `--watch` is opt-in with a 200 ms debounce and the same gate. Both reread assets/policy and respawn live children; entry flags/options need a restart.
- **PWA**: installable no-cache shell is current (manifest, icons, registration-only service worker; no fetch handler and no offline cache), so it does not conflict with hot reload. Web push/notification handlers are still absent.
- **"Endpoints ... thoroughly documented"**: now true via `docs/API.md` (complete route/frame/auth/limits reference) plus README/ARCHITECTURE; `test/route-docs.test.ts` checks route parity.

## Accurate as written

- User-provided system Pi/Pi-Bolt executable, selected by `--pi`, `PIXIP_PI` or `[pi].bin`, with no embedded Pi SDK; extensions load from your Pi setup and PixiP's agent tools are opt-in local checkouts.
- Worktree creation, join, list, remove, prune and explicit safe merge (`pixip worktree merge`, `POST /api/worktrees/merge`, conflict rollback).
- Built-in inbox hub, dashboard bar and `#inbox` page; optional `pixip-inbox` agent tool.
- Sanitized, guarded HTML reports with header/traversal tests and a browser-level sandbox regression; report creation through the optional `pixip-inbox` tool.
- Hot reload: `/reload` swaps assets, policy and daemon code when idle and respawns children from JSONL; `--watch` watches `src/` and `extensions/` off by default.
- Reconnect with backoff, cursor resume and parked sockets.
- Multi-device broadcast.
- No sandbox, no root, explicit bind parameters; Origin/CSRF guard and optional inbox bearer token but no user authentication.
- A2UI support through the vendored renderer.
- "Developed in PixiP".

## Mechanical fixes

- `It a` → `It is a`; `better then` → `better than`; `used safety` → `used
  safely`; `sand defaults` → `sane defaults`.
- `network security of access models` → `network security or access models`.
- `Pixip` → `PixiP`; `Github` → `GitHub`; `NPM` → `npm`.
- The multi-device paragraph ends mid-sentence at "and".
- "bundles Pi": remove; require a user-provided Pi/Pi-Bolt executable and separate the opt-in local-checkout agent tools.
- "safe HTML reports": name the HTML allowlist + locked-down CSP and note the optional `pixip-inbox` report tool; `09-report-sandbox-proof` is merged and closed.
- "pair-programming": narrow to trusted shared devices; no `X-Forwarded-User` parser or attribution exists today, so add the proxy-trust rule if that claim stays.
- "extensive config.toml": replace with the limited `<data-dir>/pixip.toml` admin defaults (and separate `pixip.json` command policy).
