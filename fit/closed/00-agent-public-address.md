---
project: pixip
grilled: true
---

An agent working inside a pixip session cannot tell what address the user is actually using to reach the UI: it only sees the internal bind via `PIXIP_DAEMON_URL`, so it cannot mention or deep-link the browser-facing URL (for example `https://pixip.ro.nin.run`) in replies, reports or inbox messages. Make the public/browser-facing origin discoverable to agents and use it when tools build links.

### Context
- On hotsandbox the daemon binds `--host 100.100.42.5 --port 8137`, so children get `PIXIP_DAEMON_URL=http://100.100.42.5:8137`.
- The phone reaches the same daemon at `https://pixip.ro.nin.run`, which resolves over MagicDNS to `100.100.42.3` (headscale-box) where Caddy terminates TLS and proxies back over the tailnet to `100.100.42.5:8137`. Nothing inside the daemon or the child environment names that external origin, so an agent had to discover it by luck.
- `agentBaseUrl()` (`src/agents.ts`) builds every `agent_list` / `agent_send` URL as `http://<Host>/...` and ignores the proxy scheme, so even the URL returned through the public origin is `http://pixip.ro.nin.run/#s=…` (the HTTP daemon redirects it to HTTPS today, but the link is wrong).
- `GET /api/info` (`src/server.ts`) returns only `ok`, `wire`, `defaultCwd`, `home`; there is no origin/address field.

### Goal
- An agent can learn the browser-facing address the user is connected through without reading Caddy config or guessing (ideally visible both to the model and to shells/tools).
- Agent-produced links (`agent_list` / `agent_send` URLs and any other absolute URLs the hub builds) use the real external origin and scheme, not a hard-coded `http://`.

### Candidate shape (settle in grill)
- Source of truth: optional configured public URL (e.g. `public_url` in `<data-dir>/pixip.toml` / `--public-url`) and/or the hub remembering the last browser-observed origin from `Host` plus `X-Forwarded-Proto` / `X-Forwarded-Host`. Decide precedence and behavior when they disagree.
- Exposure to agents: an environment variable such as `PIXIP_PUBLIC_URL` or `PIXIP_UI_URL` on spawned Pi children, an `/api/info` field, and/or a field in the existing agent-list output or a small tool so the model can see it without shelling out.
- Fix `agentBaseUrl()` to respect the external scheme (proxy headers or configured URL) instead of always using `http://`.

### Constraints
- Observed proxy headers are untrusted browser/proxy input: never use them for auth, origin checks or the CSRF guard, and never write them outside `--data-dir`. A configured URL should win where reliability matters.
- Keep `PIXIP_DAEMON_URL` as the child's working RPC base; the public address is informational and for links, and may not even be reachable from the child or may require auth in future deployments.
- Do not require a daemon restart beyond normal option loading unless the ticket explicitly chooses live discovery; if live discovery from browser requests is chosen, say so in the ticket.

### Acceptance
- With the proxy config above, a freshly spawned agent can state the public address (`https://pixip.ro.nin.run`) from what pixip gives it, without filesystem/config snooping.
- `agent_list` / `agent_send` URLs use `https://pixip.ro.nin.run/#s=…` when reached through the HTTPS proxy, and still work for direct loopback/plain-HTTP requests and tests.
- No public URL configured and no browser request yet has a documented, sensible fallback (the bind URL) rather than an empty or broken link.
- Tests cover scheme handling, configured-vs-observed precedence, and spawn env propagation; update `ARCHITECTURE.md` / README where the address is documented.

### Decisions

- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Source of truth and precedence are configured public URL, then last browser-observed origin, then the current request's valid `Host`/`X-Forwarded-*` origin, then the daemon bind URL (`PIXIP_DAEMON_URL` fallback), then `http://127.0.0.1`. A configured URL always wins when it disagrees with observation because proxy headers are untrusted and only informational.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Live browser observation is chosen and documented. The hub remembers the last observed origin in memory only (never written to disk or outside `--data-dir`) from browser page `GET`/`HEAD` (`/` or `/index.html`), accepted `/ws` upgrades, and requests carrying `X-Forwarded-Proto`/`X-Forwarded-Host`. Observed origin refreshes live without a daemon restart; a child's environment is fixed at spawn, so later observations are visible through `/api/info` and `agent_list`/`agent_send` links instead.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Observed headers are parsed narrowly: `X-Forwarded-Proto` first token is accepted only as `http` or `https` (case-insensitive, otherwise default `http`), `X-Forwarded-Host` first token wins when it is a valid host, otherwise `Host`; malformed, path-bearing, userinfo-bearing or control-character values are rejected. These headers never feed authentication, `Origin` checks or the CSRF guard, and no observation can change guard policy.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Configured surface is `public_url` in `<data-dir>/pixip.toml` plus `--public-url`, normalized to an absolute `http://` or `https://` origin with no path, query, hash or userinfo; CLI wins over the file. The daemon does not read `PIXIP_PUBLIC_URL` from its own environment as configuration, to avoid inheriting a parent child's informational value and to keep one explicit operator surface.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Exposure uses one child environment variable, `PIXIP_PUBLIC_URL`, normalized to the resolved origin with no trailing slash and always injected alongside the unchanged working RPC base `PIXIP_DAEMON_URL`. No `PIXIP_UI_URL` alias is added so there is one name to document and assert.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Agent-facing visibility is `PIXIP_PUBLIC_URL` for shells/tools, a `publicUrl` field on `GET /api/info`, a top-level `publicUrl` field in the `GET /api/agents` envelope, and public-origin absolute URLs in `agent_list` / `agent_send` rows and acknowledgements (so the model also sees the origin in existing tool output without a new tool). `PIXIP_DAEMON_URL` remains the API/RPC base and is not replaced.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): `agentBaseUrl()` is generalized to resolve configured > observed > request headers (including forwarded scheme/host) > fallback and to preserve `https`; default fallback remains loopback `http://127.0.0.1/` when nothing else exists, and plain direct HTTP/tests keep `http://<Host>/...` links. No client UI/assets change, so no browser pass is needed; docs and pure/server tests cover the behaviour.
