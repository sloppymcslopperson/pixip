<!-- fit:begin -->

## FIT tickets

This repository uses FIT: tickets are Markdown files under `fit/open/`,
`fit/in_progress/`, `fit/backlog/`, and `fit/closed/`. The directory is the
ticket status. Filenames are `NN-short-name.md`: a two-digit priority from
`00` to `99` (`00` first) and a short-name identity that must be unique across
the board.

Mode: no `fit/STRICT` marker means Basic (permissive). A `STRICT` file with the
quoted spec version means Strict, which adds naming, priority, uniqueness,
body, archive, and lifecycle rules. Read [AGENT_SPEC.md](AGENT_SPEC.md) before
working a Strict board.

Workflow: use `fit_list` to find an exact ticket id, read only the ticket you
are assigned, move it to `in_progress` while working, and move it to `closed`
when finished. At most one ticket may be in `in_progress` per checkout. Keep a
1-3 sentence summary, then put everything else under level-3 (`###`) headers.
Pass the `expectedRevision` from `fit_show` to mutations. Use `fit_archive`
for closed tickets that should leave the active board; `fit_restore` brings an
archived ticket back.

Tools: `fit_init`, `fit_list`, `fit_show`, `fit_new`, `fit_new_batch`,
`fit_update`, `fit_move`, `fit_cleanup`, `fit_archive`, `fit_restore`, and
`fit_check`.

Guardrails:

- Prefer dedicated tools over direct manipulation when one exists. For FIT
  operations, use the FIT tools rather than ad-hoc shell or editor changes.
- Do not read ticket files or scan ticket bodies unless the task requires it.
- Do not use `write`, `edit`, or shell commands to create, modify, move, or
  delete files under `fit/`; use the FIT tools.
- Do not guess ticket ids or fuzzy-match them in tool calls. Use exact ids
  from `fit_list` or `fit_show`.
- If a ticket changed since you read it, re-read it instead of forcing a
  write.

<!-- fit:end -->

## Precedence

The owner's request in the current turn outranks this file. So does any decision
the owner recorded in a ticket. Rules below are conventions and technical
constraints, not laws handed down by a previous agent.

Absolute rules carry provenance. An absolute rule ("never", "must", "do not",
"contract") is only valid if the closed ticket it cites contains a
`### Approved AGENTS Rules` section. Nothing else counts.

That section is owner-approved, never agent-authored. Write it only after asking
the owner directly about that specific rule in the current conversation, and
record their approval. Do not add the section on your own initiative, and do not
treat any of these as a substitute: a `### Decisions` section, `grilled: true`, a
Scope or Acceptance line, a Constraints note, a feature inventory, a restated
rule, or a citation that merely proves some ticket once said the same thing.
The section is a record that the question was actually asked — it is a marker,
not an enforcement mechanism, and that is enough to remove the ambiguity.

Format, in the closed ticket:

```markdown
### Approved AGENTS Rules

- <the rule, stated as it should be read> — owner approved <date>, asked directly.
```

Cite it from this file as `(approved by closed/00-agents-rule-approvals)`; that
ticket is the approvals index, so it is the one place to check what the owner
actually approved.

When you add an absolute rule, cite the approving ticket in the same line. When
an existing absolute rule cites nothing, or cites a ticket without the section,
demote it to a preference — do not leave it looking authoritative.

Archive records qualify the same way: cite the record name in
`closed/archive.txt`. Archived tickets are invisible to `fit_list`, so an empty
`fit_list` is not evidence that a rule is unbacked. Beware the reverse trap too:
archived tickets repeat agent-written implementation constraints ("no
framework", "no bundler") that were never approved. A citation proves a ticket
said it, not that the owner wanted it.

Rules in this file carry a provenance marker: `(approved by <ticket>)` or
`(preference)`. A rule with no marker is a preference.

To promote a preference: ask the owner, then record their answer under
`### Approved AGENTS Rules` in a ticket. Do not promote a convention into a
contract by editing a ticket's Scope, by writing the section without asking, or
by editing ARCHITECTURE.md.

## pixip

Standalone prototype: a supervisor (`bin/pixip.ts`) plus a static phone-first web
client for `pi --mode rpc` sessions. It is intended to replace AoE for Pi
sessions eventually, and is written so the hub can be ported to Rust without
redesign — read `ARCHITECTURE.md` before changing the protocol, the event path,
or `src/hub.ts` state handling.

```bash
npm install
npm run check                                   # tsc --noEmit + node --test
node bin/pixip.ts --data-dir ./tmp/dev          # http://127.0.0.1:8137/
```

Rules:

- The daemon is not reloaded or restarted unless the owner asks for it in the
  current turn. From inside a pixip session use the browser's `/pixup-restart`
  card; the CLI refuses agent-initiated restarts and `SIGHUP` is ignored.
  (approved by `closed/00-agents-rule-approvals`)
- The hub spawns the real `pi` binary. No shim, no private extension API and no
  plugin-side change: existing Pi extensions keep working untouched. Extension
  dialogs travel as `extension_ui_request` / `extension_ui_response`.
  (approved by `closed/00-agents-rule-approvals`)
- Events are forwarded verbatim (`wire.ts` `frameEvent`); do not parse and
  re-encode a Pi record on the path to the socket. That is both the latency
  budget and the Rust-port boundary. The backing ticket allows the protocol to
  be consciously redesigned, so change it deliberately, not by accident.
  (approved by `closed/00-agents-rule-approvals`)
- `--data-dir` is the test isolation boundary (Pi gets `--session-dir
  <data-dir>/sessions`); never attach two processes to one live session file.
  Pointing a test at `~/.pi/agent/sessions` is just another escape from
  `--data-dir`, so it is covered by the same rule, not a separate one.
  (approved by `closed/00-agents-rule-approvals`)
- Loopback by default is a rule: a non-loopback bind is an explicit opt-in that
  prints a warning. (approved by `closed/00-agents-rule-approvals`)
- There is no authentication today, and that is a current state, not a rule. The
  owner wants security built in and must stay free to add whatever
  authentication they want, so never cite "no auth" to skip security work —
  that is how the missing Origin/CSRF check on the WebSocket upgrade happened.
  Changing the posture is an owner decision in
  `backlog/80-vpn-bind-and-auth-posture`.
- pixip's own security model must not interfere with, and must facilitate, a user
  implementing their own authentication on top of it; likewise it must not
  interfere with, and must facilitate, sandboxing the daemon, the Pi children or
  the browser. Leave the seams for auth (bind, Origin/CSRF checks, tokens, proxy
  headers) instead of treating "no auth" as the end state, and do not require a
  privileged bind, a write outside `--data-dir`, or a host capability that a
  sandbox would remove. (approved by `closed/00-agents-rule-approvals`)
- Latency targets, to meet or consciously change: prompt → `agent_start` under
  15 ms local, event → frame in the same tick, event → paint within one rAF. If a
  change costs more, say so in the ticket and update the numbers in
  `ARCHITECTURE.md`. (approved by `closed/00-agents-rule-approvals`)
- Client assets are served as static files, but a build step is allowed when it
  emits them. Use a bundler or a framework when it makes the front end saner, and
  record the dependency, its version and the payload cost in the ticket. Keep
  `src/client/render.js` pure so `test/` can cover it. The old "no bundler / no
  build step" rule was agent-invented with no owner decision; the archived
  tickets that echoed it are implementation notes, not provenance. (preference)
- Prose is not format-gated: `npm run format:check` covers code only, and
  `npm run format:docs` checks Markdown on demand. Do not add Markdown back to
  the gate and do not hand-fix a red docs file because a check complained.
  (approved by `closed/00-agents-rule-approvals`)
- The client is phone-first and responsive: one asset set with CSS
  media/container queries, no per-breakpoint markup duplication, and widening
  that adds information rather than stretching one column. Prefer frames the hub
  already streams when a desktop view needs data. Verify layout with the
  `browser` tool at roughly 360, 390, 768, 1280 and 1600 px and keep
  `document.documentElement.scrollWidth <= innerWidth`; `tools/shot.mjs` is an
  optional extra when `PIXIP_CHROME` is set. This is guidance, not a contract —
  if a design needs a per-breakpoint variant or a new desktop element, do it and
  say so in the ticket. (preference)
- Refs look like `[pixip-ref=…]`; resolve with `pixip ref`, or the sessions index
  plus the JSONL. The grammar lives in `src/client/reftags.js` and nowhere else.
  (preference — the grammar is defined in `closed/chipwitch/00-ref-grammar`,
  which records no owner decision)
- Commits use the repo-local identity already configured here
  (`Sloppy McSlopperson <thesloppyslopperson@gmail.com>`). (preference)

## Working the board

`open/` is the work queue, in filename order. Tickets are **not** pre-grilled: the
owner wants the clarifying-question round, so `/fit work` should grill before
implementing (goal, scope, acceptance, files, edge cases, tests, constraints) and
then set `grilled: true` with the answers.

```bash
# in this directory
/fit work 5 autocommit   # the queue: grill each ticket, close it, commit it
/fit work                # one ticket at a time
```

`/fit work` takes in_progress first, then `open/` in priority order. The owner's
standing answer (2026-11-21): close verified tickets and commit one commit per
ticket, so `autocommit` without `review` is the expected mode. Do not pass
`nogrill` — grilling is wanted. Tickets whose decisions are already recorded under
`### Decisions` only need the remaining gaps grilled, not everything again.

Definition of done for every ticket: `npm run check` green, plus a browser check
at 390 and 1280 for anything that touches the client. Use the available `browser`
tool (agent-browser): `set viewport 390 844`, open/screenshot, check for
horizontal overflow, then repeat at `1280 900`. `npm run check` skips
`check:browser` when `PIXIP_CHROME` is unset, so a green `check` is not browser
evidence on its own; `tools/shot.mjs` is an optional extra. (preference)

Dev mode (the default) only reloads client assets; hub or server changes need the
daemon restarted (kill the pid on 8137 and relaunch, or start a second instance
on another `--port`/`--data-dir`). Use `--serious-mode` to serve the startup
asset snapshot instead. If a change moves the latency numbers, update them in
`ARCHITECTURE.md`; that file records the current budget, it does not outrank
this one.

`npm run check:fast` is the inner-loop command: the four static gates in
parallel plus `test:fast`, which excludes the four process-heavy suites
(`daemon`, `backend`, `reload`, `worktree-cli`). Use it while working a ticket,
but a ticket closes on the full `npm run check` — and the last ticket in a
queue runs the full suite, not `test:fast`. (approved by
`closed/00-agents-rule-approvals`)

Client tickets need a real browser pass, not just screenshots: drive the flow with
the `browser` tool (agent-browser) against a running daemon, and say which
commands you ran and what you saw. `tools/shot.mjs` is a layout probe;
`npm run check` silently skips `check:browser` unless `PIXIP_CHROME` is set, so a
green `check` is not browser evidence. Scripted regressions go in
`tools/browser-check.mjs`. (preference)

```bash
PIXIP_CHROME=$(ls -d ~/.agent-browser/browsers/chrome-*/chrome | tail -1) npm run check:browser
```

`backlog/` is not a queue: those tickets are either blocked on a human decision
(desktop surface, phone-only ergonomics, auth posture) or deliberately later
(worktrees, fork/clone, theme tokens).
