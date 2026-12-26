---
project: pixip
grilled: true
---

Make pixip installable from the HTTPS origin as a no-cache PWA: add the web app manifest, Home Screen icons, and a service worker that only exists for registration (no fetch handler, no caching). This is the cheap first half of `backlog/90-web-push-notifications.md`; push handlers and the VAPID backend stay in that ticket.

### Context
- The phone already reaches the daemon at `https://pixip.ro.nin.run` (Caddy with a publicly trusted Let's Encrypt cert on headscale-box `100.100.42.3`, proxying over the tailnet to `100.100.42.5:8137`). Browser check confirmed `isSecureContext=true` and `serviceWorker` available; no proxy or cert setup is needed.
- `src/client/index.html` currently has only `<link rel="icon" href="data:,">` and no manifest or Apple mobile-web-app meta tags. `src/server.ts` serves any static file under `src/client/` with `cache-control: no-store`, but `CONTENT_TYPES` has no `.png`, `.ico` or `.webmanifest` entry.
- The client is already served with `no-store`, so a service worker without a `fetch` listener preserves the current asset refresh behavior (`pixip refresh` / header reload) and adds zero caching.

### Scope
- `src/client/manifest.json` (or `.webmanifest`) with name, `start_url: "/"`, `scope: "/"`, `display: "standalone"`, theme/background colors and icons; link it from `index.html`.
- Icons under `src/client/` (PNG): 192×192 and 512×512 manifest icons, a 180×180 Apple touch icon, and the relevant iOS meta tags (`apple-touch-icon`, `apple-mobile-web-app-capable`, status bar style, title) so Add to Home Screen opens an icon with the right name and standalone display.
- Minimal `src/client/sw.js`: no `fetch` handler; only registration/update lifecycle cleanup needed for now (leave `push`/`notificationclick` for the push ticket). Register it from the client at root scope on load, without prompting for notification permission.
- Add `.png` (and `.webmanifest` if used) to `CONTENT_TYPES` in `src/server.ts`; confirm static serving returns the right type through both dev and serious-mode asset maps.
- Update `README.md` with how to install on iPhone (Share → Add to Home Screen over `https://pixip.ro.nin.run`) and the limits (HTTPS origin required for installability on Chrome/Android; no offline shell by design).

### Acceptance
- Over `https://pixip.ro.nin.run`, the manifest and icons are served with correct content types and the page registers `/sw.js` at root scope.
- On an iPhone/Android over the tailnet, Add to Home Screen yields the pixip icon and opens standalone; on desktop Chrome the app is installable (or the manifest is accepted) without errors.
- The service worker has no `fetch` handler; after a client asset edit + `pixip refresh`, a reload serves the new asset and no SW cache entry exists (`caches.keys()` empty).
- No notification permission prompt appears; no push subscription exists yet.
- Existing `npm run check` green, including browser check at 390 and 1280 (layout unchanged); docs row in `docs/parity.md` if applicable.

### Decisions

- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Manifest file is `src/client/manifest.webmanifest` (not `.json`) so it is clearly a web app manifest and served as `application/manifest+json; charset=utf-8`; fields are `name`/`short_name` `pixip`, `start_url` `/`, `scope` `/`, `display` `standalone`, `theme_color`/`background_color` `#16141f`, and icon entries for `/icon-192.png` (192x192 any), `/icon-512.png` (512x512 any) and `/icon-512.png` (512x512 maskable).
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Icons are flat files under `src/client/`: `icon-192.png`, `icon-512.png`, `apple-touch-icon.png` (180x180), generated reproducibly by `tools/generate-pwa-icons.mjs` using only Node `zlib` with a small PNG encoder (no new dependencies, no external downloads); the script draws a dark `#16141f` gradient tile with a lavender `p` and cyan prompt bar, and the committed PNGs are real RGBA PNGs.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): `index.html` links `/manifest.webmanifest`, sets `/icon-192.png` as the favicon, and adds `apple-touch-icon` 180x180 plus iOS metas `apple-mobile-web-app-capable=yes`, `apple-mobile-web-app-status-bar-style=black-translucent` (safe-area CSS already exists), and `apple-mobile-web-app-title=pixip`.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): `src/client/sw.js` contains only `install` (`skipWaiting()`) and `activate` (`event.waitUntil(clients.claim())`) lifecycle code; it defines no `fetch`, `push`, `notificationclick`, cache API, or offline behavior, so `cache-control: no-store` and `pixip refresh` remain the single asset freshness path.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Registration lives in a small testable module `src/client/pwa.js`, imported and called once from `app.js` at boot; it registers `/sw.js` with `{ scope: "/" }` after the window `load` event (or immediately if already complete), swallows failures with a console warning, and never touches Notification/PushManager or requests permission.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): `src/server.ts` `CONTENT_TYPES` gains `.webmanifest` -> `application/manifest+json; charset=utf-8` and `.png` -> `image/png`; both dev per-request reads and serious-mode `loadAssets` already include nested/flat client files, so no new route or asset-map path is needed.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Tests go in `test/pwa.test.ts`: server-side content-type/body checks for manifest, all three PNGs (signature + IHDR dimensions) and `sw.js` (no fetch/cache/push handlers) in both dev and serious modes, index.html tag checks, and pure registration tests for load timing, root scope, failure handling, missing API, no notification APIs, and `app.js` wiring.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): Documentation adds a README "Install as a phone app (PWA)" section covering iPhone Safari Share -> Add to Home Screen at `https://pixip.ro.nin.run`, Android/desktop install, HTTPS secure-context requirement, no-offline-shell design, no notification prompt, icon generation command and serious/dev serving notes; `docs/API.md` static-asset row mentions the new MIME types; `docs/parity.md` does not exist in this worktree so there is no parity row to update.
