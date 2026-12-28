# pixip successor — working plan

Status: working plan. This is a queue of vertical slices plus a few working
defaults, not a specification. Amend it in the same change that teaches you
something; the only things that should not change casually are owner decisions
about the product and security posture.

This repo is the rewrite of **pixip**, a standalone prototype (supervisor
`bin/pixip.ts` + phone-first web client for `pi --mode rpc`, TypeScript/Node).
The prototype stays runnable and is the behavioural reference throughout —
nothing else. Port **observable functionality** — what a user or agent can do
and what they see — not module boundaries, wire frame names, storage shapes, or
client patterns. Its feature inventory is a menu and evidence, not a scope
checklist; it only becomes a plan edit if it contradicts an owner decision.

## External references

The prototype repo is cited below as `pixip/`. Paths are relative to its root.

- `pixip/ARCHITECTURE.md` — current architecture, invariants, and the latency
  budget this plan's numbers are seeded from.
- `pixip/docs/feature-inventory/` — the menu of ported behaviour, with
  evidence. Not a checklist.
- `pixip/AGENTS.md` — owner-approved rules that carry over verbatim (see
  **Carried owner decisions** below). Approvals are indexed in the prototype
  repo's `fit/closed/00-agents-rule-approvals`.
- `pixip/fit/` — the prototype's ticket board; history is context, not
  provenance. Archived tickets echo agent-written constraints that were never
  approved — cite nothing from there as authoritative.
- The prototype's client (`pixip/src/client/`) and vendored A2UI bundle are
  reference evidence for behaviour, never code to copy.

## Carried owner decisions

These are owner-approved in the prototype repo and bind this rewrite too.
They are restated here so this document stands alone; `pixip/AGENTS.md` and its
approvals index are the record.

- The hub spawns the real `pi` binary. No shims, no private extension API, no
  plugin-side change: existing Pi extensions keep working untouched, and their
  dialogs travel as request/response frames.
- Live session files are single-writer: never attach two processes to one live
  session file. `--data-dir` is the isolation boundary; pointing a test at the
  user's real session directory is the same violation, not a separate one.
- Loopback bind is the default; non-loopback is an explicit opt-in that warns.
- "No auth" is a current state, not an end state. Security seams (bind,
  Origin/CSRF, tokens, proxy headers) exist from the first bind, and the
  security model must facilitate — never interfere with — a user adding their
  own authentication, and with sandboxing the daemon, the harness children, or
  the browser. No privileged bind, no writes outside `--data-dir`, no host
  capability a sandbox would remove.
- Harness dialects are normalized to the pixip event protocol inside the
  harness driver. The hub forwards the driver's normalized event-frame bytes
  verbatim on the hot path: it never parses and re-encodes a frame in flight to
  the socket, and it does not know harness-specific dialects. Changing the
  normalized protocol is allowed, but deliberate and recorded. See
  `docs/architecture/driver-boundary.md`.
- Latency targets (seed): prompt → harness `agent_start` under 15 ms local;
  event → wire frame in the same tick; event → paint within one rAF. Meet them
  or change them consciously and record it.

## How work proceeds

- **Walking skeleton first, then vertical slices.** Every slice goes end to end
  (client or CLI → hub → real harness → transcript/storage → back) and leaves
  the app runnable and demoable. No layer-first tickets.
- **Each slice is a normal FIT ticket.** Grill it (goal, scope, acceptance,
  files, edge cases, tests, constraints), implement it, verify it, close it,
  commit it. The order below is a default, not a contract; pull a slice forward
  when it is fun or when something else needs it. Keep the app working.
- **Decisions at the last responsible moment.** A slice forces the questions it
  needs answered. Record the answer in a short architecture note in this repo;
  write an ADR only when the choice is expensive to reverse. Guidelines are
  living defaults and are amended in the same change that needs a new one.
- **The prototype can keep changing.** A new feature there is menu growth, not
  plan drift. It waits as a candidate slice or a paragraph in the inventory
  until picked up.
- **Cutover is adoption, not a gate.** Keep the prototype running as the
  dogfood tool; switch when you would rather do the next real task here.
- **Definition of done for a slice:** demoable against a real harness; protocol
  contract updated and covered by tests; no regression in earlier slices; if the
  slice touches latency or the client, measured against the latency budget
  recorded in this repo's architecture doc (R0 seeds it from the prototype's
  numbers; changing them is a deliberate, recorded decision, not drift). Do not
  copy prototype code to save time — small, understandable replacements are
  the point.

## Working architecture defaults

These are starting points, deliberately not a concrete schema. Slices refine
them; the shape is what matters.

### Planes

- **Core hub (in-process):** session identity/lifecycle/store, harness driver
  supervision, wire protocol, canonical transcript journal, asset service,
  presentation host, auth/bind/Origin/CSRF seams, `--data-dir` isolation, plugin
  registry and lifecycle.
- **Harness drivers (trusted, may sit on the event path):** own the runtime
  child, its wire dialect, native session files/resume tokens, version and
  capability probing, history paging, pending UI bridging and assets. All
  Pi/Pi-Bolt differences live in one bundled Pi driver — Pi-Bolt is not a second
  driver. Capabilities cover models/thinking, fork/clone/tree, compaction, slash
  commands, and data import/export. A tiny mock driver exists for tests; another
  harness is another driver, not a core branch.
- **Plugins (spokes):** manifest-declared contributions through host APIs.
  Bundled core plugins ship with the app, can declare dependencies, and provide
  defaults (e.g. projects). Optional installed plugins are spokes. Installation
  is the permission decision: no runtime permission tiers; core-enforced
  namespacing and data-dir isolation exist for hygiene, and the core security
  seams cannot be bypassed by accident. Drivers are the only plugins that may
  touch the hot event path.
- **Agent-facing bindings:** thin Pi extension packages, CLI commands, MCP or
  similar that translate an agent's tool call into a hub capability. Pi
  extensions stay ordinary `pi install` packages. Capabilities are defined
  hub-side and can be implemented natively or by wrapping a Pi CLI/extension
  invocation, as long as the result/UI/asset shape matches — the core cannot
  tell the difference.
- **Host services:** asset ingest/serve, persisted presentation entries,
  pending UI requests, session spawn primitives, plugin storage, event
  subscriptions, ref resolution hooks, and a warm utility worker pool.

### Harness ↔ core boundary

- Drivers own the harness dialect on both sides: pixip normalized commands in,
  pixip normalized event frames out. Core, journal, plugins, and clients never
  parse or depend on a harness dialect.
- Core forwards normalized event-frame bytes verbatim to sockets on the socket
  hot path, without parsing or re-encoding them in flight. The canonical store
  holds parsed normalized frames in pixip's own typed SQLite schema (parsed
  storage of pixip's own envelope leaks no harness dialect and keeps harness
  dialects out of core).
- Driver-private session files, resume tokens, and capability details stay
  opaque to core; the normalized protocol preserves unknown event kinds and an
  opaque extension payload for harness-specific features.
- Embedded media is extracted by the driver into the core asset service and
  emitted as asset refs; growing the normalized protocol is a deliberate,
  recorded change. The full contract lives in
  `docs/architecture/driver-boundary.md`.

### Sessions, grouping, and spawning

- The core persists opaque, plugin-namespaced session metadata: container
  memberships, one `primaryGroup`, and relation edges. It never interprets
  container ids; `cwd` remains a core fact for spawn validation and collision
  awareness but is **not** grouping identity.
- A plugin supplies node metadata (`id`, parent within its namespace, label,
  kind/actions) and membership. **Projects** is a bundled core plugin with a
  default resolver, so every session has a primary group without core knowing
  what a project is. **Worktrees** depends on projects and adds nested containers
  plus git actions. **Subagents** inherit the parent's primary group and add a
  relation plus a spawn action.
- Spawn plans let plugins prepare context and return `{cwd, nameHint,
  groups/memberships, primaryGroup, relations}`; core validates and spawns
  through the one real path. Precedence: explicit plan → inherited from parent
  session → default resolvers. Plugin absence degrades to a flat list and raw
  ids; it never blocks sessions.
- Plugin dependencies are declared; cycles and missing deps are refused, and a
  failed dependency marks dependents unavailable instead of breaking core.
  Ordinary spokes are sidecar processes over a small versioned protocol;
  bundled/core plugins may run in-process behind the same contribution contract.

### Presentation, UI, and events

- Assistant prose is normal markdown in the transcript; there is no separate
  "agent sends markdown" capability. When an agent calls a plugin tool, the
  plugin may append a **persisted presentation entry** to the canonical
  transcript: templated markdown and/or a plugin-provided widget, with asset
  refs and attribution. Store the rendered content snapshot so it survives
  plugin removal/upgrade and works with fallbacks; snapshots live in the
  journal, so the journal owns a pruning/size policy for them from the slice
  that introduces them.
- Pending blocking UI requests (questions, dialogs, panels) stay transient
  request state; their answers persist as the tool result. Everything an agent
  sends to the user persists; no hot-path plugin is required to display it.
- Plugin UI contributions are declared through the hub protocol: screens/nav
  entries, widgets, actions, asset refs, presentation entries. Declarative
  payloads (A2UI or equivalent) are the default for simple screens and panels;
  trusted plugin widgets/JS are allowed because installation is trust; a
  sandboxed document view is available for rich/sandboxed UI. The hub transports
  contributions and never renders them itself.

### The UI is replaceable

- The backend must not depend on a particular shell. It exposes the documented
  wire/host protocol and serves the client as one static asset set that any
  shell can replace. It never reads client state, never assumes a DOM shape,
  and never hardcodes current module boundaries.
- While the new shell is being designed, backend slices proceed against the
  protocol contract and a minimal reference client/CLI test harness; a slice is
  not blocked, and no slices are about reproducing the prototype's client code
  patterns, CSS or vendored renderer. UI-facing contributions (frames, screens,
  widgets, presentation entries, asset URLs, navigation intents) are documented
  as part of each slice's contract so the new shell can implement them.
- Renderer choice belongs to the UI layer as long as the host API contract is
  honoured. The prototype's client modules and A2UI bundle are reference
  evidence. The product stays phone-first and responsive: one asset set with
  CSS media/container queries, no per-breakpoint markup duplication, and
  widening that adds information rather than stretching one column.
- **Renderer decision (owner, binding):** the shell is written with vendored
  **lit-html** — no bundler, no node_modules, no external CDN; served as static
  ES modules alongside the app. Owner rationale: "If you're writing for the
  browser and don't use a framework, you'll end up just making a crappier
  framework." The client remains one replaceable static asset set; only the
  renderer library is pinned by this decision.
- **UI pace (owner, binding):** the UI is engineered in step with backend
  progress. Each backend slice that adds client-visible behaviour also lands
  the minimal client surface for it — kept simple, human-readable, and
  organized so the owner can design over it later. No premature styling
  polish.

### Plugin contract essentials

- Manifest: name, version, dependencies, executable/lifecycle, protocol
  version, and declared contributions/capabilities.
- Host APIs: storage under `<data-dir>/plugins/<name>/`, namespaced HTTP routes,
  assets, event subscriptions, screens/widgets, spawn actions, naming hooks, ref
  resolvers, presentation entries.
- Lifecycle: explicit install, no auto-load from the current repository or
  cwd; health/diagnostics; restart with backoff; uninstall/disable removes
  contributions cleanly; optional hash/version pins for integrity; a profile
  that sanitises env and avoids inheriting the daemon's secrets/session vars.
  Bundled (in-process) and installed (sidecar) plugins sit behind the **same
  versioned contribution contract** from the first slice that either exists —
  the sidecar transport is a later slice, the contract is not.
- Utility work: a warm utility-worker service (long-running Pi processes with
  isolated profiles and reset-between-jobs isolation, or a pre-warmed pool) can
  back model naming, classifiers/image models, summaries and shortcut
  capabilities. Deterministic local processors are valid plugins too; naming
  defaults to a deterministic hook with an optional model-backed provider and
  always has a core fallback.

## Default slice order

Names are themes, not fixed scope. Each slice is one or a few tickets.

- **R0 — Walking skeleton.** Fresh repo and a **recorded language decision**:
  Go or Rust, chosen in an ADR with stated criteria (event-path cost, plugin
  sidecar story, single-binary distribution, the owner's Rust-port intent),
  because it is the plan's most expensive-to-reverse choice; Python remains
  fine for spokes/bindings either way. One bundled Pi driver spawns a real Pi
  child; minimal hub with the security posture intact from the first bind —
  loopback default with an explicit non-loopback opt-in, Origin/CSRF check on
  upgrade, auth seams left open (per the carried decisions, "no auth" is a
  state, never a reason to skip the seams). Send one prompt and receive the
  reply in a minimal throwaway browser page served by the hub (the seed of
  the basic shell, not a product surface). Protocol contract,
  latency budget (seeded from the prototype's ARCHITECTURE.md numbers) and
  latency check exist.
- **R1 — Read sessions.** Canonical transcript journal, driver history paging,
  read an existing session read-only (JSONL on Pi), list the newest/relevant
  entries. Proves history without writing or porting the client.
- **R2 — Plugin seam + defaults.** Minimal manifest/contribution host for
  bundled plugins, projects core plugin with default primary group, deterministic
  naming hook, session metadata store. First evidence the seam is usable.
- **R3 — Session lifecycle.** List/create/stop/resume/idle-detach/archive/trash,
  crash recovery, directory validation, project grouping, basic status frames.
  Owns the **live-session exclusion mechanism** (lock/lease under
  `--data-dir`) so "never attach two processes to one live session file" is
  enforced, not remembered.
- **R4 — Interactive session.** Prompt/steer/queue/abort, attachments, model/
  thinking and other driver capabilities, capability-gated affordances,
  compaction, slash commands.
- **R5 — Requests and presentation.** Pending UI request/response with
  timeouts/re-ask, canonical presentation entries (markdown + plugin widget),
  core asset service, media plugin, questionnaire capability.
- **R6 — Agent capabilities and bindings.** Capability registry, thin Pi/CLI
  bindings, agent discovery/comms, inbox + reports, session refs resolution
  (the prototype's ref grammar lives in `pixip/src/client/reftags.js`; the
  grammar is defined once here, not inherited).
- **R7 — Optional spokes and external runtime.** Worktrees, subagents, search,
  notifications, first sidecar plugin path and warm utility worker pool.
- **R8 — Ops and cutover.** CLI/daemon lifecycle, install/update/reload seams,
  supervised restart without session loss, diagnostics. Cut over when this app
  is the preferred daily driver; archive the prototype repo and its board;
  remaining inventory items become normal tickets here.

## Cutover mechanics

- The prototype stays runnable throughout. This app may read old Pi session
  files read-only, but live sessions run under its own data-dir/port; never
  attach two processes to one live session file.
- After cutover, the feature inventory moves here as a menu in this repo's own
  docs; the prototype is frozen and referenced only for behaviour questions.
