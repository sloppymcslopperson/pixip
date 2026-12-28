---
grilled: true
---

Serve a minimal lit-html client (session attach, prompt, event stream) from the hub as the seed of the replaceable phone-first shell, riding on ticket 30's event path.

### Goal
A browser pointed at the hub URL shows a live session: send a prompt, watch normalized frames render as they arrive. The hub serves a small static client — vendored lit-html, no build step — that attaches to a session over the WebSocket endpoint, sends a prompt, and renders normalized event frames. It is the first visible, demoable UI surface: simple, human-readable, and organized so the owner can design over it later, grown in step with backend progress per the recorded UI-pace decision.

### Scope
- Static asset serving from the hub: one asset set embedded in the binary (`go:embed`) and served under an explicit route; any shell can replace it per the plan's "UI is replaceable" section.
- Single page: attach to the one live session, composer input, event-stream rendering (text plus basic markdown), connection/lifecycle status from the status frames.
- Vendored lit-html ES module; no node_modules, no bundler, no external network fetches — the page works fully offline from the served assets.
- Phone-first responsive layout: one asset set with CSS media/container queries, no per-breakpoint markup duplication; widening adds information rather than stretching one column.
- Code organized for later redesign: small named modules, clear file boundaries, minimal CSS — the owner designs over it later.

### Grilled decisions (owner-confirmed, binding)
- Disposition: replaces ticket 30's throwaway page **in place** — same embedded asset tree (`internal/server/web/`), same routes (`/` and `/vendor/...`); the throwaway assets are deleted, not kept alongside.
- Markdown: rendered with a **small vendored single-file markdown library** (same vendoring treatment as lit-html; no new Go dependencies). Harness text reaches the DOM only through that library's escaped/sanitized output and lit-html's default safe bindings — never raw `innerHTML` with unescaped text.
- Tool events (`tool.start`/`tool.end`): **one line per call** (name + title/summary), **expandable to show args and result** — matching the prototype's handling (reference: `../pixip/src/client/activity.js`).
- Thought deltas: plain text in a visually distinct block, **collapsible, default collapsed**; no markdown in thoughts. Owner's stated future direction (not this ticket): thinking and tool calls collapse into a subscreen like the prototype's activity view.
- Composer: **always open, always sends `prompt`** this slice. Capability-gated steering is split out (see Split tickets).
- Reconnection: **status display only** — unexpected close shows status; the user reloads manually. Auto-resubscribe with `last_seen_seq` is split out (see Split tickets).
- Session picker: appears as a **left rail at wide widths** (≈ iPad mini landscape and up). For now it is a **dummy panel** ("sessions will go here :)") — no list API until the R3 lifecycle slice. One markup tree; CSS does the show/hide.
- Attach/replay: attach with `last_seen_seq: 0` receives journal replay plus possible `replay.truncated` (ticket 40 wired it); replayed history renders **identically to live frames**.
- Paint latency: deltas are buffered with **one scheduled render per rAF** (~5 lines in the render loop; lit-html does not batch across WS-message macrotasks). Verified by eyeball in the end-to-end demo against the event→paint-within-one-rAF budget. No dev readout.
- lit-html stays at the currently vendored version; no version bump.

### Files
- `internal/server/web/`: `index.html`, `app.js` (entry), small named ES modules (e.g. `ws.js` connection/attach, `render.js` rAF loop + stream rendering, a markdown wrapper, composer, state), one stylesheet, `vendor/lit-html.js`, `vendor/<markdown-lib>.js`.
- `internal/server/static.go`: per-file routes with correct MIME types for the added assets.
- No Go behaviour changes beyond asset serving unless a bug in ticket 30's path surfaces.

### Acceptance
- Open the hub URL at a phone-width viewport: attach to a dummy-driver session, send a prompt, frames stream in and render in order.
- No external network fetches; the page loads and works with the network disabled (local assets only).
- Works against the real Pi driver locally end to end.
- `./scripts/check.sh` passes.

### Edge cases
- Harness text is attacker-untrusted input for the DOM: markdown lib output must be escape-first/sanitized; lit-html default (safe) text bindings everywhere else.
- `subscriber.overflow`, `session.error`, `command.rejected` render as visible status/notices; the stream and composer stay usable.
- Oversized prompt (over 1 MiB) yields `command.rejected`; render the reason visibly.
- Journal replay on attach must render before/behind consistently with live frames (position, not seq sorting).

### Tests (owner decision: deferred, pseudocode for now)
- Browser-behaviour testing is a **deferred issue**: the owner is writing a browser-native test library themselves. Do not build a test harness, adopt testem, or add JS test tooling in this slice.
- Instead, the implementing agent writes a **pseudocode test for each acceptance behaviour** (plain-English steps plus expected assertions, e.g. "attach to dummy driver, send 'hi', expect rendered frames in journal order, thoughts collapsed by default"), recorded alongside the work so they can be formalized in the owner's library later.
- Go baseline that still runs in the gate: asset routes serve correct MIME types, and a scan test asserts no external URLs/hosts in any served asset (proves the offline acceptance).
- Manual browser verification per the acceptance criteria remains the demo gate.

### Constraints
- Bare minimum scope: no session list/lifecycle UI (waits for the R3 lifecycle slice), no attachments, no plugin UI, no theming or styling polish.
- Backend stays shell-agnostic: it serves static files and speaks the documented wire protocol; it never reads client state or assumes a DOM shape.
- No new Go dependencies; lit-html and the markdown library are vendored into the repo.
- Each later backend slice that adds client-visible behaviour lands its minimal client surface with it (recorded UI-pace decision in docs/rewrite-plan.md).

### Split tickets (owner decisions during grilling)
- `open/55-auto-reconnect-cumulative-ack.md` — auto-resubscribe with cumulative ACK on unexpected close, converge via journal replay.
- `open/56-shell-capability-gating.md` — general capability→affordance map from `session.ready`; steering first (mid-turn `steer` when capable, `prompt` otherwise); dummy driver gains a capabilities parameter.
