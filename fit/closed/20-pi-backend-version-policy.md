---
project: pixip
grilled: true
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

### Decisions (grilled 2026-12-23)

- **Policy:** Keep the mixed runtime as experimental: both Pi 1.10 (Pi-Bolt 1.6.0) and Pi 1.11 (host/system Pi) are allowed, always guarded by the child's effective Pi version. Do not pin both to one minor.
- **Guard layer:** Implement version/feature rules in the capability/version layer (`src/backend.ts`) keyed by effective Pi version, not by backend kind. `models.json` reading/analysis is read-only and never copies or mutates user config.
- **Known typed entries:** `type: "classifier"` and `type: "image"` require Pi >= 1.11.0. When the child's effective version is older, refuse the child spawn/attach with a clear error naming the config path and offending entries; never let Pi 1.10 silently load them as chat models.
- **Unknown future types:** Warn clearly and continue (model entry type outside chat/classifier/image, or an unknown newer type). Record the warning in diagnostics.
- **Unknown version:** If no effective version can be determined (probe fails/returns nothing) and classifier/image entries exist, fail closed and refuse the child. If a version string is present but uncomparable (e.g. `fake-host`), log a warning and continue, recording the warning in diagnostics.
- **Host version source:** Add a cheap `pixip-pi-host --version` CLI path printing the embedded Pi `VERSION`, so both backends can be probed/cached in the same version layer before spawn. A later `hello` remains authoritative for diagnostics and can re-evaluate compatibility.
- **Guard scope/source:** Inspect the child's effective agent-dir `models.json` (`PI_CODING_AGENT_DIR` from the child environment, otherwise `~/.pi/agent/models.json`), read-only. Missing file is compatible; unreadable/malformed JSON logs a warning and continues.
- **Declaration/surfacing:** Add structured backend compatibility diagnostics (status + issues, including effective version already present) on `SessionInfo.backend`; no new config knob. Keep `WIRE_VERSION` 1 (additive field). Diagnostics ride status/snapshot/opened/session-list frames like other backend fields.
- **Docs/upgrade path:** Document the experimental mixed-version policy, the guard rules, and the upgrade path: once Pi-Bolt ships a matching Pi 1.11+ runtime, raise the pinned Pi minimum / typed-model support threshold while keeping the guard as a general version-aware compatibility check.
