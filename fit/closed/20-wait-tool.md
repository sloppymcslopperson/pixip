---
grilled: true
---

Wait tool. Make a wait tool that allows a pixip agent to wait for n seconds, but that is interruptible by steering or other agent messages.

### Scope

Implemented as a new opt-in Pi extension package `extensions/pixip-wait`, following the existing `extensions/pixip-*` workspace pattern. It registers one public tool `wait` and adds no hub, wire, client, or private-extension API changes; integration is through Pi's normal `input` event and tool abort signal.

### Decisions

- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): put the tool in a new opt-in `extensions/pixip-wait` workspace package with tool name `wait`, matching the bundled extension convention and requiring no daemon/protocol change. Rationale: the hub spawns real Pi and must stay plugin-transparent; the tool only needs Pi's public extension API (`registerTool`, `on("input")`, and the tool `signal`).
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): `seconds` is required and accepts any finite number from `0` to `3600` inclusive, including fractions; `0` resolves immediately and values outside the range get an actionable tool error instead of being clamped. Rationale: hours-long sleeps belong in repeated waits, and a bound avoids accidental runaway turns and Node timer edge cases while still allowing common fractional waits.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): interrupt on Pi `input` events where `streamingBehavior === "steer"`, and on any input whose first line matches the client's `[pixip-agent=<id>]` marker grammar; the marker reports `"agent-message"` even when it arrived as a steer, and ordinary `followUp` or unqueued plain prose does not interrupt. Rationale: steering is the ticket's primary interrupt, busy hub agent sends arrive as steer with the marker (so both paths overlap), and marking the marker separately gives the agent the right reason; non-steering follow-ups should not silently shorten an intentional wait.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): results are `Waited N seconds.` on timeout, `Wait interrupted after <elapsed> by steering.` or `... by an incoming agent message.` on interrupt, and `isError: true` with `Wait aborted after <elapsed>.` when the tool signal aborts; `details` is `{seconds, elapsedMs, interrupted, error?}`. Rationale: the next turn needs an unambiguous textual outcome and structured details without treating a normal timeout as an error.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): validate manually inside `execute` as well as in the TypeBox schema, and expose validation/error results instead of throwing. Rationale: direct tool invocation and Pi's schema layer should agree, and actionable errors match the other bundled extensions.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): one `WaitCoordinator` per extension instance tracks active waits, each with exactly one `setTimeout` and one abort listener removed through a single settle path; concurrent waits are all woken on interrupt. Rationale: guarantees no polling/busy-spin and no leaked timers or listeners across timeout, interrupt, abort, zero-duration and already-aborted cases.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): update `README.md`, `docs/feature-inventory/50-bundled-extensions.md`, `docs/feature-inventory/97-agent-comms.md` and the new package README, and add the workspace entry to `package-lock.json`. Rationale: the docs list bundled tools and agent-message behavior where users look for them.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): browser check is not applicable because no client rendering changed; the serialized full `npm run check` (including the browser gate) still runs for closure. Rationale: the tool affects only Pi extension execution, not the web client.

### Implementation

- `extensions/pixip-wait/src/wait.ts`: `validateSeconds`, marker/steering input classifier, `WaitCoordinator` with cleanup and active-count seam, result formatting.
- `extensions/pixip-wait/src/index.ts`: extension registration for the `wait` tool and `input` listener.
- `extensions/pixip-wait/test/wait.test.ts`: validation, marker grammar, timeout, steering interruption, agent-message interruption, follow-up non-interruption, abort, concurrent waiters, and timer/listener cleanup/no-leak checks.
- New package scaffold (`package.json`, `tsconfig.json`, `eslint.config.js`, `README.md`) plus README/feature-inventory/package-lock updates.

### Verification

- `npm run check --workspace pixip-wait` passed (typecheck, lint, format:check, 18 tests).
- Root `format:check`, `check:imports`, `typecheck`, and `lint` passed individually.
- Isolated `node --test test/agents.test.ts test/agent-send.test.ts test/agentMessage.test.js test/agent-send-cli.test.ts` passed (35 tests).
- Browser: n/a (no client code changed); full check ran the browser gate and passed both 390px and 1280px viewports.
- Full serialized `PIXIP_CHROME=... timeout 900 npm run check` failed once in `test/index.test.ts` ("reattaches an index-only session...") after the known index/title timing hang; isolated `timeout 120 node --import ./test/setup.ts --test test/index.test.ts` passed 9/9, and the single retry passed everything: 783 tests, 0 failed, all 21 workspace phases across 7 workspaces (including pixip-wait), static gates and browser check green.
