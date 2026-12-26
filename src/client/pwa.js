// PWA registration seam. The service worker only owns its lifecycle (no network
// interception or cache), so registering it must never block boot or ask for
// notification permission.

export const SERVICE_WORKER_URL = "/sw.js";
export const SERVICE_WORKER_SCOPE = "/";

/** Register `/sw.js` at root scope, once the page load event is due. */
export function registerServiceWorker(env = globalThis) {
	const serviceWorker = env.navigator?.serviceWorker;
	if (!serviceWorker) return false;
	const register = () => {
		serviceWorker.register(SERVICE_WORKER_URL, { scope: SERVICE_WORKER_SCOPE }).catch((error) => {
			env.console?.warn?.("pixip: service worker registration failed", error);
		});
	};
	if (env.document?.readyState === "complete") register();
	else env.addEventListener("load", register, { once: true });
	return true;
}
