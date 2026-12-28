Serve a minimal lit-html client (session attach, prompt, event stream) from the hub as the seed of the replaceable phone-first shell, riding on ticket 30's event path.

### Goal
A browser pointed at the hub URL shows a live session: send a prompt, watch normalized frames render as they arrive. The hub serves a small static client — vendored lit-html, no build step — that attaches to a session over the WebSocket endpoint, sends a prompt, and renders normalized event frames. It is the first visible, demoable UI surface: simple, human-readable, and organized so the owner can design over it later, grown in step with backend progress per the recorded UI-pace decision.

### Scope
- Static asset serving from the hub: one asset set embedded in the binary (`go:embed`) and served under an explicit route; any shell can replace it per the plan's "UI is replaceable" section.
- Single page: attach to the one live session, composer input, event-stream rendering (text plus basic markdown), connection/lifecycle status from the status frames.
- Vendored lit-html ES module; no node_modules, no bundler, no external network fetches — the page works fully offline from the served assets.
- Phone-first responsive layout: one asset set with CSS media/container queries, no per-breakpoint markup duplication; widening adds information rather than stretching one column.
- Code organized for later redesign: small named modules, clear file boundaries, minimal CSS — the owner designs over it later.

### Acceptance
- Open the hub URL at a phone-width viewport: attach to a dummy-driver session, send a prompt, frames stream in and render in order.
- No external network fetches; the page loads and works with the network disabled (local assets only).
- Works against the real Pi driver locally end to end.
- `./scripts/check.sh` passes.

### Constraints
- Bare minimum scope: no session list/lifecycle UI (waits for the R3 lifecycle slice), no attachments, no plugin UI, no theming or styling polish.
- Backend stays shell-agnostic: it serves static files and speaks the documented wire protocol; it never reads client state or assumes a DOM shape.
- No new Go dependencies; lit-html is vendored into the repo.
- Each later backend slice that adds client-visible behaviour lands its minimal client surface with it (recorded UI-pace decision in docs/rewrite-plan.md).
