---
project: pixip
grilled: true
---

Spike whether to build a small Pi distribution from Pi-Bolt's toolchain with a tiny upstreamable patch adding optional `hello` and in-place `reload`, and recommend whether that is worth owning over stock Pi-Bolt plus respawn reload. This is conditional on the capability contract and stock Pi-Bolt acceptance work; no production build pipeline until the spike recommends it.

### Questions

- How small and reviewable can a patch adding the optional `hello` and `reload` RPC methods be, and can it be offered upstream to Pi and Pi-Bolt?
- Can `scripts/build-pi.sh` build the distribution against the Pi tree pixip pins in roughly a minute without building the 32 GB JS engine, and at the same Pi version Pixip supports?
- What artifacts, CI, signing/checksums, rollback, and update procedure would pixip need to own per release?
- What are the license/relinking obligations if the distribution is shipped rather than using a user-installed binary?
- How does this compare with staying on stock Pi-Bolt and accepting respawn-based reload, including extension memory loss and process churn?

### Done when

A written design compares the build-a-distribution path with stock Pi-Bolt, records the patch/build/artifact costs and risks, and either recommends a concrete patch series and release procedure or rejects ownership in favor of stock Pi-Bolt + respawn semantics.

### Constraints

- Do not fork the JS engine or maintain a large private patch set.
- Keep any protocol addition optional and upstreamable; stock Pi and Pi-Bolt must remain supported without it.

### Sources

- Inbox report `stock-pi-bolt-blockers`, sections 3 (Gap 2), 5 (Route B), and 6 (step 5).

### Grilled decisions

- Baseline/owner direction: pixip should move to user-provided system Pi binaries, including arbitrary Pi distributions, and retire the vendored/embedded `pi-host` (the point of this work). Do not ship or own a Pi distribution.
- Stock Pi 1.11.0 and Pi-Bolt 1.6.0 have no startup `hello` record and no `{"type":"reload"}` RPC command; pixip's capability contract already handles both absences with baseline RPC + cached version probe and respawn-from-JSONL reload.
- Upstreaming `hello`/`reload` to Pi/Pi-Bolt is out of scope; pixip will consume them if a distribution declares them later.
- Deliverable: new design doc plus ticket summary, with a migration outline for retiring `pi-host`; create a follow-up FIT ticket for the migration. Simplest/straightforward path: documentation-only spike, no scratch build or production pipeline.

### Result

- Added `docs/pi-bolt-distribution.md`: records the stock Pi-Bolt/system-Pi baseline, patch/build/artifact/license costs and risks for the rejected Route B custom distribution, operational comparison against respawn reload, and the migration outline for retiring `pi-host`.
- Recommendation: reject owning a custom Pi distribution; keep user-provided stock Pi/Pi-Bolt/arbitrary RPC v1 distributions and respawn reload, with optional `hello`/declared `reload` already supported if a distribution provides them.
- Updated `docs/pi-bolt.md` to cross-link the decision and remove the stale `fit/open/30` pointer; created follow-up `open/40-retire-pi-host.md` for the migration.
- Documentation-only change; no runtime code or protocol behavior changed.
