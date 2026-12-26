/**
 * The browser-facing origin agents should mention and link to.
 *
 * A configured public URL is operator intent and wins. Otherwise the hub may
 * remember the last origin a browser reached it through, derived from `Host`
 * plus optional `X-Forwarded-Proto`/`X-Forwarded-Host`. Those headers are
 * untrusted input used only for informational links: never for authentication,
 * `Origin` checks or the CSRF guard, and never persisted to disk.
 *
 * Kept pure and free of Hub state so the rules are shared by options parsing,
 * the server and tests (and port directly to Rust).
 */

export interface PublicOriginHeaders {
	host?: string | undefined;
	"x-forwarded-host"?: string | string[] | undefined;
	"x-forwarded-proto"?: string | string[] | undefined;
}

export interface PublicOriginInputs {
	/** Configured `public_url` / `--public-url`, already operator intent. */
	configured?: string;
	/** Last browser-observed origin remembered in memory. */
	observed?: string;
	/** The current request's headers, when resolving for a response link. */
	request?: PublicOriginHeaders;
	/** Bind/daemon URL used when nothing else is known. */
	fallback?: string;
}

function firstHeaderToken(value: string | string[] | undefined): string | undefined {
	const raw = Array.isArray(value) ? value[0] : value;
	if (typeof raw !== "string") return undefined;
	const token = raw.split(",")[0]?.trim();
	return token || undefined;
}

function hasControlCharacter(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
}

function validHostOrigin(host: string | undefined, protocol: string): string | undefined {
	if (!host) return undefined;
	if (/[\s/\\@?#]/.test(host) || hasControlCharacter(host)) return undefined;
	try {
		const parsed = new URL(`${protocol}//${host}`);
		if (!parsed.hostname || parsed.username || parsed.password) return undefined;
		if (parsed.pathname !== "/" || parsed.search || parsed.hash) return undefined;
		return `${parsed.protocol}//${parsed.host}`;
	} catch {
		return undefined;
	}
}

/** Validate a configured absolute origin (`http://` or `https://`, origin only). */
export function normalizePublicOrigin(raw: string, source = "public URL"): string {
	const value = raw.trim();
	if (!value) throw new Error(`${source}: must be an absolute http:// or https:// origin`);
	let parsed: URL;
	try {
		parsed = new URL(value);
	} catch {
		throw new Error(`${source}: must be an absolute http:// or https:// origin (got ${JSON.stringify(raw)})`);
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error(`${source}: must use http:// or https:// (got ${JSON.stringify(raw)})`);
	}
	if (parsed.username || parsed.password) {
		throw new Error(`${source}: must not include userinfo (got ${JSON.stringify(raw)})`);
	}
	if (parsed.pathname !== "/" && parsed.pathname !== "") {
		throw new Error(`${source}: must be an origin without a path (got ${JSON.stringify(raw)})`);
	}
	if (parsed.search || parsed.hash) {
		throw new Error(`${source}: must be an origin without a query or fragment (got ${JSON.stringify(raw)})`);
	}
	if (!parsed.hostname) {
		throw new Error(`${source}: must include a host (got ${JSON.stringify(raw)})`);
	}
	return `${parsed.protocol}//${parsed.host}`;
}

/**
 * Derive an observed origin from request headers, or undefined when no valid
 * host is present. Malformed values are ignored rather than thrown.
 */
export function observedOriginFromHeaders(headers: PublicOriginHeaders | undefined): string | undefined {
	if (!headers) return undefined;
	const forwardedProto = firstHeaderToken(headers["x-forwarded-proto"])?.toLowerCase();
	const protocol = forwardedProto === "https" || forwardedProto === "http" ? `${forwardedProto}:` : "http:";
	const forwardedHost = firstHeaderToken(headers["x-forwarded-host"]);
	const host = firstHeaderToken(headers.host);
	return validHostOrigin(forwardedHost, protocol) ?? validHostOrigin(host, protocol);
}

function safeConfigured(origin: string | undefined): string | undefined {
	if (!origin?.trim()) return undefined;
	try {
		return normalizePublicOrigin(origin);
	} catch {
		return undefined;
	}
}

/** Resolve one canonical origin (no trailing slash): configured > observed > request > fallback. */
export function resolvePublicOrigin(inputs: PublicOriginInputs): string {
	return (
		safeConfigured(inputs.configured) ??
		safeConfigured(inputs.observed) ??
		observedOriginFromHeaders(inputs.request) ??
		safeConfigured(inputs.fallback) ??
		"http://127.0.0.1"
	);
}
