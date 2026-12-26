---
project: pi-harness
grilled: true
---

Add a small shared workspace package under `extensions/pixip-panel` that exposes a generic panel client so dependent Pi extensions call one function without knowing whether the panel is served by pixip's direct endpoint, a legacy `ctx.ui.panel`, or a test channel.

### Public API

- Export a transport-agnostic `requestPanel(ctx, payload, opts?)` and an availability helper (e.g. `hasPanelTransport(ctx, opts?)`), plus `PanelUnavailableError` and a typed transport error. Payloads are opaque; the package must not contain A2UI schema, catalog, questionnaire, or DOM logic.
- Expose a `PanelChannel` interface `{request(payload, {signal?}): Promise<unknown>}` and allow an injected channel via options for tests and alternate hosts.
- `opts` accepts `signal`, optional injected `env`, `fetch`, endpoint/token overrides, and any local timeout needed. Preserve the legacy `ctx.ui.panel` cancellation contract: an explicit cancellation resolves `undefined`, while transport failures throw a typed error distinct from unavailable.
- Transport resolution order: injected channel -> direct pixip endpoint when daemon URL and session token are present -> `ctx.ui.panel` if the host provides it -> throw `PanelUnavailableError`. The helper owns URL construction, bearer auth, JSON framing, non-2xx error mapping, abort propagation, and response parsing.
- Do not inspect or validate the payload; preserve strings/objects exactly as returned. Do not auto-fallback from a transport failure into another transport, since that could double-show a panel; only capability absence selects the next tier.

### Packaging

- Add the package to root workspaces with no `pi` extension entry so Pi does not load it as a plugin; dependent extension packages import it as a workspace dependency.
- Document the API and packaging caveat in its README: workspace resolution works in this checkout; published/standalone installs must package the dependency with extensions.
- Include `typecheck`, `lint`, `format:check`, and `node --test` in the package check; root `npm run check` includes it.

### Tests

- Fake fetch/env tests: available via direct env, bearer header sent, URL correct, value returned, cancellation mapped, abort signal cancels fetch, 401/409/413/network/malformed JSON map to typed failures, legacy `ctx.ui.panel` fallback works, injected channel overrides env, missing everything throws `PanelUnavailableError`, and `hasPanelTransport` matches resolution.
- Keep imports minimal: no DOM/A2UI/Pi-runtime dependency beyond type-only imports where necessary.

### Decisions

Grilled with the owner before implementation:

- Package `pixip-panel` at `extensions/pixip-panel`; exports `requestPanel(ctx, payload, opts?)`, `hasPanelTransport(ctx, opts?)`, `PanelUnavailableError`, `PanelTransportError`, and `PanelChannel`. Options: `{signal?, channel?, env?, fetch?, daemonUrl?, sessionToken?}` with no local timeout option (hub owns panel timeout; signal is the only cancellation).
- `PanelTransportError` carries `kind` (`http` | `network` | `invalid-response` | `aborted`) plus optional HTTP `status` and message.
- Direct-channel abort resolves `undefined` to preserve the legacy `ctx.ui.panel` cancellation contract while propagating the signal to `fetch` so the request is cancelled.
- Direct response parsing is strict: JSON object with `cancelled: true` resolves `undefined`; an own `value` property resolves that exact value (including null/objects); malformed JSON or any other shape throws `PanelTransportError` (`invalid-response`).
- Scope is the standalone shared package plus its tests and README only; refactoring `pixip-questionnaire` to consume it stays in ticket 30.
