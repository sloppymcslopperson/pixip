---
project: pixip
---

Settle the Pi version policy for mixed runtimes (host on Pi 1.11 versus Pi-Bolt on Pi 1.10) and add a `models.json` compatibility guard so unsupported model entry types are never silently loaded as ordinary chat models.

### Why

- Pi 1.11 supports `models.json` entries with `type: "classifier" | "image"`, which Pi 1.10 ignores and treats as ordinary chat models.
- Running both versions against one agent config can turn a decision or image model into a broken chat model, and Pi-Bolt intentionally lags upstream releases.

### Decisions to grill

- Short-term policy: keep both backends on the same Pi minor, or allow a mismatched system backend as experimental with an explicit compatibility guard.
- Whether the guard should fail closed (refuse the model entry/child) or warn and continue for unknown future types.
- How version compatibility is declared and surfaced per backend (fixed support range, diagnostics, or a config knob).

### Scope

- Implement the chosen policy in the capability/version layer from `pi-backend-capabilities` rather than as a separate backend-kind check.
- Detect unsupported `models.json` entry types for the child's effective Pi version before the child uses them.
- Report the effective Pi version and whether the config is compatible in session diagnostics.
- Document the policy and the upgrade path for aligning Pi-Bolt with pixip's pinned Pi.

### Acceptance

- A config containing `type: "classifier"` or `type: "image"` is visibly rejected or warned about on a child Pi version that cannot support it, and never silently used as a chat model.
- Compatible configs load unchanged on the supported version.
- Tests cover 1.10/1.11 mismatch behavior, unknown future entry types, and probe/version failure handling.
- `npm run check` is green.

### Constraints

- Do not copy a user's `models.json` around or mutate it silently; guard/read only.
- Keep the policy easy to loosen once Pi-Bolt ships a matching Pi minor.

### Sources

- Inbox report `stock-pi-bolt-blockers`, section 3 (Gap 3) and section 6 (step 4).
