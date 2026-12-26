---
grilled: false
leg: dogfooding-test
project: pixip
---

Add Web Push so iOS can ding/notify when pixip is waiting on the user (extension dialog, turn settled, `notify`), including when the phone is locked or Safari is backgrounded. The manifest/icons/no-cache service-worker registration baseline is now `open/00-pwa-shell-no-cache.md`; this ticket adds the push backend and the push side of the service worker.

### Transport (resolved)
HTTPS is already available at `https://pixip.ro.nin.run`: Caddy on headscale-box (`100.100.42.3`) terminates a publicly trusted Let's Encrypt certificate and proxies over the tailnet to `100.100.42.5:8137`; the phone reaches it via MagicDNS on the tailnet. A browser check over that origin reports `isSecureContext=true`, `serviceWorker`, `PushManager` and `Notification` all present. No new TLS/proxy work is needed. Note this setup in the README docs once this ships, since the repo currently does not describe it.

### Prerequisite
- `open/00-pwa-shell-no-cache.md` lands the manifest, icons, `sw.js` and no-cache registration first. Build on that worker instead of adding a second one.

### Scope
1. Extend `src/client/sw.js` with `push` and `notificationclick` handlers only; still **no fetch handler** and no caching. `notificationclick` must focus/open the deep link `#s=<sessionId>` (resolve relative to the SW scope) and refresh/foreground an existing client where possible.
2. Expose an opt-in "notify me" action in the client UI (e.g. settings): subscribe via PushManager, post the subscription to the hub, and unsubscribe. `Notification.requestPermission` must run inside a user gesture; no auto-prompt on load. A declined permission leaves the UI intact and can be retried from settings.
3. Hub: persist VAPID keys and push subscriptions under `--data-dir` (created atomically, no `$HOME` writes), expose CSRF-guarded subscribe/unsubscribe routes, and remove/garbage-collect endpoints that return 404/410. Store enough device/session metadata to list and revoke subscriptions.
4. Send pushes on "waiting for input" events: `extension_ui_request` select/confirm/input/editor (the blocking approval dialogs), and if opted in, `agent_settled` when the turn ends; reuse Pi's `notify` where it already emits one. Do not hand-roll RFC 8291 encryption; use a maintained `web-push` implementation (record the dependency/version and the Rust-port equivalent), or a documented Rust-port path if the dependency is rejected in grill.
5. Keep push delivery off the hot event path and out of the socket frame path; a failed/slow push endpoint must never delay event forwarding or hub responses.

### iOS constraints to record in the docs

- Web Push requires the app to be **added to the Home Screen** (iOS 16.4+); a normal Safari tab cannot receive push.
- Notification sound is chosen by iOS; there is no custom ding. The ring/silent switch still mutes it.
- iOS may throttle/drop pushes for an uninstalled or long-idle PWA; treat delivery as best-effort, and expect subscription churn to prune.
- HTTPS is required for both SW registration and push; the current Caddy origin satisfies this.
- The phone's push endpoint is reached by Apple's push service, so the hub needs outbound internet; a sandboxed no-egress deployment should degrade to no pushes, not errors.

### Done when

- On `https://pixip.ro.nin.run` on the phone, after Add to Home Screen and an approved in-app opt-in, a visible notification arrives for an `extension_ui_request` while Safari/the PWA is backgrounded or the phone is locked.
- Permission is never requested without a user tap; declining it leaves the UI unbroken and retryable from settings.
- VAPID keys and subscriptions survive a hub restart in `--data-dir`; unsubscribing or a 404/410 push response removes the record and stops pushes.
- The service worker still has no `fetch` handler; `caches.keys()` stays empty after reloads and a `pixip refresh` serves current assets.
- `npm run check` green (including browser at 390/1280); `docs/parity.md` row; `README.md` documents the HTTPS/Home-Screen setup, opt-in flow and its limits.
