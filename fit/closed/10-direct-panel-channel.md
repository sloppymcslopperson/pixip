---
project: pixip
grilled: true
---

Add a generic direct extension-to-hub blocking panel channel so Pi extensions can present opaque inline surfaces without relying on a custom `panel` method in `pixip-pi-host` or stock Pi RPC. The hub remains A2UI-agnostic: it accepts an opaque payload, surfaces it through the existing inline panel request wire shape, and returns the raw action value or cancellation to the caller.

### Transport

- Add a hub REST endpoint for extension UI requests, e.g. `POST /api/extension/ui`, accepting JSON `{method:"panel", payload}`; the payload is opaque and never parsed, validated or interpreted as A2UI by the hub.
- Mint a per-child capability token in `hubLive` and inject it into spawned children (e.g. `PIXIP_SESSION_TOKEN`), alongside existing `PIXIP_DAEMON_URL`/`PIXIP_SESSION_ID`. Require `Authorization: Bearer <token>` on the endpoint and resolve the live session from the token, not a body-supplied session id.
- Enforce a bounded request body and return explicit JSON status/errors: 401 unauthorized, 409 no live session, 413 too large, 400 malformed/unknown method. Keep the connection open until the browser answers, the request is withdrawn/aborted, the session stops, or the existing pending-UI timeout resolves it.
- The success response is JSON `{value}` with the raw browser-sent value, or `{cancelled:true}` when dismissed/withdrawn/timed out. Do not add a browser CORS/Origin relaxation for this server-to-server endpoint.

### Pending UI integration

- Construct a normal pending-UI entry and `extension_ui_request` frame with method `panel` so existing client panel host/A2UI renderer, collapse, draft, attach replay, Replace queue, `awaitingUser`, and timeout/more-time behavior continue to work unchanged.
- Generalize the pending-UI responder: Pi-origin requests still resolve via `live.proc.send({type:"extension_ui_response",...})`; direct requests resolve the held HTTP response instead. `uiResponse` must not send to Pi for a direct request, and timeout/expiry must settle the HTTP response as cancelled without calling `proc.send`.
- Add a generic withdraw/drop event for a direct request when the extension aborts its HTTP call or the extension/session goes away, so the browser removes the panel; do not record an answered/aborted request as a re-ask. Keep timeout re-ask behavior coherent with direct requests that resolve cancelled.
- Ensure persisted live records distinguish origin enough that a restart does not replay a panel whose extension process/HTTP request is gone; a browser reattach while the extension is still waiting must replay the panel and accept the answer.
- On hub shutdown or child exit, settle/cancel all direct waiters and clear their pending UI; never leave an HTTP handler hanging.

### Tests and docs

- Unit/integration tests with a fake browser socket and `fetch`: auth failure, opaque payload round-trip, browser response resolves HTTP, cancel/timeout, client abort/withdraw, attach replay before answer, no replay after answer/death, concurrent panel plus Pi dialog ordering, and hub shutdown.
- Verify the hub never parses A2UI and that `src/client` renderer code needs no A2UI changes.
- Document the endpoint, token/env contract, limits and lifecycle in `ARCHITECTURE.md`; update security notes for the new capability token.

### Decisions

- Grilled and confirmed with the owner:
  - `POST /api/extension/ui` body cap is 1 MiB; malformed JSON/missing or unknown method returns 400; successful answer/cancel returns HTTP 200 JSON.
  - Withdrawn/aborted direct panels are removed with a new silent `{t:"ui_withdraw", id}` wire frame (no toast, no re-ask record).
  - A direct panel timeout resolves the HTTP caller `{cancelled:true}` and keeps the existing timeout re-ask flow (persist timed-out record, broadcast `ui_timeout`, run the agent YES/NO re-ask prompt).
  - Persisted records carry origin: on daemon restart, drop/ignore direct-origin `live` records, but keep direct-origin timed-out re-ask records.
  - Every spawned child gets a fresh random 32-byte hex `PIXIP_SESSION_TOKEN`, held only in hub memory; it survives a `/new` rekey, is revoked on child exit/stop/shutdown, and is sent to both host and legacy Pi children. Missing/invalid token returns 401; a valid token whose live session is gone returns 409.
  - Multiple concurrent direct panels are allowed and join the pending-UI queue in arrival order alongside Pi dialogs; each gets a hub-minted unique id (`direct-<uuid>`). Child exit/stop/shutdown settles all direct waiters `{cancelled:true}`, clears pending UI, and broadcasts withdraw.
  - Late browser `ui` frames for already-resolved/withdrawn requests are ignored (no Pi response for direct panels and no re-ask record).
