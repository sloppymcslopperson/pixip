---
project: pixip
---

Add one complete developer-facing HTTP and WebSocket API reference under `docs/` so every route, frame, auth rule and payload limit is documented and observable, with a lightweight parity check against the server source.

### Context
The architecture and feature-inventory docs describe concepts and contain a route table, but there is no single endpoint reference with request/response shapes, CSRF and token rules, status codes, limits, and download/report behavior; the press-release audit explicitly flags the missing route reference.

### Scope
- Create `docs/API.md` (or a better filename agreed in grill) covering every REST route in `src/server.ts`: method, path, purpose, query/body fields, response shape, CSRF/Origin requirement, bearer/session-token rules, size limits, and notable status codes. Include the WebSocket route `GET /ws?csrf=...`, every client→hub and hub→client frame already listed in the wire docs, and the report/download/sandbox routes.
- Add a compact parity test (e.g. `test/route-docs.test.ts`) that extracts route literals from `src/server.ts` and asserts each appears in `docs/API.md`, and fails when a new route is added without documentation. Keep the extractor simple and tolerant of route construction already in the file.
- Link the new reference from `ARCHITECTURE.md` and the README docs section; update `docs/feature-inventory/90-host-protocol.md` only to cross-link rather than duplicating the table.

### Acceptance
- `docs/API.md` accurately describes the current server as implemented, including loopback/CSRF/token boundaries, `/reports/<name>/`, inbox bearer token, extension direct channel, and attachment/upload limits.
- The parity test passes on master and fails when a route is added to `src/server.ts` without a docs entry; `npm run check` green.

### Constraints
Documentation plus a test only; do not change server behavior or the wire protocol. Do not bump `WIRE_VERSION` or rename frames.
