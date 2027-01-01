# pixip rewrite (Go)

This branch of the pixip repository is the Go rewrite of pixip, a supervisor/hub and phone-first web
client for `pi --mode rpc` sessions. The original TypeScript/Node prototype is
the sibling directory [`../pixip`](../pixip); it stays runnable as the
behavioural reference. Port observable behaviour, not module boundaries, wire
frame names, storage shapes, or client patterns. Note that the original project
has numerous bugs and glitches, thus the intent of a feature should be
considered canonical rather then the exact behavior of the prototype. 

Read [`docs/rewrite-plan.md`](docs/rewrite-plan.md) before choosing a slice or
making an architecture decision. It carries the owner decisions that bind this
rewrite (harness spawning, `--data-dir` isolation, loopback default, security
seams, verbatim hot-path forwarding, latency targets) and the default slice
order. It is the plan and remains amendable; owner decisions in it are not
casual edits.

Reference material for behaviour lives in the sibling prototype:

- `../pixip/ARCHITECTURE.md` — prototype architecture, invariants, current
  latency budget.
- `../pixip/docs/feature-inventory/` — menu of ported behaviour with evidence.
- `../pixip/src/client/reftags.js` — the prototype ref grammar (define it here
  as this rewrite's own contract).

Do not treat the prototype's tickets or archived notes as authority; history is
context, not provenance.

## Human supremacy

What the human says goes. The agents' job is to advise, plan, and implement, never
to argue. The exception is if the human asks for something truly stupid, in which
case warnings are appropriate. 

In the case of ambiguity, ask the human unless they've said that you should work
autonomously. 

**No work without explicit approval.** Do not start implementing, dispatching
other sessions, or otherwise acting on a task until the human has explicitly
approved that work. Stating a plan or intent (yours or the human's) is not
approval to act. When in doubt, ask and wait.

## Layout

- `cmd/pixip/` — daemon entry point.
- `internal/server/` — HTTP server and future hub/protocol packages.

## Commands

```bash
./scripts/install-tools.sh                       # pin/install linters once
./scripts/check.sh                               # full must-pass gate

go build ./...
go run ./cmd/pixip --data-dir ./tmp/dev          # http://127.0.0.1:8137/
```

`--data-dir` is the test isolation boundary: keep writes, session files, and
tests under a per-test `--data-dir`, and never attach two processes to one live
session file.

## Verification gate (must pass)

A task is not finished until `./scripts/check.sh` passes. The script runs:

- `gofmt -l .` (must be empty) and `go mod tidy -diff`
- `go vet ./...`
- `golangci-lint run` with `.golangci.yml` (errcheck, staticcheck, gocritic,
  wrapcheck, gosec, errorlint, nilerr, noctx, bodyclose)
- `gosec -quiet ./...`
- `govulncheck ./...`
- `gitleaks dir` over the working tree
- `go test -race ./...`

The repo pre-commit hook (`.githooks/pre-commit`, enabled with
`git config core.hooksPath .githooks`) runs staged-secret scanning and the full
check. Do not bypass it (`--no-verify`) unless the human explicitly asks. If a
required tool is missing, run `./scripts/install-tools.sh` rather than skipping a
gate.

### Human demo gate

`check.sh` is necessary but not sufficient. **Every ticket**, before it is done,
gets shown to the human: the agent builds the current tree, runs (or reuses) a
daemon with `--dev-tests`, and hands the human both URLs — the shell and the
braindead test harness at `/tests/`. The ticket is not finished until the human
has opened them and confirmed. Concretely:

- Do this as the last step after `check.sh` passes, with the ticket's changes
  in the build; a ticket that has not passed this gate stays out of `closed/`,
  even if review and the automated gate are green.
- Starting or restarting the demo daemon for this purpose is expected, not
  something to ask permission for; the human's look is the required part.
  Reuse a running demo daemon when its build already contains the changes.
- The agent hands over URLs and stays out of the way; the gate is the human's
  look, not the agent's curl. Findings from the human's look re-open the
ticket.

## Go rules

- **No `any`/`interface{}` abuse.** Use concrete structs or generics instead of
  `map[string]any` or `any` to dodge compiler errors. JSON payloads get typed
  structs.
- **Propagate `context.Context`.** All I/O, database, external HTTP, and request
  work takes `ctx context.Context` as its first parameter. Never use
  `context.Background()` inside request handlers or spawned work; derive from the
  incoming context. `context.Background()` is fine only at process/test entry
  points.
- **No silent error drops.** Never discard an error with `_ =` or ignore a
  returned error. Handle it or wrap it with `fmt.Errorf("...: %w", err)` for
  traceability; `errors.Is`/`errors.As` for inspection. If a failure after a
  response is written cannot be returned, log it explicitly.
- **Standard library first.** Prefer `net/http`, `encoding/json`, `database/sql`,
  `log/slog`, etc. Add a third-party dependency only with explicit human
  approval. Never invent an import path; verify new modules exist and are
  maintained before running `go mod tidy`/`go get`, and review the `go.mod` diff.
  When dependencies are added, consider `go mod vendor` and `-mod=vendor` for
  reproducible/offline builds.
- **Server timeouts are mandatory.** Any `http.Server` sets explicit
  `ReadHeaderTimeout`, `ReadTimeout`, `WriteTimeout`, and `IdleTimeout`.
- **SQL and ownership.** Parameterize every query (`?`/`$1`), never build SQL
  with `fmt.Sprintf`. Handlers validate input and enforce resource ownership /
  authorization through the existing security seam before mutating or returning
  data. The current open/no-auth state is not permission to remove or bypass the
  seam; it must stay easy for a user to put their own auth in front.

## Security and secrets discipline

- Never read `.env`, credential files, `~/.ssh`, cloud credential directories,
  or production connection strings from an agent session. Use ephemeral local
  data (`--data-dir`, local SQLite, throwaway/test containers), never production
  endpoints.
- Never hardcode API keys, tokens, or secrets. `gitleaks` runs in the pre-commit
  hook and in `./scripts/check.sh`; keep `.gitleaks.toml` defaults unless the
  human approves a specific allow.
- Keep the existing security posture from `docs/rewrite-plan.md`: loopback
  default, explicit warning on non-loopback bind, auth/CSRF/Origin seams intact.

## Adversarial review pass

Before closing a security-relevant change, do a fresh-eyes review of
`git diff` acting as an adversarial auditor. At minimum check:

- SQL is fully parameterized; no string-built queries.
- Every mutating or data-returning handler checks auth/authorization and resource
  ownership through the security seams (or documents why the endpoint is
  explicitly public), not just the happy path.
- `http.Server` values have explicit read/write/idle timeouts and request bodies
  are bounded where relevant.
- No ignored errors, context misuse, new unreviewed dependencies, or secrets in
  the diff; new file/network writes stay under `--data-dir`.
- User-controlled data is escaped/sandboxed before reaching the client.

## Conventions

- Loopback is the default bind; non-loopback is an explicit opt-in that warns.
- Leave seams for a user's own authentication and for sandboxing instead of
  assuming "no auth" is the end state.
- Read `docs/rewrite-plan.md` before changing the protocol, event path, or
  storage boundaries; record deliberate changes to latency numbers or
  contracts in the same change.
- Commits use the repo-local git identity already configured here (preference).

<!-- fit:begin -->
## FIT tickets

Tickets are Markdown files under `fit/open/`, `fit/in_progress/`, `fit/backlog/`,
and `fit/closed/`. Directory = status; filename = `NN-short-name.md` (priority
`00` to `99`; unique short-name identity across the board).

Mode: absent `fit/STRICT` = Basic; quoted spec version = Strict. Read
[AGENT_SPEC.md](AGENT_SPEC.md) before working a Strict board.

Tools: `fit_board` (`init`, `list`, `check`, `cleanup`) and `fit_ticket` (`show`,
`new`, `new_batch`, `update`, `move`, `archive`, `restore`).

Workflow: use `fit_board list` for exact ids, `fit_ticket show` before mutations,
and pass `expectedRevision` to update/move/archive. At most one ticket may be in
`in_progress` per checkout. Body: 1-3 sentence summary, then `###` sections.
Close with `fit_ticket move`; use `fit_ticket archive`/`restore` for archived records.

Guardrails: prefer these tools over direct manipulation; do not read ticket files
unless needed; never guess or fuzzy-match ids; re-read if a ticket changed.
<!-- fit:end -->
