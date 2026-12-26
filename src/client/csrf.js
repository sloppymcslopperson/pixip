// Per-page CSRF token.
//
// The hub injects the token into the served `index.html` meta tags, so it is
// same-origin only: a cross-site page cannot read it. Every websocket URL and
// every state-changing REST call echoes it back, and the hub rejects a
// cross-site request that lacks it. A request with no `Origin` header (CLI,
// curl, tests) is a native client and does not need the token.

export function csrfToken() {
	// Client modules are imported by Node tests with no DOM; keep the lookup total.
	if (typeof document === "undefined") return "";
	return document.querySelector('meta[name="pixip-csrf"]')?.getAttribute("content") ?? "";
}

/** Merge the CSRF header into a headers object; no token means no header. */
export function withCsrf(headers = {}) {
	const token = csrfToken();
	return token ? { ...headers, "x-pixip-csrf": token } : headers;
}
