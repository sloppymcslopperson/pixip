---
grilled: true
project: pixip
commit: f40a16a
---

Concurrent session spawns all store their in-progress child under the single `SYMBOL_PENDING` key in `hubLive`, so a second spawn overwrites the first: early frames can be dropped, the first child's token can be reported `gone`, and failure cleanup can delete the wrong entry. Track pending spawns per child (e.g. by session token or provisional id) and make `pendingSession` lookup and failure cleanup target the right child.

### Context
`src/hubLive.ts` stores every in-progress child under the single `\u0000pending` key (~line 1123), while `pendingSession` (~line 1955) returns only one candidate. With two overlapping `create()` calls, the second overwrites the first; the first child's freshly issued `PIXIP_SESSION_TOKEN` showed `["gone", "live"]` in a throwaway test, early `onRecord` frames are at risk of being dropped, and the catch/blocked/no-session cleanup deletes `this.live.get(SYMBOL_PENDING)` regardless of which child failed.

### Scope
- Replace the single pending slot with per-spawn tracking so overlapping `create()` calls do not clobber each other.
- Resolve early records/token checks for a pending child to its own `LiveSession`.
- Ensure cleanup on startup failure (command error, blocked compatibility, no session id) deletes and retires only the failing child.

### Acceptance
- Two overlapping `create()` calls both succeed; both tokens resolve as live while starting, and neither is reported `gone`.
- Early frames for the first child are not dropped.
- A failed concurrent spawn cleans up only its own pending entry and token; the other spawn completes normally.
- `npm run check` green.

### Tests
Regression test with two overlapping `create()` calls checking token status and cleanup isolation.

### Decisions
- Track pending spawns per child under unique per-child keys in `this.live`, updating list/reload skip logic, `pendingSession` lookup, early-record resolution, token status, and failure cleanup to target the correct child.
- Scope covers independent concurrent spawns; no special handling is required for two overlapping spawns explicitly sharing one logical id.
