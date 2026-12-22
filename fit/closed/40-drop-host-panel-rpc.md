---
project: pixip
grilled: true
---

Remove the custom `panel` extension-UI method and `panel` capability from `pixip-pi-host` now that extensions can reach pixip's generic direct panel channel, and verify the questionnaire path works with stock Pi or alternate distributions.

### Host cleanup

- Remove `panel` from `pi-host` protocol types (`PanelUIContext`/`PanelUIDialogOptions` if only for panel), UI context construction, capability list (`hello` capabilities), README, smoke assertions, and protocol tests. Keep all stock Pi RPC dialogs/notifications and existing host commands unchanged.
- Keep `pixip-pi-host`'s other protocol delta (`hello`, reload) intact; update `ARCHITECTURE.md`'s inline panel/A2UI and embedded-host sections to describe the extension-to-hub direct channel instead of host `panel` RPC.
- Keep the hub/client `panel` wire method and pending-UI machinery: it is now the synthetic frame for direct extension panels, not a Pi-host capability. Update comments/types/docs that imply `panel` comes from Pi.

### Compatibility and tests

- Update `test/fixtures/fake-pi-host.mjs`, `test/pi-host.test.ts`, `pi-host` tests and smoke script to no longer emit or expect a `panel` capability/request; migrate hub panel tests to exercise a direct extension HTTP request where they previously used the fake host panel.
- Add a hermetic integration test with a fake stock-RPC child (no `panel` method) showing a direct request opens the inline panel, replays on reattach, accepts a value, and returns it to the HTTP caller.
- If a real `pi` binary is available in this environment, verify `questionnaire` over the direct channel with `--use-system-pi`; otherwise record the hermetic evidence and add the exact manual verification command to the ticket. Do not require a live model provider for `npm run check`.
- Root `npm run check` and `pi-host` check green; add client tests for any withdraw/drop frame introduced by the direct channel.

### Decisions

Grilled with the owner before implementation:

- Update all current docs and CLI text that still imply `panel` is a host-only capability: `ARCHITECTURE.md`, `pi-host/README.md`, root `README.md`, `docs/TUI-parity.md`, affected `docs/feature-inventory/50`, `85`, `90`, `docs/PRESS-RELEASE-FAQ.md`, the `pixip-pi-host` package description, and the `--use-system-pi` warning/help in `bin/pixip.ts`; leave the historical `docs/PRESS-RELEASE-AUDIT.md` snapshot untouched.
- Real-Pi verification: attempt a non-model real-Pi smoke in temporary directories against `--use-system-pi` with the system `pi` 1.11.0, using temporary config/extension setup if practical; if not practical, record hermetic evidence plus the exact manual verification command in the ticket.
- Add both DOM-free Node coverage for the surface drop/withdraw queue behavior and a scripted browser-check case that opens a direct panel, aborts it, and verifies the surface disappears without a re-ask toast.

### Implementation notes

- Removed the host `panel` protocol method, `PanelUIContext`/`PanelUIDialogOptions`, and `panel` capability; `hello.capabilities` is now `["reload"]`. Updated `pixip-pi-host` README/package description/smoke/protocol tests, fake host fixture, root docs, feature-inventory docs, PRESS FAQ, CLI warning/help, and hub comments.
- Migrated `test/pi-host.test.ts` panel flow to direct `POST /api/extension/ui` and added a hermetic stock-RPC-child test (`hubFor` fake Pi without a host panel method) covering inline open, reattach replay, answer, HTTP result, and no Pi response. Added DOM-free withdraw/drop tests in `test/surface.test.js` and a scripted browser-check direct-withdraw flow.
- Real-Pi verification succeeded with system `pi` 1.11.0: started the daemon via `startDaemon` with `--use-system-pi` and a temporary wrapper/extension that invoked the real `pixip-questionnaire` tool's panel path in an isolated temp agent/data dir (no model call), answered the direct panel over the session WebSocket, and observed `Q1: user selected: 1. Red` from the tool result. Manual equivalent: start `node bin/pixip.ts --data-dir ./tmp/real --use-system-pi --pi "$(command -v pi)"`, install/load `extensions/pixip-questionnaire`, ask a questionnaire, and answer it in the browser.
- Verified: `npm run check --workspace pixip-pi-host`; `PIXIP_CHROME=... npm run check:browser` (both 390 and 1280 viewports passed); full root `npm run check` (675 tests and all workspace checks passed; root scripted browser check skipped without `PIXIP_CHROME`).
