import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { registerServiceWorker, SERVICE_WORKER_SCOPE, SERVICE_WORKER_URL } from "../src/client/pwa.js";
import { startServer } from "../src/server.ts";
import { cleanupRoots, fixtureRoot, hubFor, type TestPaths } from "./helpers/harness.ts";

const CLIENT_DIR = fileURLToPath(new URL("../src/client", import.meta.url));
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

async function boot(paths: TestPaths, dev: boolean) {
	const hub = hubFor(paths, { log: (message) => paths.logs.push(message) });
	const server = await startServer({
		host: "127.0.0.1",
		port: 0,
		hub,
		clientDir: CLIENT_DIR,
		log: (message) => paths.logs.push(message),
		dev,
	});
	return { hub, server };
}

function pngSize(bytes: Buffer): { width: number; height: number } {
	assert.deepEqual(bytes.subarray(0, 8), PNG_SIGNATURE, "valid PNG signature");
	assert.equal(bytes.subarray(12, 16).toString("ascii"), "IHDR");
	return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

async function fetchBuffer(url: string | URL): Promise<{ response: Response; body: Buffer }> {
	const response = await fetch(url);
	return { response, body: Buffer.from(await response.arrayBuffer()) };
}

after(async () => {
	await cleanupRoots();
});

describe("PWA shell serving", () => {
	for (const [mode, dev] of [
		["dev", true],
		["serious", false],
	] as const) {
		it(`serves manifest, icons and sw.js with the right content types in ${mode} mode`, async () => {
			const paths = await fixtureRoot(`pixip-pwa-${mode}-`);
			const { hub, server } = await boot(paths, dev);
			try {
				const manifestResponse = await fetch(new URL("/manifest.webmanifest", server.url));
				assert.equal(manifestResponse.status, 200);
				assert.equal(manifestResponse.headers.get("content-type"), "application/manifest+json; charset=utf-8");
				assert.equal(manifestResponse.headers.get("cache-control"), "no-store");
				const manifest = (await manifestResponse.json()) as {
					name: string;
					start_url: string;
					scope: string;
					display: string;
					theme_color: string;
					background_color: string;
					icons: Array<{ src: string; sizes: string; type: string }>;
				};
				assert.equal(manifest.name, "pixip");
				assert.equal(manifest.start_url, "/");
				assert.equal(manifest.scope, "/");
				assert.equal(manifest.display, "standalone");
				assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
				assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i);
				assert.deepEqual(
					manifest.icons.map((icon) => [icon.src, icon.sizes, icon.type]),
					[
						["/icon-192.png", "192x192", "image/png"],
						["/icon-512.png", "512x512", "image/png"],
						["/icon-512.png", "512x512", "image/png"],
					],
				);

				for (const size of [192, 512]) {
					const { response, body } = await fetchBuffer(new URL(`/icon-${size}.png`, server.url));
					assert.equal(response.status, 200);
					assert.equal(response.headers.get("content-type"), "image/png");
					assert.deepEqual(pngSize(body), { width: size, height: size });
				}
				const apple = await fetchBuffer(new URL("/apple-touch-icon.png", server.url));
				assert.equal(apple.response.status, 200);
				assert.equal(apple.response.headers.get("content-type"), "image/png");
				assert.deepEqual(pngSize(apple.body), { width: 180, height: 180 });

				const sw = await fetchBuffer(new URL("/sw.js", server.url));
				assert.equal(sw.response.status, 200);
				assert.equal(sw.response.headers.get("content-type"), "text/javascript; charset=utf-8");
				const swSource = sw.body.toString("utf8");
				assert.doesNotMatch(swSource, /addEventListener\(\s*["']fetch["']/i, "no fetch handler");
				assert.doesNotMatch(swSource, /\bcaches\b|\bcache\.(?:put|add|addAll|match)\b/i, "no cache usage");
				assert.doesNotMatch(swSource, /addEventListener\(\s*["'](?:push|notificationclick)["']/i);

				const html = await (await fetch(server.url)).text();
				assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest" \/>/);
				assert.match(html, /<link rel="apple-touch-icon" sizes="180x180" href="\/apple-touch-icon\.png" \/>/);
				assert.match(html, /<meta name="apple-mobile-web-app-capable" content="yes" \/>/);
				assert.match(html, /<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" \/>/);
				assert.match(html, /<meta name="apple-mobile-web-app-title" content="pixip" \/>/);
			} finally {
				await server.close();
				await hub.shutdown();
			}
		});
	}
});

describe("PWA service worker registration", () => {
	it("registers /sw.js at root scope on page load without touching notifications", async () => {
		const pwaSource = await readFile(new URL("../src/client/pwa.js", import.meta.url), "utf8");
		assert.doesNotMatch(pwaSource, /Notification|requestPermission|PushManager/);
		assert.equal(SERVICE_WORKER_URL, "/sw.js");
		assert.equal(SERVICE_WORKER_SCOPE, "/");

		const pending: Array<{ fn: () => void; options: unknown }> = [];
		const registrations: Array<{ url: string; options: unknown }> = [];
		const env = {
			navigator: {
				serviceWorker: {
					register(url: string, options: unknown) {
						registrations.push({ url, options });
						return Promise.resolve({});
					},
				},
			},
			document: { readyState: "interactive" },
			addEventListener(type: string, fn: () => void, options: unknown) {
				if (type === "load") pending.push({ fn, options });
			},
			console: { warn() {} },
		};

		assert.equal(registerServiceWorker(env as unknown as typeof globalThis), true);
		assert.equal(registrations.length, 0, "registration waits for the load event");
		assert.equal(pending.length, 1);
		assert.deepEqual(pending[0]?.options, { once: true });
		pending[0]?.fn();
		assert.deepEqual(registrations, [{ url: "/sw.js", options: { scope: "/" } }]);
	});

	it("registers immediately when the page is already loaded and tolerates missing support", async () => {
		const registrations: Array<{ url: string; options: unknown }> = [];
		const loadedEnv = {
			navigator: {
				serviceWorker: {
					register(url: string, options: unknown) {
						registrations.push({ url, options });
						return Promise.resolve({});
					},
				},
			},
			document: { readyState: "complete" },
			addEventListener() {
				throw new Error("should not wait for load");
			},
			console: { warn() {} },
		};
		assert.equal(registerServiceWorker(loadedEnv as unknown as typeof globalThis), true);
		assert.deepEqual(registrations, [{ url: "/sw.js", options: { scope: "/" } }]);

		let warned = false;
		const failingEnv = {
			navigator: {
				serviceWorker: {
					register() {
						return Promise.reject(new Error("nope"));
					},
				},
			},
			document: { readyState: "complete" },
			addEventListener() {},
			console: {
				warn() {
					warned = true;
				},
			},
		};
		assert.equal(registerServiceWorker(failingEnv as unknown as typeof globalThis), true);
		await Promise.resolve();
		assert.equal(warned, true);

		assert.equal(registerServiceWorker({ navigator: {} } as unknown as typeof globalThis), false);
	});

	it("app.js imports and calls registration at boot", async () => {
		const source = await readFile(new URL("../src/client/app.js", import.meta.url), "utf8");
		assert.match(source, /import \{ registerServiceWorker \} from "\.\/pwa\.js";/);
		assert.match(source, /registerServiceWorker\(\);/);
	});
});
