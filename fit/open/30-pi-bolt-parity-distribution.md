---
project: pixip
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
