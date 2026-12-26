---
project: pixip
---

A cross-site web page can currently open `ws://127.0.0.1:8137/ws` and drive sessions, because the upgrade handler checks nothing and REST mutations accept any Origin. Guard both with an Origin allowlist plus a per-page CSRF token delivered in `index.html`, so the approved security rule's seam for user auth exists and the hijack path is closed.

### Decisions (owner, 2026-12-04)

- **Per-page CSRF token: yes.** It is delivered in `index.html` (the page is already templated by `injectReloadNonce`), so a cross-origin page cannot read it. Do not put the token in a static asset.
- **Scope: everything.** The WebSocket upgrade and every state-changing REST call (POST/PUT/PATCH/DELETE), including `/api/refresh` and the restart endpoint.
- **Origin allowlist.** A request whose `Origin` header is present must match the request's own `Host` (same origin). A request with no `Origin` header is a native client (CLI, curl, tests) and is allowed, because browsers always send `Origin` on cross-site requests.
- Token is sent as `?csrf=` on the WebSocket URL (browsers cannot set upgrade headers) and as an `x-pixip-csrf` header on REST mutations.
- Reject with 403 before any hub work. Do not log the token.

### Acceptance

- A WS upgrade with a foreign `Origin` is refused; with a matching origin and a good token it connects.
- A WS upgrade with no `Origin` works without a token (native client).
- Cross-origin POST/DELETE to `/api/*` is refused; same-origin with a good token is accepted.
- The client reads the token from the injected meta tag and sends it on every socket and mutation.
- `npm run check` green, plus a browser pass at 390 and 1280 confirming session open, composer send and reload still work.

### Files

- `src/server.ts`: generate the token with the other server state, inject the meta tag, guard the upgrade and mutation handlers.
- `src/client/transport.js`: token accessor and `?csrf=` on `socketUrl()`.
- `src/client/*.js`: send `x-pixip-csrf` from the fetch call sites (`dashboardApi`, `inbox`, `controls`, `restart`, `composerAttachments`).
- `test/`: upgrade and mutation guard coverage (foreign origin, missing token, native client).

\n### Result\n\n- `src/server.ts`: `state.csrf` is 32 random bytes per daemon; `injectPageMeta` injects both the reload nonce and a `<meta name=\"pixip-csrf\">` into the served page shell. `crossSiteAllowed()` allows a request with no `Origin` (native client) and otherwise requires the `Origin` host to equal the request `Host` plus a matching token, compared with `timingSafeEqual`.\n- Guarded the `/ws` upgrade and every POST/PUT/PATCH/DELETE request (403 before any hub work).\n- `src/client/csrf.js`: `csrfToken()` reads the meta tag, `withCsrf()` merges the header. `transport.js` appends `?csrf=` to the socket URL; `dashboardApi.apiJson`, `inbox.inboxJson`, `controls.softRefresh` and the upload fetch send `x-pixip-csrf`.\n- `test/csrf.test.ts`: 8 cases (foreign origin, missing token, matching token, native client) for both the socket and REST.\n\n### Verification\n\n- `npm run check` green: 651 tests, scripted browser pass at 390 and 1280, all five workspaces. The browser pass is the end-to-end proof that the real page sends the token on both the socket and its mutations.\n- `node --test test/csrf.test.ts`: 8 pass.\n\n### Note\n\nThe token is per daemon start, not per page load, so a `/reload` keeps open tabs valid while a restart invalidates them. That is intended: a restart reloads the browser anyway.\n

### Non-loopback verification (2026-12-05)

The live instance binds `100.42.42.1:8137`. A second daemon on the new code was
started on `100.42.42.1:8155` with a scratch data dir and driven in a real
browser at that address:

- index.html carries the injected token; `/api/sessions` 200.
- Same-origin upgrade with `?csrf=` opens; same-origin without it is refused;
  foreign `Origin` is refused even with a valid token; no-`Origin` (native
  client) opens.
- `POST /api/refresh` from the box returns 200; the dashboard created a session
  (REST mutation with `x-pixip-csrf`) and a prompt travelled over the socket and
  came back (`vpn-ok`), at 390x844 and 1280x900 with no horizontal overflow.

Two regression tests were added for binds whose host string is not the address a
client uses: a wildcard bind reached via `127.0.0.1`, and a spoofed `Host` that
is neither loopback nor the bind, with a matching `Origin`.
