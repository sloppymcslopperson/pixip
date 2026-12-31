---
grilled: true
---

Set up the braindead browser test harness so tickets 55 and 56 can write real browser tests instead of pseudocode. Ships the vendored braindead.js (unchanged), a test page served by the dev server, a shared stylesheet, and a soft-gate runner using agent-browser.

### Goal
A human or agent can open a dev-server page and see all browser behaviour tests with pass/fail counts. Tests are written with braindead.js, the owner's test library.

### Scope
- Vendor `braindead.js` into the repo, unmodified, under a path the owner chooses (default: `web/tests/vendor/braindead.js`).
- Hash gate: record the SHA-256 of `braindead.js` in a checked-in file. A check (script in `scripts/`, run by the soft gate and by check.sh once promoted) fails if the file's hash differs from the recorded hash. Updating braindead.js requires explicitly updating the recorded hash in the same change.
- Test page: a dev-only HTML page served by the daemon (or a static route under the dev data dir) containing a `#braindead_testroot` element and loading the test scripts. Must not be reachable in production builds unless the owner opts in.
- Shared stylesheet: a new, better-looking stylesheet than the one in braindead's own repo. Owner wants a clearly better visual design; implementer proposes the design in the ticket before polishing. Keep it a plain CSS file, no build step.
- Soft gate runner: a documented script that opens the test page with agent-browser, reads `globalThis.global_test_counts`, and prints started/passed/failed/empty. Not wired into check.sh yet.
- No new dependencies in Go. agent-browser is already available.

### Acceptance
- Dev server serves the test page; running the soft gate prints counts.
- Changing braindead.js without updating the recorded hash makes the hash check fail.
- A trivial sample test group renders with the new stylesheet.

### Constraints (owner decisions)
- braindead.js and its docs are human-authored. Agents may use the library but must not modify braindead.js. Hash gate enforces this.
- No new headless-browser dependency without owner approval.
- check.sh promotion of the soft gate is a later decision.

### Open
- Exact vendored path and the test-page route. Implementer picks defaults and records them here.
- Stylesheet design direction: owner has not specified; implementer shows a short proposal before the full polish.

### Grilling decisions (owner answers, binding)

- **Vendor path:** `web/tests/vendor/braindead.js`, unmodified.
- **Test route:** served only when the daemon starts with `--dev-tests`. Off by default. Not a static file; it must be a daemon route, because the test page must be reachable over headscale.
- **Headscale exposure:** the test page is reachable over the tailnet only when `--dev-tests` is set, using the existing non-loopback opt-in. That opt-in prints the existing warning. Loopback remains the default.
- **Auth seam:** the test route goes through the existing auth, CSRF, and Origin seam. It is not exempt. Because the seam stays in place, tests can exercise it (e.g. assert that an unauthenticated request is refused), and the harness must support that.
- **Hash gate enforcement:** script first (run by the soft gate in `scripts/`). A Go test that checks the same hash is added later when promoted to check.sh.
- **Hash update:** the script only verifies by default. Updating the recorded hash requires an explicit `--update` flag. Normal runs never rewrite the hash.
- **Stylesheet:** the implementer proposes a design first, in the ticket or as a short note, and does not polish until the owner approves the proposal.
- **Assumption (not yet confirmed):** this ticket delivers the harness, the route, and the gates only. Specific seam tests (auth refused, CSRF, Origin) are not required here; they are added in later slices unless the owner says otherwise.

- **Confirmed (owner):** specific seam tests (auth refused, CSRF, Origin) stay out of ticket 54 and belong to later slices. Ticket 54 delivers the harness, route, and gates only.

- **Stylesheet proposal process (owner):** the implementing agent first runs braindead's own tests and inspects the rendered DOM output (class names and structure). It then sends five stylesheet proposals to the owner's inbox as an HTML report (inbox `report` action), via `inbox` with `purpose: deliverable`. No polish until the owner picks one.

- **DOM inspection requirement (owner):** when inspecting braindead's DOM output, the implementing agent must understand it both with and without styling applied (inspect the unstyled DOM first, then the styled render), so proposals don't depend on an incidental style.

### Implementation notes (harness landed; stylesheet awaiting owner pick)

- Recorded defaults: vendored file `web/tests/vendor/braindead.js`; hash record `web/tests/vendor/braindead.sha256`; test route `/tests/` plus `/tests/tests.js`, `/tests/style.css`, `/tests/vendor/braindead.js`; enabled only by `--dev-tests`; registered behind the existing `Authorize` seam (no exemption).
- Hash gate: `scripts/check-braindead-hash.sh` verifies by default; `--update` is the only mode that rewrites the recorded hash.
- Soft gate: `scripts/braindead-gate.sh` verifies the hash, opens the page with agent-browser, waits for counts to settle, and prints `started=… passed=… failed=… empty=…`. Not wired into `check.sh`.
- Inspected braindead's own suite both unstyled and with its example stylesheet. Five stylesheet proposals were sent to the owner's inbox report `braindead-stylesheet-proposals` (deliverable): Quiet Ledger, Terminal Modern, Soft Cards, Blueprint, Accessibility First.
- `web/tests/style.css` is currently an interim minimal stylesheet. Final polish is pending the owner's proposal selection, per the stylesheet proposal grilling decision.

- Owner selected **Terminal Modern**; polished it into `web/tests/style.css` (plain CSS over the existing DOM, with running/error/empty states and a narrow/phone layout) and verified it against both the sample group and braindead's own test suite.
