import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import WebSocket from "ws";

import { startServer, type RunningServer } from "../src/server.ts";
import { cleanupRoots, fixtureRoot, hubFor, type TestPaths } from "./helpers/harness.ts";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

const PAGE = "<!doctype html><html><head></head><body>pixip</body></html>";

/** A fixture root with a page shell, plus a running server over it. */
async function boot(): Promise<{ paths: TestPaths; server: RunningServer }> {
	const paths = await fixtureRoot("pixip-csrf-");
	await writeFile(join(paths.clientDir, "index.html"), PAGE);
	const hub = hubFor(paths, { log: (message) => paths.logs.push(message) });
	const server = await startServer({
		host: "127.0.0.1",
		port: 0,
		hub,
		clientDir: paths.clientDir,
		log: (message) => paths.logs.push(message),
		dev: false,
	});
	return { paths, server };
}

/** The CSRF token the hub injects into the served page shell. */
async function pageToken(url: string): Promise<string> {
	const html = await (await fetch(url)).text();
	const match = /<meta name="pixip-csrf" content="([^"]+)"/.exec(html);
	assert.ok(match?.[1], "index.html carries the injected csrf meta");
	return match[1];
}

const socketUrl = (server: RunningServer) => `${server.url.replace(/^http/, "ws")}ws`;

function openSocket(url: string, options: WebSocket.ClientOptions): Promise<WebSocket> {
	const ws = new WebSocket(url, options);
	return new Promise((resolve, reject) => {
		ws.once("open", () => resolve(ws));
		ws.once("error", reject);
	});
}

async function refusesSocket(url: string, options: WebSocket.ClientOptions): Promise<void> {
	const ws = new WebSocket(url, options);
	await new Promise<void>((resolve, reject) => {
		ws.once("open", () => {
			ws.close();
			reject(new Error("socket connected but should have been refused"));
		});
		ws.once("error", () => resolve());
		ws.once("close", () => resolve());
	});
}

async function post(url: string, headers: Record<string, string>): Promise<number> {
	const response = await fetch(new URL("api/refresh", url), { method: "POST", headers });
	return response.status;
}

after(async () => {
	await cleanupRoots();
});

describe("cross-site guard", () => {
	it("refuses a websocket upgrade from a foreign origin", async () => {
		const { server } = await boot();
		const token = await pageToken(server.url);
		try {
			await refusesSocket(socketUrl(server), {
				headers: { origin: "http://evil.example", "x-pixip-csrf": token },
			});
		} finally {
			await server.close();
		}
	});

	it("refuses a same-origin websocket upgrade without the token", async () => {
		const { server } = await boot();
		try {
			await refusesSocket(socketUrl(server), { headers: { origin: server.url.replace(/\/$/, "") } });
		} finally {
			await server.close();
		}
	});

	it("accepts a same-origin websocket upgrade carrying the token", async () => {
		const { server } = await boot();
		const token = await pageToken(server.url);
		try {
			const ws = await openSocket(`${socketUrl(server)}?csrf=${token}`, {
				headers: { origin: server.url.replace(/\/$/, "") },
			});
			ws.close();
		} finally {
			await server.close();
		}
	});

	it("accepts a websocket upgrade with no origin, for native clients", async () => {
		const { server } = await boot();
		try {
			const ws = await openSocket(socketUrl(server), {});
			ws.close();
		} finally {
			await server.close();
		}
	});

	it("refuses a mutating request from a foreign origin", async () => {
		const { server } = await boot();
		const token = await pageToken(server.url);
		try {
			assert.equal(await post(server.url, { origin: "http://evil.example", "x-pixip-csrf": token }), 403);
		} finally {
			await server.close();
		}
	});

	it("refuses a same-origin mutating request without the token", async () => {
		const { server } = await boot();
		try {
			assert.equal(await post(server.url, { origin: server.url.replace(/\/$/, "") }), 403);
		} finally {
			await server.close();
		}
	});

	it("accepts a same-origin mutating request carrying the token", async () => {
		const { server } = await boot();
		const token = await pageToken(server.url);
		try {
			assert.equal(await post(server.url, { origin: server.url.replace(/\/$/, ""), "x-pixip-csrf": token }), 200);
		} finally {
			await server.close();
		}
	});

	it("accepts a mutating request with no origin, for native clients", async () => {
		const { server } = await boot();
		try {
			assert.equal(await post(server.url, {}), 200);
		} finally {
			await server.close();
		}
	});

	it("ignores forwarded host/proto headers for the cross-site guard", async () => {
		const { server } = await boot();
		const token = await pageToken(server.url);
		try {
			assert.equal(
				await post(server.url, {
					origin: "https://pixip.ro.nin.run",
					"x-forwarded-host": "pixip.ro.nin.run",
					"x-forwarded-proto": "https",
					"x-pixip-csrf": token,
				}),
				403,
			);
		} finally {
			await server.close();
		}
	});

	it("accepts the guard when the daemon is bound to a wildcard address", async () => {
		const paths = await fixtureRoot("pixip-csrf-");
		await writeFile(join(paths.clientDir, "index.html"), PAGE);
		const hub = hubFor(paths, { log: (message) => paths.logs.push(message) });
		const server = await startServer({
			host: "0.0.0.0",
			port: 0,
			hub,
			clientDir: paths.clientDir,
			log: (message) => paths.logs.push(message),
			dev: false,
		});
		const port = new URL(server.url).port;
		const base = `http://127.0.0.1:${port}/`;
		const origin = base.replace(/\/$/, "");
		try {
			const token = await pageToken(base);
			const ws = await openSocket(`ws://127.0.0.1:${port}/ws?csrf=${token}`, {
				headers: { origin },
			});
			ws.close();
			assert.equal(await post(base, { origin, "x-pixip-csrf": token }), 200);
		} finally {
			await server.close();
		}
	});

	it("accepts a host that is not the bind address when Origin matches it", async () => {
		const paths = await fixtureRoot("pixip-csrf-");
		await writeFile(join(paths.clientDir, "index.html"), PAGE);
		const hub = hubFor(paths, { log: (message) => paths.logs.push(message) });
		const server = await startServer({
			host: "0.0.0.0",
			port: 0,
			hub,
			clientDir: paths.clientDir,
			log: (message) => paths.logs.push(message),
			dev: false,
		});
		const port = new URL(server.url).port;
		const token = await pageToken(`http://127.0.0.1:${port}/`);
		// Same daemon, reached through a name that is not its bind address: the
		// guard compares Origin to the request's own Host, not to the bind.
		const host = `10.99.99.99:${port}`;
		try {
			const ws = await openSocket(`ws://127.0.0.1:${port}/ws?csrf=${token}`, {
				headers: { host, origin: `http://${host}` },
			});
			ws.close();
		} finally {
			await server.close();
		}
	});
});
