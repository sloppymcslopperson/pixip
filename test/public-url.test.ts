import assert from "node:assert/strict";
import { request } from "node:http";
import { after, describe, it } from "node:test";

import { agentBaseUrl, type AgentList, type AgentSendAck } from "../src/agents.ts";
import { normalizePublicOrigin, observedOriginFromHeaders, resolvePublicOrigin } from "../src/publicUrl.ts";
import { startServer, type RunningServer } from "../src/server.ts";
import type { Hub } from "../src/hub.ts";
import { cleanupRoots, fixtureRoot, hubFor, spawns, type TestPaths } from "./helpers/harness.ts";

interface HttpResponse {
	status: number;
	body: string;
}

function httpRequest(
	baseUrl: string,
	path: string,
	options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<HttpResponse> {
	const base = new URL(baseUrl);
	return new Promise((resolve, reject) => {
		const req = request(
			{
				hostname: base.hostname,
				port: base.port,
				path,
				method: options.method ?? "GET",
				headers: options.headers,
			},
			(res) => {
				const chunks: Buffer[] = [];
				res.on("data", (chunk: Buffer) => chunks.push(chunk));
				res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
			},
		);
		req.on("error", reject);
		req.end(options.body);
	});
}

interface Boot {
	paths: TestPaths;
	hub: Hub;
	server: RunningServer;
}

async function boot(publicUrl?: string): Promise<Boot> {
	const paths = await fixtureRoot("pixip-public-url-");
	const hub = hubFor(paths, publicUrl ? { publicUrl } : {});
	const server = await startServer({
		host: "127.0.0.1",
		port: 0,
		hub,
		clientDir: paths.clientDir,
		log: () => {},
	});
	hub.setDaemonUrl(server.url);
	return { paths, hub, server };
}

after(async () => {
	await cleanupRoots();
});

describe("public origin resolution", () => {
	it("normalizes configured origins and rejects non-origin URLs", () => {
		assert.equal(normalizePublicOrigin("https://Pixip.Example:443/"), "https://pixip.example");
		assert.equal(normalizePublicOrigin("HTTP://127.0.0.1:8137"), "http://127.0.0.1:8137");
		for (const bad of [
			"",
			"not a url",
			"ftp://pixip.example",
			"https://pixip.example/sub",
			"https://user@example.test",
			"https://pixip.example?x=1",
			"https://pixip.example#frag",
		]) {
			assert.throws(() => normalizePublicOrigin(bad, "public_url"), /public_url:/, bad);
		}
	});

	it("derives scheme and host from request headers, preferring valid forwarded values", () => {
		assert.equal(observedOriginFromHeaders({ host: "127.0.0.1:8137" }), "http://127.0.0.1:8137");
		assert.equal(
			observedOriginFromHeaders({
				host: "internal:8137",
				"x-forwarded-host": "pixip.ro.nin.run",
				"x-forwarded-proto": "https, http",
			}),
			"https://pixip.ro.nin.run",
		);
		assert.equal(
			observedOriginFromHeaders({ host: "internal:8137", "x-forwarded-proto": "HTTPS" }),
			"https://internal:8137",
		);
		assert.equal(
			observedOriginFromHeaders({ host: "internal:8137", "x-forwarded-proto": "ftp" }),
			"http://internal:8137",
		);
		assert.equal(
			observedOriginFromHeaders({ host: "internal:8137", "x-forwarded-host": "bad/path" }),
			"http://internal:8137",
		);
		assert.equal(observedOriginFromHeaders({ host: "evil/path", "x-forwarded-host": "user@host" }), undefined);
	});

	it("resolves configured over observed over request headers over fallback", () => {
		const requestHeaders = { host: "req.test:1", "x-forwarded-proto": "https" };
		assert.equal(
			resolvePublicOrigin({
				configured: "https://configured.test",
				observed: "http://observed.test",
				request: requestHeaders,
				fallback: "http://bind.test:8137/",
			}),
			"https://configured.test",
		);
		assert.equal(
			resolvePublicOrigin({
				observed: "http://observed.test",
				request: requestHeaders,
				fallback: "http://bind.test:8137/",
			}),
			"http://observed.test",
		);
		assert.equal(
			resolvePublicOrigin({
				request: requestHeaders,
				fallback: "http://bind.test:8137/",
			}),
			"https://req.test:1",
		);
		assert.equal(resolvePublicOrigin({ fallback: "http://bind.test:8137/" }), "http://bind.test:8137");
		assert.equal(resolvePublicOrigin({}), "http://127.0.0.1");
	});

	it("agentBaseUrl preserves https and keeps direct loopback links working", () => {
		assert.equal(agentBaseUrl("127.0.0.1:8137", "http://127.0.0.1:8137/"), "http://127.0.0.1:8137/");
		assert.equal(
			agentBaseUrl(
				{ host: "internal:8137", "x-forwarded-host": "pixip.ro.nin.run", "x-forwarded-proto": "https" },
				"http://internal:8137",
			),
			"https://pixip.ro.nin.run/",
		);
		assert.equal(agentBaseUrl(undefined, { configured: "https://pixip.ro.nin.run/" }), "https://pixip.ro.nin.run/");
		assert.equal(agentBaseUrl(undefined, undefined), "http://127.0.0.1/");
	});
});

describe("public origin on the server", () => {
	it("configured public_url wins over observed/request headers and reaches child env and links", async () => {
		const { paths, hub, server } = await boot("https://pixip.ro.nin.run/");
		try {
			// Observe a conflicting plain-HTTP origin through a page request.
			await httpRequest(server.url, "/", {
				headers: { host: "internal:8137", "x-forwarded-proto": "http" },
			});

			const info = await httpRequest(server.url, "/api/info", {
				headers: { host: "internal:8137", "x-forwarded-proto": "http" },
			});
			assert.equal(info.status, 200);
			assert.equal((JSON.parse(info.body) as Record<string, unknown>)["publicUrl"], "https://pixip.ro.nin.run");

			const created = await hub.create(paths.dir, "alpha");
			const spawn = (await spawns(paths)).find((record) => record["type"] === "spawn");
			assert.equal(spawn?.["pixipPublicUrl"], "https://pixip.ro.nin.run");
			assert.equal(spawn?.["pixipDaemonUrl"], server.url.replace(/\/$/, ""));

			const listed = await httpRequest(server.url, "/api/agents", {
				headers: { host: "internal:8137", "x-forwarded-proto": "http" },
			});
			const list = JSON.parse(listed.body) as AgentList;
			assert.equal(list.publicUrl, "https://pixip.ro.nin.run");
			assert.equal(list.agents[0]?.url, `https://pixip.ro.nin.run/#s=${encodeURIComponent(created.id)}`);

			const sent = await httpRequest(server.url, `/api/agents/${encodeURIComponent(created.id)}/messages`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ message: "hello" }),
			});
			assert.equal(sent.status, 200);
			const ack = JSON.parse(sent.body) as AgentSendAck;
			assert.equal(ack.target.url, `https://pixip.ro.nin.run/#s=${encodeURIComponent(created.id)}`);
		} finally {
			await server.close();
			await hub.shutdown();
		}
	});

	it("remembers the last browser-observed HTTPS origin live and propagates it to new children", async () => {
		const { paths, hub, server } = await boot();
		try {
			const page = await httpRequest(server.url, "/", {
				headers: { host: "pixip.ro.nin.run", "x-forwarded-proto": "https" },
			});
			assert.equal(page.status, 404, "the fixture has no index asset, but the page request is observed");

			const created = await hub.create(paths.dir, "observed");
			const spawn = (await spawns(paths)).find((record) => record["type"] === "spawn");
			assert.equal(spawn?.["pixipPublicUrl"], "https://pixip.ro.nin.run");

			// A direct loopback API request still gets the public origin; it must not
			// overwrite the browser observation with the internal Host.
			const listed = await httpRequest(server.url, "/api/agents", { headers: { host: "internal:8137" } });
			const list = JSON.parse(listed.body) as AgentList;
			assert.equal(list.publicUrl, "https://pixip.ro.nin.run");
			assert.equal(list.agents[0]?.url, `https://pixip.ro.nin.run/#s=${encodeURIComponent(created.id)}`);

			const info = await httpRequest(server.url, "/api/info", { headers: { host: "internal:8137" } });
			assert.equal((JSON.parse(info.body) as Record<string, unknown>)["publicUrl"], "https://pixip.ro.nin.run");
		} finally {
			await server.close();
			await hub.shutdown();
		}
	});

	it("uses request forwarded headers for links before any browser page is observed", async () => {
		const { paths, hub, server } = await boot();
		try {
			const created = await hub.create(paths.dir, "forwarded");
			await hub.stop(created.id);
			const listed = await httpRequest(server.url, "/api/agents", {
				headers: { host: "pixip.ro.nin.run", "x-forwarded-proto": "https" },
			});
			const list = JSON.parse(listed.body) as AgentList;
			assert.equal(list.publicUrl, "https://pixip.ro.nin.run");
			assert.equal(list.agents[0]?.url, `https://pixip.ro.nin.run/#s=${encodeURIComponent(created.id)}`);
		} finally {
			await server.close();
			await hub.shutdown();
		}
	});

	it("falls back to the bind origin and plain HTTP when nothing is configured or observed", async () => {
		const { paths, hub, server } = await boot();
		try {
			const created = await hub.create(paths.dir, "fallback");
			await hub.stop(created.id);
			const origin = new URL(server.url).origin;
			const spawn = (await spawns(paths)).find((record) => record["type"] === "spawn");
			assert.equal(spawn?.["pixipPublicUrl"], origin);

			const listed = await httpRequest(server.url, "/api/agents");
			const list = JSON.parse(listed.body) as AgentList;
			assert.equal(list.publicUrl, origin);
			assert.equal(list.agents[0]?.url, `${origin}/#s=${encodeURIComponent(created.id)}`);

			const info = await httpRequest(server.url, "/api/info");
			assert.equal((JSON.parse(info.body) as Record<string, unknown>)["publicUrl"], origin);
		} finally {
			await server.close();
			await hub.shutdown();
		}
	});

	it("keeps the daemon working with default fallback when no server URL is set", async () => {
		const paths = await fixtureRoot("pixip-public-url-unset-");
		const hub = hubFor(paths);
		try {
			assert.equal(hub.publicUrl, "http://127.0.0.1");
		} finally {
			await hub.shutdown();
		}
	});
});
