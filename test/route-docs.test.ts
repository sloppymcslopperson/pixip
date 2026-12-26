import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

const SERVER = new URL("../src/server.ts", import.meta.url);
const DOCS = new URL("../docs/API.md", import.meta.url);

/** Normalize a route for comparison: dynamic segments become `:`, trailing slash dropped. */
function canonicalRoute(path: string): string {
	const clean = path.split("?")[0] ?? path;
	const segments = clean
		.split("/")
		.filter((segment) => segment.length > 0)
		.map((segment) =>
			segment.startsWith(":") ||
			(segment.startsWith("<") && segment.endsWith(">")) ||
			(segment.startsWith("{") && segment.endsWith("}"))
				? ":"
				: segment,
		);
	return `/${segments.join("/")}`;
}

/** Return both variants for every optional non-capturing group (nested parens allowed). */
function expandOptionals(input: string): string[] {
	const start = input.indexOf("(?:");
	if (start === -1) return [input];
	let depth = 0;
	let end = -1;
	for (let index = start; index < input.length; index += 1) {
		if (input[index] === "\\") {
			index += 1;
			continue;
		}
		if (input[index] === "(") depth += 1;
		else if (input[index] === ")") {
			depth -= 1;
			if (depth === 0) {
				end = index;
				break;
			}
		}
	}
	if (end === -1 || input[end + 1] !== "?") return [input];
	const body = input.slice(start + 3, end);
	const before = input.slice(0, start);
	const after = input.slice(end + 2);
	return [...expandOptionals(`${before}${after}`), ...expandOptionals(`${before}${body}${after}`)];
}

/** Turn one route regex literal body (without `/` delimiters) into concrete templates. */
function expandRouteRegex(pattern: string): string[] {
	let raw = pattern;
	if (raw.startsWith("^")) raw = raw.slice(1);
	if (raw.endsWith("$")) raw = raw.slice(0, -1);
	raw = raw.replace(/\\\//g, "/").replace(/\\\./g, ".");

	const variants = expandOptionals(raw);

	// Expand simple alternations such as `export\.(html|jsonl)`.
	const expanded: string[] = [];
	for (const variant of variants) {
		const alternation = /\(([^()|]+(?:\|[^()|]+)+)\)/.exec(variant);
		if (!alternation) {
			expanded.push(variant);
			continue;
		}
		for (const option of (alternation[1] ?? "").split("|")) {
			expanded.push(
				variant.slice(0, alternation.index) + option + variant.slice(alternation.index + alternation[0].length),
			);
		}
	}

	// Any remaining capture group is a path parameter.
	return expanded.map((variant) => variant.replace(/\((?:[^()]|\\.)*\)/g, ":param"));
}

/** Extract exact and regex route templates from server source text. */
export function extractRouteTemplates(source: string): string[] {
	const routes = new Set<string>();
	for (const match of source.matchAll(/url\.pathname\s*(?:===|!==)\s*"([^"]+)"/g)) {
		if (match[1]) routes.add(match[1]);
	}
	for (const match of source.matchAll(/url\.pathname\.startsWith\("([^"]+)"\)/g)) {
		if (match[1]) routes.add(match[1]);
	}
	for (const line of source.split("\n")) {
		const start = line.indexOf("= /");
		const end = line.lastIndexOf("/.exec(url.pathname)");
		if (start === -1 || end === -1 || end <= start + 3) continue;
		const pattern = line.slice(start + 3, end);
		for (const route of expandRouteRegex(pattern)) routes.add(route);
	}
	return [...routes].map(canonicalRoute).sort();
}

/** Extract route-like path tokens from documentation markdown. */
export function extractDocumentedRoutes(markdown: string): Set<string> {
	const routes = new Set<string>();
	const pattern = /(?<![A-Za-z0-9._~:<>-])\/[A-Za-z0-9._~:<>$-]+(?:\/[A-Za-z0-9._~:<>$-]+)*\/?/g;
	for (const match of markdown.matchAll(pattern)) {
		if (match[0]) routes.add(canonicalRoute(match[0]));
	}
	// The root asset route is a single slash.
	if (/(?:^|[^/\w])\/(?:[^/\w]|$)/m.test(markdown) || markdown.includes("`/`")) routes.add("/");
	return routes;
}

describe("HTTP route documentation parity", () => {
	it("documents every route literal found in src/server.ts", async () => {
		const [source, markdown] = await Promise.all([readFile(SERVER, "utf8"), readFile(DOCS, "utf8")]);
		const routes = extractRouteTemplates(source);
		assert.ok(routes.includes("/health") && routes.includes("/ws"), "extractor sees the core routes");
		const documented = extractDocumentedRoutes(markdown);
		const missing = routes.filter((route) => !documented.has(canonicalRoute(route)));
		assert.deepEqual(missing, [], `docs/API.md is missing routes: ${missing.join(", ")}`);
	});

	it("rejects a newly added undocumented route", () => {
		const synthetic = `
			if (url.pathname === "/api/new-feature") return;
			const match = /^\\/api\\/things\\/([^/]+)\\/run$/.exec(url.pathname);
		`;
		const routes = extractRouteTemplates(synthetic);
		assert.deepEqual(routes, ["/api/new-feature", "/api/things/:/run"]);
		const documented = new Set(["/api/things/:/run"]);
		assert.deepEqual(
			routes.filter((route) => !documented.has(route)),
			["/api/new-feature"],
		);
	});
});
