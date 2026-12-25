---
project: pixip
---

Prove the report sandbox claim with a browser-level regression: an agent-authored HTML report must not execute scripts, submit forms, or reach the app's API/origin from the report page.

### Context
`src/inboxReport.ts` validates HTML and report routes set a restrictive CSP, and unit tests cover validation and headers, but `docs/PRESS-RELEASE-FAQ.md` still marks "safe" as needing a test for no script execution and no reach to app endpoints.

### Scope
- Add HTTP assertions for the report route's full security header set (CSP directives, `nosniff`, referrer policy if present), report redirect behavior, encoded path traversal variants, and asset 404 behavior in `test/inboxReport.test.ts`.
- Extend `tools/browser-check.mjs` to create a report through the fixture hub, open `/reports/<name>/` in a fresh page, and assert the rendered report has no scripts/frames/remote resources, clicking an inert form control does not navigate or submit, and no network request leaves for `/api/` or another origin. Use a marker that would be set if an injected script ran, and fail on any page/console error or unexpected request.
- Keep the existing validator strict (no weakening allowlist or CSP to make the test pass); if the current route lacks a needed directive, add it in `src/server.ts` with a focused test.
- Update the report-safety status in `docs/PRESS-RELEASE-FAQ.md` and the relevant claim in `docs/feature-inventory/60-inbox-reports.md` only after the test proves it.

### Acceptance
- The browser check fails if a script executes, a form navigates/submits, or the report page fetches app endpoints; it passes against master.
- Header/traversal tests cover the route directly, and `npm run check` is green (with `PIXIP_CHROME` set for the browser evidence).

### Constraints
Reuse the existing fixture hub and sanitizer; no new dependencies. This ticket may touch `tools/browser-check.mjs`, which open `06-collapse-a2ui-tool` also edits: merge order/rebase is expected.
