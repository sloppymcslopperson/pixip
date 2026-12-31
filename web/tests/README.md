# Browser test harness

The dev-only browser test harness serves a braindead test page at `/tests/`
when the daemon is started with `--dev-tests`:

```bash
go run ./cmd/pixip --driver dummy --dev-tests
# then open http://127.0.0.1:8137/tests/
```

The route is off by default. It is served through the same `Authorize` seam as
every other route (no auth/CSRF/Origin exemption), and exposure beyond loopback
still requires the normal explicit `--addr` opt-in and prints the existing
warning. To reach it over headscale, bind non-loopback and pass `--dev-tests`.

## Files

- `vendor/braindead.js` — vendored unmodified from
  <https://github.com/HeadEmptyNoNotes/braindead>. Do not edit it; the hash gate
  `scripts/check-braindead-hash.sh` checks it against `vendor/braindead.sha256`.
- `vendor/braindead.sha256` — recorded SHA-256. Update only with an explicit
  `./scripts/check-braindead-hash.sh --update` in the same change that updates
  the vendored library.
- `index.html` — test page with `#braindead_testroot`.
- `tests.js` — test groups written with braindead.js.
- `style.css` — shared stylesheet for the test page.

## Soft gate

With the daemon running with `--dev-tests`:

```bash
./scripts/braindead-gate.sh
./scripts/braindead-gate.sh --url http://100.100.42.5:8137/tests/
```

The gate verifies the vendored hash, opens the page with `agent-browser`, waits
for `globalThis.global_test_counts` to settle, and prints:

```
started=<n> passed=<n> failed=<n> empty=<n>
```

It exits non-zero on failures, no started tests, or timeout. It is not wired
into `scripts/check.sh` yet.
