---
project: pixip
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
