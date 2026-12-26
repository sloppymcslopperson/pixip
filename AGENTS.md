# pixip rewrite (Go)

This repository is the Go rewrite of pixip, a supervisor/hub and phone-first web
client for `pi --mode rpc` sessions. The original TypeScript/Node prototype is
the sibling directory [`../pixip`](../pixip); it stays runnable as the
behavioural reference. Port observable behaviour, not module boundaries, wire
frame names, storage shapes, or client patterns.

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

## Layout

- `cmd/pixip/` — daemon entry point.
- `internal/server/` — HTTP server and future hub/protocol packages.

## Commands

```bash
go build ./...
go test ./...
go vet ./...
gofmt -l .
go run ./cmd/pixip --data-dir ./tmp/dev   # http://127.0.0.1:8137/
```

`--data-dir` is the test isolation boundary: keep writes, session files, and
tests under a per-test `--data-dir`, and never attach two processes to one live
session file.

## Conventions

- Loopback is the default bind; non-loopback is an explicit opt-in that warns.
- Leave seams for a user's own authentication and for sandboxing instead of
  assuming "no auth" is the end state.
- Read `docs/rewrite-plan.md` before changing the protocol, event path, or
  storage boundaries; record deliberate changes to latency numbers or
  contracts in the same change.
- Commits use the repo-local git identity already configured here (preference).
