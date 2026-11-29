---
project: pixip
---

When a blocking panel times out and the agent elects to keep it, post an inbox message so the waiting question reaches the user even if no browser was attached at the time. Today the timeout path asks the agent YES/NO and only records a re-ask card in the data dir, which the user sees only by opening that session.

### Current behavior

- `persist/05-persist-pending-ui` records a timed-out request in `<data-dir>/pending-ui/<logical-id>.json` after the agent answers the YES/NO timeout prompt, and the session header shows `awaitingUser`.
- Nothing reaches the inbox: a user who is not looking at that session's dashboard row never learns that an agent stopped on an unanswered question.

### Proposed scope

- When the agent accepts persistence (`finishReaskAsk` accepted path), post one inbox message from the hub on behalf of that session: subject naming the session and the question, body summarizing the request via `describeRequest`, purpose `attention-needed`, plus a ref chip back to the session.
- Keep the re-ask card as the answer surface; the message is a notification that points at the session, not a second answer path.
- Do not post on decline, on expiry without acceptance, or on a user dismissal. No duplicate message per record: one per persisted request id.
- Respect the existing inbox token and cap; a full inbox must not break the timeout path.

### Acceptance

- A timed-out blocking request that the agent elects to persist produces exactly one inbox message attributed to that session.
- Declining persistence, cancelling, or answering before the timeout produces none.
- The message survives a daemon restart and the deletion of the sending session.
