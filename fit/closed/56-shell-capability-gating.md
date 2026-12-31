---
grilled: true
---

Gate shell affordances on driver capabilities: read `session.ready` capabilities into a general capability→affordance map in the shell, with steering as the first gated behaviour — mid-turn the composer sends `steer` when the driver advertises it, plain `prompt` otherwise. The composer always stays open. Gating is silent (affordances appear/disappear; no capability display).

### Goal
Some harnesses support steering, some don't. The shell sends mid-turn input the correct way for the attached driver, using one capability→affordance pattern that later slices (abort, model/thinking) plug into.

### Scope
- Capability→affordance map in the shell, keyed off `session.ready` capabilities; steering wired first.
- Mid-turn send: `steer` if capable, `prompt` otherwise; composer always open.
- Dummy driver gains a capabilities parameter (advertise/omit `steer`) so both branches are demoable and testable.

### Acceptance
- Dummy driver advertising steer: mid-turn input arrives as a steer; omitting it: mid-turn input arrives as a prompt. Both render correctly.
- Works against the real Pi driver end to end.
- `./scripts/check.sh` passes.

### Tests (owner decision: deferred, pseudocode for now)
- Browser-behaviour testing is deferred: the owner is writing a browser-native test library. No JS test harness/tooling in this slice.
- The implementing agent writes a **pseudocode test for each acceptance behaviour** (e.g. "dummy driver with steer capability, send input mid-turn, expect wire command type 'steer'; without the capability, expect wire command type 'prompt'"), recorded alongside the work for formalization later.

### Grilling decisions (owner answers — binding; supersede the "plain `prompt` otherwise" wording above)

- **Capabilities shape:** `session.ready` carries `capabilities` as an **array of strings** (e.g. `["steer"]`); presence in the list means the affordance is on. The shell builds a general capability→affordance map from this list.
- **Mid-turn behaviour (amended):** when the driver advertises `steer`, mid-turn composer input sends `steer`. When it does **not**, there is **no mid-turn prompt fallback**: the composer stays open and editable, but the **send button is disabled for the duration of the turn**. Between turns, `prompt` is unconditionally available (never gated). This also changes the acceptance criteria: dummy driver omitting `steer` → mid-turn send is disabled (input must NOT go out as a mid-turn `prompt`).
- **Prompt gating rationale:** `prompt` is always available between turns for all current drivers. The map stays extensible so a future slice can gate mid-turn prompt or add read-only drivers without changing this one's pattern.
- **Dummy driver knob:** capabilities are a **session-create parameter** (advertise or omit `steer` at dummy-session creation time). No runtime toggle, no daemon config.
- **Visibility:** gating is silent apart from a **subtle composer hint** — e.g. placeholder/hint text reflects that steering is available (and, when send is disabled mid-turn for a non-steer driver, why input can't be sent yet). No capability panel or settings display.

### Test-method decision (owner, supersedes the "pseudocode only / no JS test harness" lines above)
- Browser behaviour tests are written now with **braindead.js** (see ticket 54, braindead-test-harness, which must land first or alongside this slice).
- Dummy-driver steer/no-steer cases become real braindead test groups: steer advertised → mid-turn input is wire `steer`; steer omitted → send button disabled mid-turn, no `prompt` sent. Both branches render correctly.
- Soft gate: run via agent-browser against the dev-server test page; not yet a check.sh gate.
- Dependency: ticket 54 provides the harness.

### Implementation notes

- Shell state reduces `session.ready` into `driver`, `capabilities`, and an extensible capability→affordance map (`steer` unlocks `mid-turn-steer`). Composer derives command/disabled/placeholder from state: between turns always `prompt`; mid-turn `steer` when unlocked, otherwise send disabled while input stays editable with a subtle hint.
- `ws.js` sends `prompt`/`steer` frames; shell actions and composer wire the gated command. No capability panel.
- Dummy driver accepts session-create `Config{Capabilities: ...}` via `NewProcessWithConfig`/`RunWithConfig`; omitting capabilities keeps the default `["prompt","stream"]`, advertising `"steer"` accepts and runs steered input, and omitting it rejects steer. Default old constructors remain compatible.
- Bundled Pi driver already advertises `steer` and translates mid-run steer; tests now assert the advertised capability and cover real Pi steering.
- Braindead test groups added for both capability branches (wire `steer` mid-turn; disabled send/no prompt mid-turn without steer; between-turn prompt still works). Soft gate passed: `started=11 passed=11 failed=0 empty=0`. `./scripts/check.sh` passed.
