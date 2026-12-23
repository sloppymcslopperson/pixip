---
project: pixip
---

Define pixip's Pi backend contract as RPC v1 plus optional declared capabilities, so stock Pi, Pi-Bolt, and `pixip-pi-host` are all first-class children instead of a `host | system` binary split. Make `hello` optional, derive baseline capabilities and a Pi version with a cheap probe, gate host extras such as in-place `reload` on capabilities, and report backend/version/capabilities in session diagnostics.

### Why

- The Pi-Bolt report found stock Pi-Bolt 1.6.0 (Pi 1.10.0) already covers RPC framing, the full command surface, extension loading, `--print` titles, v3 sessions, and data-dir isolation, with ~118 ms boot versus ~3.7 s for the current host.
- Today the hub assumes the embedded host is the only smart backend: it relies on `hello` and a `host | system` flag, so it cannot tell Pi-Bolt from another stock Pi or know which extras are available.
- Making features capability-driven is the report's Route A and the smallest change that makes any Pi distribution a supported backend.

### Scope

- Define one capability model and data shape for child backends (RPC baseline, print/title support, `hello`, in-place `reload`, Pi version, and any other current host assumption).
- Keep `hello` optional; for children that do not send one, derive a baseline from spawn mode/environment and a cheap version probe rather than guessing from the binary name.
- Gate `reload` and remaining host-only extras on capabilities instead of the `host | system` flag; keep the existing respawn-from-JSONL reload path for children without `reload`.
- Expose backend identity, Pi version, and capabilities in session diagnostics (session info/status and whatever CLI surface already reports session details).
- Update `ARCHITECTURE.md` (and any relevant docs) with the backend contract and capability table.

### Decisions to grill

- Exact capability names, shape, and where they live in session state and diagnostics.
- How the version probe runs (when, whether cached, timeout/failure behavior) and how it affects cold-start latency.
- Whether the existing host/system selection flags remain as spawn hints or are removed entirely.
- How capability mismatch is surfaced to users without silently dropping behavior.

### Acceptance

- A stock Pi, stock Pi-Bolt, and `pixip-pi-host` child each acquire a correct capability set without requiring `hello`.
- Hub code chooses in-place reload versus respawn reload based on capability data, not backend kind.
- Session diagnostics report backend identity, effective Pi version, and capabilities.
- Tests cover `hello` present/absent, probe success/failure, capability gating, and that event forwarding stays verbatim on the socket path.
- `npm run check` is green.

### Constraints

- Preserve verbatim Pi event forwarding (`frameEvent`); do not parse/re-encode records on the socket path.
- No shim, private extension API, or plugin-side changes; existing extensions keep working untouched.
- Do not change auth/bind posture or add a privileged capability.
- Do not restart the running daemon unless the owner asks in the current turn.

### Sources

- Inbox report `stock-pi-bolt-blockers` (message `3f7b9c7f-593f-477c-812a-efc2e9fdfc11`), sections 1, 3, and 6.
- `ARCHITECTURE.md`, `src/hubLive.ts`, `src/hub.ts`, and `packages/pixip-pi-host` / `src/piHost*` as applicable.
