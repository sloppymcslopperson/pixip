---
project: pixip
grilled: true
---

An unexpected child exit marks the session error and drops the live child, with no automatic reattach and no clear way to continue an interrupted turn. Reattach once, show what was interrupted, and offer a user-gated continue.

### Current behavior

- `onExit` deletes the live session, clears pending UI, sets `error`, and broadcasts `pi exited`.
- The JSONL remains, but the hub does not respawn or offer a continuation.

### Scope

- On an unexpected exit, respawn once through the existing reattach path, with a bounded retry count and backoff.
- Detect an unsettled turn from the transcript or child state and mark the session as interrupted rather than silently idle.
- Add a `continue` frame and client action that sends exactly one continuation prompt after the user chooses it.
- Do not replay tools with external side effects automatically.

### Acceptance

- Kill a child mid-turn: the session reattaches, the transcript shows an interrupted marker, and Continue sends one prompt.
- A repeatedly crashing child stops after the retry limit and stays in an error state without a loop.
- An intentional stop, reload, or daemon shutdown does not trigger recovery.
- Tests cover unexpected exit, retry limit, continue once, and intentional shutdown.

### Decisions

Grilled 2026-11-29 with the owner through the questionnaire tool.

- **Retry budget (owner).** Two automatic respawns, backoff 500 ms then 2 s, then a terminal `error`. Never an unbounded loop. A child that ran longer than 30 s before exiting gets a fresh budget, so a later unrelated crash is not punished by an old one.
- **Idle crashes (owner).** Always reattach an unexpected exit, including idle and startup. Only an unsettled turn (busy, live thinking, running tool, bash, pending dialog) earns the interrupted marker; an idle crash reattaches without claiming anything was interrupted.
- **Continue prompt (owner).** Exactly `The previous turn was interrupted. Continue from where you left off.` One prompt per marker; tools are never replayed.
- **Marker lifetime (owner).** Persist under `<data-dir>/interrupted/<logical-id>.json` (atomic temp+rename) so it survives a daemon restart. Archive/delete remove it; an intentional stop keeps it, so a later user attach can still continue.
- **Intentional exits.** `stop`, `shutdown`, archive/delete and `respawnSession` remove or replace the live entry before closing, so recovery only runs when the exiting proc is still the registered live proc. A user attach cancels a pending retry instead of racing a second spawn.
- **Detection source.** Child state captured at exit, not the JSONL: the JSONL cannot tell a crash from a turn Pi had just finished, and the child is authoritative for in-flight tool/bash/dialog state.
- **Lane boundary.** Only `onExit`, recovery state, the marker and the `continue` frame. No change to `onRecord`'s switch, the steering-queue cache/broadcast, or server attach/park/resume; `src/server.ts` gained one additive `continue` case and `src/hubControl.ts` one `clearInterrupted` line at prompt start.

### Result

- `src/hubLive.ts`: captures unsettled child state at exit, runs the bounded schedule (2 attempts, 500 ms/2 s, 30 s reset window), adopts the waiting subscribers on the replacement, cancels on intentional stop/attach/shutdown, and exposes `continueSession`.
- `src/recoveryStore.ts` (new): atomic interrupted marker under `<data-dir>/interrupted/`.
- `src/wire.ts` `SessionInfo.interrupted`; server `continue` frame; client local marker row with one Continue action in `transcript.js` + `sessionEffects.js`, plus an `interrupted` subtitle suffix in `sessionView.js`.
- `test/fixtures/fake-pi.mjs` one crash knob: `FAKE_PI_CRASH=ready|prompt`, `FAKE_PI_CRASH_ONCE`, `FAKE_PI_CRASH_DELAY_MS`.
- `test/crash-recovery.test.ts`: mid-turn reattach + marker + continue-once, retry limit, intentional stop/shutdown, idle crash, persisted marker after restart and stopped-session continue.
- `ARCHITECTURE.md`: crash recovery section, `continue` protocol row, module map.

### Verification

- `npm run check` green: static gates, 628/628 tests (167 suites), `check:browser` skipped (PIXIP_CHROME unset), workspaces 15/15 phase runs passed.
- Real browser pass against my own daemon: `node bin/pixip.ts --data-dir ./tmp/lane10 --port 8391 --use-system-pi --pi $PWD/test/fixtures/fake-pi.mjs` with `FAKE_PI_CRASH=prompt FAKE_PI_CRASH_ONCE=…`. At 390x844 a prompt crashed the child; the transcript showed the interrupted row with one Continue button, the child reattached, `document.documentElement.scrollWidth/innerWidth` was 390/390. Clicking Continue removed the row and the marker file and left the session idle. At 1280x900 the same card appeared after a second crash and scrollWidth/innerWidth was 1280/1280. The daemon I started was stopped afterwards.

### Files

- `src/hubLive.ts`, `src/hubStore.ts`, `src/hubControl.ts`, `src/hub.ts`, `src/server.ts`, `src/wire.ts`, `src/recoveryStore.ts` (new).
- `src/client/transcript.js`, `src/client/sessionEffects.js`, `src/client/sessionView.js`.
- `test/fixtures/fake-pi.mjs`, `test/crash-recovery.test.ts` (new), `ARCHITECTURE.md`.

### Edge cases

- Crash during startup, idle, bash, or a pending UI request: startup/idle reattach with no marker; bash/dialog/turn set the marker.
- Session archived or deleted while the child is down: archive/delete cancels the retry and removes the marker before moving files; a retry that still fires finds no session file and stops.
- A continuation must not duplicate a turn that Pi already completed before the crash: the marker is only written when the exit captured an unsettled child; a fresh prompt also clears it.
