---
project: pixip
---

Record the owner-approved absolute rules for `AGENTS.md` in one place, under a `### Approved AGENTS Rules` section, so every hard rule cites an explicit approval rather than an agent's inference. Nothing else in a ticket qualifies: not `### Decisions`, not `grilled: true`, not Scope/Acceptance/Constraints, not a feature inventory, and not a restated rule.

### Approved AGENTS Rules

- Absolute rules in `AGENTS.md` require a closed ticket containing this section, and an agent must ask the owner directly before adding one. No other ticket content substitutes, because the point is a record that the question was asked. (owner approved 2026-12-04, asked directly)
- `npm run format:check` covers code only. Do not add Markdown back to the gate, and do not hand-fix a red docs file because a check complained. (owner approved 2026-12-04; originally `closed/05-format-docs-out-of-check`)
- A ticket closes on the full `npm run check`, and the last ticket in a queue never ends on `test:fast`. (owner approved 2026-12-04; originally `closed/test-time/20-fast-and-full-test-scripts`)
- The daemon is not reloaded or restarted, and no reload or restart is scheduled in the background, unless the owner asks for it in the current turn. (owner approved 2026-12-04; incident in `closed/00-no-unrequested-reloads`)
- The hub spawns the real `pi` binary: no shim, no private extension API, no plugin-side change, so existing Pi extensions keep working untouched. (owner approved 2026-12-04; constraint in `closed/05-park-live-sockets`)
- Events are forwarded verbatim; do not parse and re-encode a Pi record on the path to the socket. A deliberate protocol redesign is still allowed. (owner approved 2026-12-04; record in `closed/feature-inventory/90-host-protocol`)
- `--data-dir` is the test isolation boundary: never attach two processes to one live session file, and never point tests at the user's real session directory. (owner approved 2026-12-04; `closed/feature-inventory/85-daemon-cli`, `closed/chipwitch/00-ref-grammar`)
- Latency targets are part of the contract: prompt → `agent_start` under 15 ms local, event → frame in the same tick, event → paint within one rAF. A change that costs more says so in the ticket and updates the numbers in `ARCHITECTURE.md`. (owner approved 2026-12-04)
- **pixip's own security model must not interfere with, and must facilitate, a user implementing an authentication model over the top of it.** Likewise it must not interfere with, and must facilitate, sandboxing the daemon, the Pi children or the browser. Concretely: leave the seams for auth (bind, Origin/CSRF checks, tokens, proxy headers) instead of treating "no auth" as the end state, and do not require a privileged bind, a write outside `--data-dir`, or a host capability that a sandbox would remove. (owner requested 2026-12-04, directly)

### Auth posture (owner, 2026-12-04)

- **Loopback by default is approved.** Binding a non-loopback address stays an explicit opt-in that prints a warning. (owner approved 2026-12-04; `closed/hotreload/02-run-daemon-cli`)
- **"No authentication" is explicitly not approved as a permanent rule.** The owner wants the UI built with security in mind and must stay free to add whatever authentication they want, including for other users. Today's no-auth posture may not be cited to justify skipping security work — that is how missing Origin/CSRF checks on the WebSocket upgrade happen.
- Changing the auth posture remains an owner decision; `backlog/80-vpn-bind-and-auth-posture` is where that happens.

### Sandboxing and auth are design constraints, not features

- The daemon must run inside a container, a namespace would-be user, or behind a reverse proxy that terminates TLS and authentication, without code changes. Anything that assumes it is the only security boundary (unauthenticated `0.0.0.0`, implicit trust of a forwarded header, privileged port, writing to `$HOME` outside `--data-dir`) is out of scope for this rule.
- Sandboxing cuts both ways: the hub must not depend on capabilities a sandbox removes, and it must not block a user who wraps the Pi child in their own sandbox. If a capability is genuinely required, that is a decision for the owner, not an assumption baked into startup.

### Not approved

- "No bundler / no build step / no framework": removed from `AGENTS.md` as agent-invented. The build-step-allowed wording replaces it, and the archived tickets that echoed the ban are implementation notes, not approvals.
- Responsive-layout guidance and the reftag-grammar location remain `(preference)`.
- Commit identity remains `(preference)`.

### Verification

- Every absolute rule in `AGENTS.md` cites `closed/00-agents-rule-approvals`, and unapproved guidance carries `(preference)`.
