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
