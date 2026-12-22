---
project: pixip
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
