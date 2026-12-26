# pixip-wait

An opt-in Pi extension that registers one `wait` tool, so an agent can pause
for a bounded number of seconds without ending its turn. The wait is
interruptible: steering or an incoming agent message resolves it early.

```ts
wait({ seconds: 30 });
```

- `seconds` is required and must be a finite number from `0` to `3600`. Zero
  resolves immediately; a negative, non-finite, non-numeric or oversized value
  returns an actionable tool error.
- A normal timeout returns `Waited N seconds.` (or `Waited 1 second.`).
- Steering the session while waiting returns `Wait interrupted after <elapsed> by steering.`
- An incoming agent message (the `[pixip-agent=<sender>]` marker line used by
  `pixip-agents`) returns `Wait interrupted after <elapsed> by an incoming agent message.`
  It wins over the steering label because its marker identifies it.
- A non-steering follow-up message does not interrupt the wait.
- Aborting the tool/session returns an error result, `Wait aborted after <elapsed>.`

`details` carries `{ seconds, elapsedMs, interrupted, error? }`, where
`interrupted` is `"steering"`, `"agent-message"`, `"aborted"` or `null`.

The wait is one timer and one abort listener, never a polling loop. Timeout,
interrupt and abort all share one cleanup path, so timers and listeners are
released on every outcome.

## Install / opt in

```bash
pi install /path/to/pixip/extensions/pixip-wait
# or load it for one run:
pi -e /path/to/pixip/extensions/pixip-wait/src/index.ts
```

pixip does not auto-register extensions: it spawns the real `pi` binary, so the
tool is available only in sessions whose extension set includes this package.
The extension uses only Pi's public extension API, observes steering through
Pi's normal `input` event, and adds no hub protocol or private API.

## Develop

```bash
npm run check --workspace pixip-wait
```
