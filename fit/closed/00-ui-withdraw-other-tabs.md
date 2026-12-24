---
grilled: true
project: pixip
commit: c9f8922
---

Answering a panel in one browser tab never broadcasts `ui_withdraw`, so other tabs keep showing stale panels for both direct (`direct` origin) extension requests and Pi-origin select/confirm requests. Broadcast the withdraw when `uiResponse` settles a request on either branch, and add a multi-tab test proving tab B gets it after tab A answers.

### Context
`src/hubSession.ts` `uiResponse`: the direct branch deletes `live.pendingUi.get(requestId)`, marks the request resolved, removes the re-ask record and settles the HTTP waiter, but never broadcasts `frameUiWithdraw(requestId)`. The Pi-origin branch has the same omission, so a Pi select/confirm answered in one tab stays visible in other tabs.

### Scope
- Broadcast `frameUiWithdraw(requestId)` on the direct branch and the Pi-origin branch after the answer is accepted (before or after cleanup consistently with the existing withdraw/timeout paths).
- Keep late/duplicate response handling unchanged: a late answer for an already-resolved request must still be ignored without re-broadcasting or touching Pi.

### Acceptance
- Tab A and tab B both receive a `direct-...` panel; when A answers, B receives `ui_withdraw` and its stale panel is removed.
- A Pi-origin select/confirm answered in one tab is likewise withdrawn from other tabs.
- A late answer from another tab does not send a duplicate response to Pi or re-broadcast a withdraw.
- `npm run check` green.

### Tests
Add a regression covering two subscribers on the same session: both see the request, one answers, the other receives `ui_withdraw`.

### Decisions
- Broadcast `frameUiWithdraw(requestId)` immediately in `uiResponse` when a pending request is accepted, on both direct and Pi-origin branches; for Pi-origin, the broadcast lives only in `uiResponse`, not in shared `clearPendingUi`.
- Add a resolved-request guard using `resolvedUi` for both direct and Pi-origin late answers: no duplicate Pi response and no re-broadcast withdraw.
- Cover both direct and Pi-origin multi-subscriber withdrawal in regression tests, plus a late-answer test.
