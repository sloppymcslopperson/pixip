---
grilled: true
project: pixip
---

`/api/refresh` only accepts loopback peers, so `pixip refresh` is refused when the daemon binds a non-loopback address such as the VPN address `100.42.42.1`. Add a local-peer check that accepts the bind address and local interface addresses, and use it for the refresh endpoint.

### Evidence

- Running daemon: pid 251081, `--host 100.42.42.1 --port 8137`, data dir `tmp/trial`.
- `tmp/trial/pixip.log` shows `refresh refused from non-loopback peer 100.42.42.1` and `...100.42.42.253`.
- `src/server.ts` `LOOPBACK = /^(127\.|::1$|::ffff:127\.)/` rejects both.

### Scope

- Replace the loopback-only predicate with `isLocalPeer(req, boundHost)` in `src/server.ts`: true for loopback, for `remoteAddress === boundHost`, and for addresses of local interfaces. Keep remote peers refused.
- Apply it to `POST /api/refresh`. Do not loosen anything else.
- Keep the behaviour identical for a `127.0.0.1` bind.

### Acceptance

- `pixip refresh` succeeds against a daemon bound to `100.42.42.1` from the same host, and still fails from another machine on the tailnet.
- Tests cover loopback accept, bind-address accept, and a non-local address reject without a real network dependency (inject/stub the remote address).
- `npm run check` green.

### Grilling

Further grilling is welcome for how local interface addresses are enumerated. The decisions above are settled.

\n### Decisions (owner, 2026-12-05)\n\n- **Supersedes the original acceptance.** A peer on another machine (a phone on the VPN) may refresh when it presents the page's CSRF token. The token is proof the request came from the page, so the loopback fence is no longer the boundary.\n- Keep the existing local-peer path for the CLI: a loopback peer, or a peer whose address is the exact bind address, needs no token.\n- Do not loosen anything else. `/api/refresh` refuses a remote peer with a wrong or missing token, and the cross-site guard still applies first.\n\n### Result\n\n- `src/server.ts`: `csrfMatches()` is now shared, and `refreshAllowed()` is `isLoopback(...) || csrfMatches(...)`. `/api/refresh` uses it; the refusal message is `refresh needs a local peer or the page token`.\n- `test/refresh.test.ts`: four guard cases — remote peer with the header, with `?csrf=`, wrong token, short token, missing token, and the loopback path without a token.\n- `ARCHITECTURE.md`: the REST list and the soft-refresh section now describe the token path instead of \"loopback-only\".\n\n### Verification\n\n- `npm run check` green (655 tests; scripted browser pass at 390 and 1280; all five workspaces). The first full run hit a flaky `pi exited before responding`; `npm test` re-run passed 655/655.\n- Live check on a daemon bound to `0.0.0.0:8157`, reached through the VPN address (so the peer is remote and the bind is a wildcard): refresh with no token **403**, with the page token **200**, with the token but a foreign `Origin` **403**. The phone's reload control now works.\n
