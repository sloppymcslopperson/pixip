Support deliberate real-model stress runs of the Pi driver, driven by the human through the basic shell, via an explicit model/provider passthrough.

### Motivation
Real-model runs cover what scripted fixtures cannot: real chunk cadence, real message/tool-call sizes and shapes, sustained streaming load for the latency budget, and human-judged feel for slices like steer/abort (R4). Since the daemon spawns plain `pi --mode rpc`, a real model is already usable implicitly; this makes pinning a known model explicit instead of silently following the user's default pi config.

### Scope
- Daemon-level model/provider passthrough into the Pi driver's existing `Config.Args` (e.g. repeatable `--pi-arg`, or dedicated `--pi-provider`/`--pi-model` flags).
- An opt-in test behind an env var (pattern: `real_pi_test.go`), never in `check.sh` (nondeterministic, needs credentials/network, costs money).
- A short manual smoke checklist in the docs: drive the shell against a real model for ~5 minutes after touching driver normalization, latency-relevant slices, or new event kinds.

### Non-goals
- No protocol or driver-boundary changes.
- No automated real-model gate in `./scripts/check.sh`.
- Not part of R1; R1 stays pure (scripted fixtures only).
