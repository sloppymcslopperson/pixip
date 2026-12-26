---
project: pixip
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
