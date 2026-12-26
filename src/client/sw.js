/*
 * pixip service worker: registration and update lifecycle only.
 *
 * There is deliberately no network interception handler, no cache usage and
 * no push/notification handlers here. Client assets stay on the daemon's
 * `no-store` path so `pixip refresh` / header reload always sees fresh files,
 * and offline support is out of scope by design.
 */

self.addEventListener("install", () => {
	self.skipWaiting();
});

self.addEventListener("activate", (event) => {
	event.waitUntil(self.clients.claim());
});
