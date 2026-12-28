---
project: none
---

Make a logical session stay a logical session across daemon restarts: persist the logical session identity under `--data-dir`, continue appending frames to the same session record in the SQLite store, and resume the harness session through the driver. Split out of ticket 40's grilling (owner: "we probably want to make a logical session stay a logical session, as harnesses will be able to resume previous sessions — and for caching and stuff that matters"). Parked for R3 (session lifecycle) alongside list/create/stop/resume and crash recovery; ticket 40's store is written so continuing an existing record is cheap.

### Goal
After a daemon restart, the session presented to clients is the same logical session: same session id, same store record, harness state resumed via the driver's resume capability, and reconnect replay (last_seen_seq) works across the restart boundary.

### Scope
- Persist the current logical session identity under `--data-dir` (small state file or a row in the SQLite store).
- On boot, reuse the persisted identity and append to the existing session record in the store instead of starting a new one.
- Driver resume seam: the bundled Pi driver resumes the harness session (pi resume tokens stay opaque to core per the plan); the dummy driver needs a scripted resume story for tests.
- Reconnect replay across restart: a client that saw driver seq N before the restart gets frames with seq > N after, in order, from the store.

### Acceptance
- Restart the daemon mid-session, reconnect from the browser: same session id, transcript history intact, prompt continues the same harness session (pi-side resume verified).
- `./scripts/check.sh` passes.

### Constraints
- Reuse ticket 40's store and replay path; no second storage mechanism.
- Live-session exclusion (never two processes on one live session file) is R3's lock/lease work and must be respected when it lands.
- Grill this ticket fully before implementing; the details above are the owner's intent, not a complete spec.
