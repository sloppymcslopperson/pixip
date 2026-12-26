# pixip-panel

A small, transport-agnostic blocking panel client for Pi extensions. Dependent
extensions call one function instead of knowing whether pixip serves the panel
through its direct extension endpoint, the host exposes a legacy
`ctx.ui.panel`, or a test supplies a channel.

```ts
import { hasPanelTransport, requestPanel } from "pixip-panel";

if (hasPanelTransport(ctx)) {
	const value = await requestPanel(ctx, payload, { signal });
}
```

The payload is opaque. This package never parses, validates or rewrites it, and
contains no A2UI schema, catalog, questionnaire or DOM code. Returned values are
preserved exactly as the transport returned them; an explicit cancellation
resolves `undefined`.

## API

- `requestPanel(ctx, payload, opts?)` — resolve a transport, send the payload,
  and return the raw response value or `undefined` on cancellation.
- `hasPanelTransport(ctx, opts?)` — true when `requestPanel` would select a
  transport. It matches the resolution order below and makes no network call.
- `PanelChannel` — `{ request(payload, { signal? }): Promise<unknown> }`, an
  injected transport for tests or alternate hosts.
- `PanelUnavailableError` — no transport is available.
- `PanelTransportError` — the selected transport failed; carries `kind`
  (`http`, `network`, `invalid-response`, `aborted`) and optional HTTP `status`.

`opts` accepts `{ signal?, channel?, env?, fetch?, daemonUrl?, sessionToken? }`.
There is no local timeout option: the hub owns pending-panel lifetime, and
`signal` is the only cancellation mechanism.

### Non-blocking display surfaces

- `showSurface(surfaceId, payload, opts?)` — show or replace a display surface
  and resolve once the hub accepts it (upsert + activate).
- `updateSurface(surfaceId, payload, opts?)` — full-replacement update of an
  existing surface; a missing id is an HTTP 404 `PanelTransportError`.
- `deleteSurface(surfaceId, opts?)` — remove a surface; deleting a missing id is
  an idempotent success.
- `hasSurfaceTransport(opts?)` — true when a `SurfaceChannel` or direct
  credentials are available. There is no legacy `ctx.ui.panel` fallback for
  non-blocking surfaces.

Surface helpers post `{ method: "surface.show" | "surface.update" |
"surface.delete", surfaceId, payload? }` to the same `/api/extension/ui`
endpoint with the same bearer token. `opts` accepts
`{ channel?, env?, fetch?, daemonUrl?, sessionToken?, signal? }`; an injected
`SurfaceChannel` exposes
`request(operation, surfaceId, payload, { signal? }): Promise<void>`.

### Resolution order

1. `opts.channel`, if supplied.
2. The direct pixip endpoint when both `PIXIP_DAEMON_URL` and
   `PIXIP_SESSION_TOKEN` are present (or supplied through `opts.daemonUrl` and
   `opts.sessionToken`). The client posts `{ method: "panel", payload }` as JSON
   to `/api/extension/ui` with `Authorization: Bearer <token>`.
3. Legacy `ctx.ui.panel(payload, { signal })` when the host provides it.
4. Otherwise `requestPanel` throws `PanelUnavailableError`.

Resolution only moves to the next tier when the earlier capability is absent.
A transport failure throws `PanelTransportError` and never falls back to another
transport, because replaying a panel could show it twice. An aborted request
resolves `undefined` to preserve the legacy `ctx.ui.panel` cancellation
contract, and the abort signal is propagated to `fetch` so the HTTP request is
cancelled.

The direct endpoint returns `{ value }` or `{ cancelled: true }`. Parsing is
strict: malformed JSON or any other envelope throws `PanelTransportError` with
`kind: "invalid-response"`. Non-2xx responses throw `kind: "http"` with
`status` (for example 401, 409 or 413); unreachable/failed requests throw
`kind: "network"`.

## Packaging

This package deliberately has no `pi` extension entry, so Pi does not load it as
a plugin. It is a workspace package under `extensions/` that dependent extension
packages import as a workspace dependency; workspace resolution works in this
checkout.

Published or standalone installs do **not** resolve a sibling workspace package
automatically. There is no separate npm release of this package: package the
dependency with the dependent extensions (include its files in the installed
extension bundle or vendor it alongside them) so Pi can resolve `pixip-panel`
when the extension is installed outside this checkout.

## Develop

```bash
npm run check --workspace pixip-panel
```
