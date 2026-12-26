---
grilled: true
---

Message log should show time and date for messages. Add a local-time timestamp to the byline of user and assistant message blocks, using `HH:mm` for today and `YYYY-MM-DD HH:mm` for earlier days.

### Decisions

- Scope: user and assistant message bubbles only; leave tool cards, bash cards, compaction/branch summaries, thinking boxes and activity rows unchanged.
- Format: today in local time as `HH:mm`; any other day as `YYYY-MM-DD HH:mm`.
- Placement: right side of the message byline row, beside `you`/`pi` or the agent sender line, and before any reftag action buttons.
- Clock: browser local timezone, 24-hour clock, matching the existing search/compaction clock style.
- Edge cases: live assistant messages show the timestamp once finalized on `message_end`, not while streaming; optimistic pending user echoes stay untimed until Pi echoes the real message; messages without a valid timestamp render no timestamp. Persisted snapshot entries fall back to the entry timestamp when the message carries none.
- Grill answers recorded; `grilled: true`.

### Acceptance

- User and assistant snapshot blocks show a `<time class="msg-time">` with the formatted timestamp.
- Live user messages and finalized live assistant messages/errors show the same timestamp.
- Missing or invalid timestamps omit the element without breaking existing markup.
- `npm run check` stays green and the client is checked in the browser at 390 and 1280 widths.
