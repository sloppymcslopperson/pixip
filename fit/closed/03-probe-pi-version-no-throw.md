---
grilled: true
project: pixip
commit: "5343994"
---

`probePiVersion` (and `probePiCommandVersion`) promise never to throw, but `runVersionCommand` rejects on a missing or bad executable, so startup sees an ENOENT rejection instead of `undefined`. Catch probe failures in the public probe functions and resolve `undefined`, with a test.

### Context
`src/backend.ts` `runVersionCommand` rejects the exec error (e.g. `spawn ... ENOENT`); `probePiVersion` only chains `.then(...)` with no catch even though its doc comment says "never throws to the caller". `probePiCommandVersion` has the same issue.

### Scope
- Make `probePiVersion` and `probePiCommandVersion` resolve `undefined` when the command cannot be run or fails (including ENOENT), keeping the stated contract.
- Decide and document whether poorly-parsed output also resolves `undefined` (current behavior).
- Update callers' expectations if any rely on rejection.

### Acceptance
- Probing a nonexistent executable resolves `undefined` without an unhandled rejection.
- Probing a bad/failing executable resolves `undefined`.
- Valid Pi output still parses as before.
- `npm run check` green.

### Tests
Add a test calling `probePiVersion` with a nonexistent command and asserting `undefined`.

### Decisions
- Catch command failures (including ENOENT and timeout) in both `probePiVersion` and `probePiCommandVersion` and resolve `undefined`.
- Keep current output parsing: `parseVersionOutput` / `parsePiVersion` behavior stays unchanged, including the first non-empty line fallback.
