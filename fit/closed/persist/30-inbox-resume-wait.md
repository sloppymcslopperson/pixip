---
project: pixip
grilled: true
---

The inbox reply path already resumes a waiting agent: clicking a message's sender opens that session (attaching a stopped child) with the composer pre-filled, so the user's answer arrives as an ordinary prompt. This ticket therefore drops the original persisted-wait design and instead makes that existing loop explicit: the prefill becomes the shared `[pixip-ref=inbox/<id>]` chip, a cold `#inbox` load keeps the reply affordance, the scripted browser regression derives its expected marker from that one grammar, and the agent-facing text and docs say the inbox is not a substitute for a blocking questionnaire.

### Current behavior

- A blocking dialog holds the Pi child open; that is the only way an agent can ask and wait.
- The inbox card's sender is already a reply affordance: it opens the sender session, attaching it when stopped, and pre-fills the composer with `[inbox <short>] ` so the agent sees which message is being answered.
- The reftag grammar (`src/client/reftags.js`) understands `[pixip-ref=inbox/<id>]`, the composer renders it as a chip, and `pixip ref` resolves it offline, but the reply prefill still uses the legacy short-id text.
- A cold load straight into `#inbox` paints the cards before the sessions frame arrives, so a stopped sender renders as a static label and loses the reply affordance for the whole visit.
- `tools/browser-check.mjs` asserted the old `[inbox <short>] ` spelling by hand, so it would have failed the new prefill (and it is skipped whenever `PIXIP_CHROME` is unset).

### Scope

- Change the reply prefill to the one ref grammar: `[pixip-ref=inbox/<full id>] `, so the composer shows the inbox chip and the sent message carries a resolvable pointer without a second, ad-hoc tag format.
- Keep the click-through as the only resume mechanism: opening the sender attaches a stopped session and the user's send is the resume. No wait record, no expiry, no cancel, no hub-side resume.
- Repaint the inbox cards when a `hello`/`sessions` frame lands while the inbox page is visible, so the sender stays a reply button on a deep link. Guarded to the visible inbox page with cards, so it cannot re-render a dashboard or a loading state.
- Update the scripted browser regression (`tools/browser-check.mjs`) to build the expected reply marker with `formatRefTag` from `src/client/reftags.js` and the card's own message id, and to assert the marker rendered as exactly one inbox chip. Never re-spell a tag format in the check.
- State the channel rule where agents read it: `inbox_send` is for something notable outside ordinary session conversation — including a time-sensitive ask the agent does not need answered to continue its current turn — and is not a substitute for the blocking questionnaire when the answer is required in-turn. The same rule goes in `README.md` and `extensions/pixip-inbox/README.md`.

### Acceptance

- Clicking a message's sender opens the session, attaches a stopped child, and leaves `[pixip-ref=inbox/<id>] ` in the composer as a resolvable chip.
- A direct load of `#inbox` shows the sender as a reply button once the sessions frame arrives, without a second navigation.
- The prefilled tag round-trips through the shared grammar (`parseRefTag`) to the same inbox id, so there is one tag format and no `[inbox …]` variant left in the client or in the browser check.
- An agent reading the tool description, its prompt guidelines and the docs is told not to use the inbox as a blocking-question channel and what the inbox is for.
- Tests cover the prefix/ref round-trip and that a stopped sender still resolves to a reply target.

### Files

`src/client/inboxModel.js`, `src/client/inbox.js`, `src/client/frames.js`, `tools/browser-check.mjs`, `extensions/pixip-inbox/src/index.ts`, `extensions/pixip-inbox/README.md`, `README.md`, `test/inboxModel.test.js`.

### Decisions

Grilled with the owner before implementation; the original ticket text predates the click-through reply and the ref chips on master.

- **Re-scope to the reply loop.** Drop the persisted wait record, its store, expiry and cancel path. The general goal (ask, let the child stop, answer hours later, continue) is met by the existing click-through plus the user's send, which attaches the stopped session. Building a second resume channel would duplicate work and add a state machine with nothing to render it.
- **Store and expiry questions are withdrawn** with that scope: no `<data-dir>` wait file, no `expiresAt`, no re-ask card, no hub-posted expiry message. Nothing resumes without an explicit user send.
- **Reply prefill is the ref chip only.** `[pixip-ref=inbox/<id>] ` replaces `[inbox <short>] `; no legacy text is kept alongside it and no human lead-in is added. The chip resolves to sender · purpose · subject, which is the context the agent needs.
- **Guardrail lives in the tool text and both READMEs.** No hub-side heuristic that rejects question-shaped bodies: it would be brittle and would reject legitimate messages. The owner's framing goes into the wording: inbox messages are for things worth surfacing outside ordinary conversation, a time-sensitive ask is a legitimate case, and a question whose answer is needed to continue belongs in a blocking questionnaire call.
- **Cold-load repaint is part of the reply path.** The browser pass found the sender static on a direct `#inbox` load; the suffix `openReply` fix alone would have been unreachable there, so `frames.js` calls the guarded `inboxSessionsChanged()` after `hello`/`sessions` set the list.
- **The scripted check follows the grammar, not a copy of it.** `tools/browser-check.mjs` reads the card's message id, builds the expected marker with `formatRefTag({kind:"inbox", id})`, and asserts both the composer value and the single rendered chip. The FAIL on the previous commit was exactly this stale, hand-spelled assertion.
- **Non-goals.** No change to who can be replied to (archived and deleted senders keep the static label, as today), no read-state change on reply, no new endpoint, no wire change.

### Verification

- `PIXIP_CHROME=$(ls -d ~/.agent-browser/browsers/chrome-*/chrome | tail -1) npm run check` green, with the scripted browser suite included: `check:static`, the full node test suite (639 tests, 0 fail), `check:browser` at 390x844 and 1280x900, and `check:workspaces` (5 workspaces, 15/15 phases). A check without `PIXIP_CHROME` skips the browser gate and is not evidence for this ticket.
- `test/inboxModel.test.js`: new case asserts `replyPrefix(id)` is exactly `[pixip-ref=inbox/<id>] `, that `parseRefTag`/`scanRefTags` read it back as `{kind:"inbox", id}`, and that a missing id yields an empty prefix. The existing stopped-sender case still resolves a reply target.
- `tools/browser-check.mjs` inbox flow: captures the visible card's `data-id`, taps the sender, waits for the session, then asserts the composer value equals `` `${formatRefTag({kind:"inbox", id})} ` `` and that `#input .reftag-chip[data-tag]` holds exactly that tag. No tag spelling is duplicated in the check.
- Manual pass against a lane daemon (`node bin/pixip.ts --data-dir ./tmp/lane --port 0`): created a session, posted one `attention-needed` inbox message from it, stopped the session, then in the browser loaded `http://127.0.0.1:<port>/#inbox` directly at 390x844 — the sender had to be a button after the sessions frame, and it was. Clicking it opened (and attached) the stopped session with `ui.input.value === "[pixip-ref=inbox/d1ac304a-…] "` and one chip labelled `Untitled session · attention needed · Deploy needs your call`; the caret sat after the chip, typed text appended, send delivered the reply once (transcript shows one user block plus the agent's acknowledgement). Repeated at 1280x900: same chip, same single send. `document.documentElement.scrollWidth <= innerWidth` (0 overflow) at both widths.

### Follow-up

The owner noted that the hub could also post an inbox message when a blocking panel times out *and* the agent elects to have it persisted. That is a separate change on top of the existing pending-UI timeout/re-ask path, so it is filed as `backlog/35-inbox-timeout-persist-message.md` rather than folded into this one.
