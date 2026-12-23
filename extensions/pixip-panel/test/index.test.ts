import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	deleteSurface,
	hasPanelTransport,
	hasSurfaceTransport,
	PanelTransportError,
	PanelUnavailableError,
	requestPanel,
	showSurface,
	updateSurface,
	type PanelChannel,
} from "../src/index.ts";

const ENV = {
	PIXIP_DAEMON_URL: "http://127.0.0.1:8137/",
	PIXIP_SESSION_TOKEN: "secret-token",
};

function jsonResponse(value: unknown, init: ResponseInit = {}): Response {
	return new Response(JSON.stringify(value), {
		status: 200,
		headers: { "content-type": "application/json" },
		...init,
	});
}

interface FetchCall {
	url: URL;
	init: RequestInit;
}

function recordingFetch(respond: (url: URL, init: RequestInit) => Response | Promise<Response>) {
	const calls: FetchCall[] = [];
	const fetchImpl: typeof fetch = async (input, init) => {
		const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
		const requestInit = init ?? {};
		calls.push({ url, init: requestInit });
		return respond(url, requestInit);
	};
	return { fetchImpl, calls };
}

describe("requestPanel transport resolution", () => {
	it("throws PanelUnavailableError when no channel, env or legacy panel exists", async () => {
		await assert.rejects(
			() => requestPanel({}, { title: "nope" }, { env: {}, fetch: () => assert.fail("must not fetch") }),
			(error) => {
				assert.ok(error instanceof PanelUnavailableError);
				assert.equal(error.name, "PanelUnavailableError");
				return true;
			},
		);
	});

	it("falls back to legacy ctx.ui.panel and preserves its cancellation contract", async () => {
		const calls: Array<{ thisValue: unknown; payload: unknown; opts: unknown }> = [];
		const ui = {
			async panel(payload: unknown, opts?: unknown) {
				calls.push({ thisValue: this, payload, opts });
				return { name: "submit", context: { answer: "yes" } };
			},
		};
		const controller = new AbortController();
		const payload = { opaque: [1, "two", null] };
		const value = await requestPanel({ ui }, payload, { env: {}, signal: controller.signal });
		assert.deepEqual(value, { name: "submit", context: { answer: "yes" } });
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.thisValue, ui);
		assert.equal(calls[0]?.payload, payload);
		assert.deepEqual(calls[0]?.opts, { signal: controller.signal });

		await assert.rejects(
			() =>
				requestPanel(
					{
						ui: {
							panel: async () => {
								throw new Error("legacy boom");
							},
						},
					},
					payload,
					{ env: {} },
				),
			(error) => error instanceof PanelTransportError && error.kind === "network" && /legacy boom/.test(error.message),
		);
	});

	it("resolves undefined when legacy panel rejects with AbortError or the signal aborts", async () => {
		const aborted = new AbortController();
		aborted.abort();
		assert.equal(
			await requestPanel(
				{
					ui: {
						panel: async () => {
							throw new DOMException("aborted", "AbortError");
						},
					},
				},
				"payload",
				{ env: {}, signal: aborted.signal },
			),
			undefined,
		);
		assert.equal(
			await requestPanel(
				{
					ui: {
						panel: async () => {
							throw new Error("signal aborted");
						},
					},
				},
				"payload",
				{ env: {}, signal: aborted.signal },
			),
			undefined,
		);
	});

	it("injects a channel ahead of direct env and legacy panel", async () => {
		const seen: Array<{ payload: unknown; signal: AbortSignal | undefined }> = [];
		const channel: PanelChannel = {
			async request(payload, opts) {
				seen.push({ payload, signal: opts.signal });
				return "channel-value";
			},
		};
		const controller = new AbortController();
		let fetchCalled = false;
		const value = await requestPanel(
			{
				ui: {
					panel: async () => {
						throw new Error("legacy must not run");
					},
				},
			},
			{ opaque: true },
			{
				env: ENV,
				signal: controller.signal,
				channel,
				fetch: () => {
					fetchCalled = true;
					throw new Error("fetch must not run");
				},
			},
		);
		assert.equal(value, "channel-value");
		assert.equal(fetchCalled, false);
		assert.deepEqual(seen, [{ payload: { opaque: true }, signal: controller.signal }]);
	});

	it("maps an injected channel's AbortError to undefined and other failures to typed errors", async () => {
		const aborted = new AbortController();
		aborted.abort();
		const aborting: PanelChannel = {
			async request() {
				throw new DOMException("aborted", "AbortError");
			},
		};
		assert.equal(await requestPanel({}, "x", { channel: aborting, signal: aborted.signal }), undefined);

		const failing: PanelChannel = {
			async request() {
				throw new Error("channel boom");
			},
		};
		await assert.rejects(
			() => requestPanel({}, "x", { channel: failing }),
			(error) => error instanceof PanelTransportError && error.kind === "network" && /channel boom/.test(error.message),
		);
	});
});

describe("hasPanelTransport", () => {
	it("matches transport resolution without requiring a live host", () => {
		assert.equal(hasPanelTransport(undefined, { env: {} }), false);
		assert.equal(hasPanelTransport({ ui: {} }, { env: {} }), false);
		assert.equal(hasPanelTransport(undefined, { env: { PIXIP_DAEMON_URL: ENV.PIXIP_DAEMON_URL } }), false);
		assert.equal(hasPanelTransport(undefined, { env: { PIXIP_SESSION_TOKEN: ENV.PIXIP_SESSION_TOKEN } }), false);
		assert.equal(hasPanelTransport(undefined, { env: ENV }), true);
		assert.equal(hasPanelTransport(undefined, { env: {}, daemonUrl: "http://x/", sessionToken: "t" }), true);
		assert.equal(hasPanelTransport({ ui: { panel: async () => undefined } }, { env: {} }), true);
		const channel: PanelChannel = { request: async () => undefined };
		assert.equal(hasPanelTransport(undefined, { env: {}, channel }), true);
		assert.equal(hasPanelTransport(undefined, { env: ENV, channel }), true);
	});
});

describe("direct pixip endpoint transport", () => {
	it("posts the opaque payload with bearer auth and returns the exact value", async () => {
		const payload = { title: "Opaque", nested: { list: [1, "two", true, null] }, raw: "$not-a2ui" };
		const returned = { action: "submit", context: { answers: { one: ["a", "b"], none: null } } };
		const { fetchImpl, calls } = recordingFetch(() => jsonResponse({ value: returned }));
		const value = await requestPanel(undefined, payload, { env: ENV, fetch: fetchImpl });
		assert.deepEqual(value, returned);
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.url.href, "http://127.0.0.1:8137/api/extension/ui");
		assert.equal(calls[0]?.init.method, "POST");
		const headers = calls[0]?.init.headers as Record<string, string>;
		assert.equal(headers.authorization, "Bearer secret-token");
		assert.equal(headers["content-type"], "application/json");
		assert.deepEqual(JSON.parse(String(calls[0]?.init.body)), { method: "panel", payload });
	});

	it("preserves string, object, null and array values and constructs the endpoint under a path", async () => {
		for (const sent of ["raw string", { a: 1 }, null, [1, 2]]) {
			const { fetchImpl, calls } = recordingFetch(() => jsonResponse({ value: sent }));
			const value = await requestPanel(
				undefined,
				{ any: "payload" },
				{
					env: { PIXIP_DAEMON_URL: "https://example.test/prefix", PIXIP_SESSION_TOKEN: "tok" },
					fetch: fetchImpl,
				},
			);
			assert.deepEqual(value, sent);
			assert.equal(calls[0]?.url.href, "https://example.test/prefix/api/extension/ui");
		}
	});

	it("accepts explicit daemonUrl/sessionToken and env overrides", async () => {
		const { fetchImpl, calls } = recordingFetch(() => jsonResponse({ value: 42 }));
		const value = await requestPanel(undefined, "payload", {
			env: { PIXIP_DAEMON_URL: "http://wrong.test/", PIXIP_SESSION_TOKEN: "wrong" },
			daemonUrl: "http://override.test:9000",
			sessionToken: "override-token",
			fetch: fetchImpl,
		});
		assert.equal(value, 42);
		assert.equal(calls[0]?.url.href, "http://override.test:9000/api/extension/ui");
		assert.equal((calls[0]?.init.headers as Record<string, string>).authorization, "Bearer override-token");
	});

	it("maps {cancelled:true} to undefined", async () => {
		const { fetchImpl } = recordingFetch(() => jsonResponse({ cancelled: true }));
		assert.equal(await requestPanel(undefined, {}, { env: ENV, fetch: fetchImpl }), undefined);
	});

	it("propagates the abort signal to fetch and resolves undefined on abort", async () => {
		const controller = new AbortController();
		let seenSignal: AbortSignal | undefined;
		const fetchImpl = ((_: URL, init?: RequestInit) => {
			seenSignal = init?.signal ?? undefined;
			return new Promise<Response>((_resolve, reject) => {
				seenSignal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), {
					once: true,
				});
			});
		}) as typeof fetch;
		const pending = requestPanel(undefined, "payload", {
			env: ENV,
			fetch: fetchImpl,
			signal: controller.signal,
		});
		assert.equal(seenSignal, controller.signal);
		controller.abort();
		assert.equal(await pending, undefined);
	});

	it("maps 401, 409 and 413 responses to typed http failures with server detail", async () => {
		for (const status of [401, 409, 413]) {
			const { fetchImpl } = recordingFetch(() => jsonResponse({ error: `detail-${status}` }, { status }));
			await assert.rejects(
				() => requestPanel(undefined, "payload", { env: ENV, fetch: fetchImpl }),
				(error) => {
					assert.ok(error instanceof PanelTransportError);
					assert.equal(error.kind, "http");
					assert.equal(error.status, status);
					assert.match(error.message, new RegExp(String(status)));
					assert.match(error.message, new RegExp(`detail-${status}`));
					return true;
				},
			);
		}
	});

	it("maps network failures to typed network errors", async () => {
		const fetchImpl = (async () => {
			throw new TypeError("connection refused");
		}) as typeof fetch;
		await assert.rejects(
			() => requestPanel(undefined, "payload", { env: ENV, fetch: fetchImpl }),
			(error) =>
				error instanceof PanelTransportError &&
				error.kind === "network" &&
				error.status === undefined &&
				/connection refused/.test(error.message),
		);
	});

	it("maps malformed JSON and invalid envelopes to typed invalid-response errors", async () => {
		const bodies = [
			"not json",
			"null",
			"[]",
			"{}",
			JSON.stringify({ cancelled: false }),
			JSON.stringify({ other: "shape" }),
		];
		for (const body of bodies) {
			const fetchImpl = (async () => new Response(body, { status: 200 })) as typeof fetch;
			await assert.rejects(
				() => requestPanel(undefined, "payload", { env: ENV, fetch: fetchImpl }),
				(error) => {
					assert.ok(error instanceof PanelTransportError);
					assert.equal(error.kind, "invalid-response");
					assert.equal(error.status, undefined);
					return true;
				},
			);
		}
	});

	it("does not fall back to legacy panel or channel after direct transport fails", async () => {
		let legacyCalled = false;
		const { fetchImpl } = recordingFetch(() => jsonResponse({ error: "no live session" }, { status: 409 }));
		await assert.rejects(
			() =>
				requestPanel(
					{
						ui: {
							panel: async () => {
								legacyCalled = true;
								return "legacy";
							},
						},
					},
					"payload",
					{ env: ENV, fetch: fetchImpl },
				),
			(error) => error instanceof PanelTransportError && error.status === 409,
		);
		assert.equal(legacyCalled, false);
	});
});

describe("single-argument minimal API", () => {
	it("allows calling with only ctx and payload when env provides the transport", async () => {
		const originalDaemon = process.env["PIXIP_DAEMON_URL"];
		const originalToken = process.env["PIXIP_SESSION_TOKEN"];
		const originalFetch = globalThis.fetch;
		try {
			process.env["PIXIP_DAEMON_URL"] = ENV.PIXIP_DAEMON_URL;
			process.env["PIXIP_SESSION_TOKEN"] = ENV.PIXIP_SESSION_TOKEN;
			let called = false;
			globalThis.fetch = async () => {
				called = true;
				return jsonResponse({ value: "ok" });
			};
			assert.equal(hasPanelTransport(undefined), true);
			assert.equal(await requestPanel(undefined, "payload"), "ok");
			assert.equal(called, true);
		} finally {
			if (originalDaemon === undefined) delete process.env["PIXIP_DAEMON_URL"];
			else process.env["PIXIP_DAEMON_URL"] = originalDaemon;
			if (originalToken === undefined) delete process.env["PIXIP_SESSION_TOKEN"];
			else process.env["PIXIP_SESSION_TOKEN"] = originalToken;
			globalThis.fetch = originalFetch;
		}
	});
});

describe("non-blocking display surface transport", () => {
	it("requires a channel or direct env, and never uses legacy ctx.ui.panel", async () => {
		assert.equal(hasSurfaceTransport({ env: {} }), false);
		assert.equal(hasSurfaceTransport({ env: { PIXIP_DAEMON_URL: ENV.PIXIP_DAEMON_URL } }), false);
		assert.equal(hasSurfaceTransport({ env: { PIXIP_SESSION_TOKEN: ENV.PIXIP_SESSION_TOKEN } }), false);
		assert.equal(hasSurfaceTransport({ env: ENV }), true);
		assert.equal(hasSurfaceTransport({ env: {}, channel: { request: async () => {} } }), true);
		await assert.rejects(
			() => showSurface("s", { title: "x" }, { env: {}, fetch: () => assert.fail("must not fetch") }),
			(error) => error instanceof PanelUnavailableError,
		);
	});

	it("posts surface.show, surface.update and surface.delete with bearer auth", async () => {
		const payload = { title: "Deploy", mode: "a2ui", messages: [] };
		const { fetchImpl, calls } = recordingFetch(() => jsonResponse({ ok: true }));
		await showSurface("deploy", payload, { env: ENV, fetch: fetchImpl });
		await updateSurface("deploy", { ...payload, title: "Deploy v2" }, { env: ENV, fetch: fetchImpl });
		await deleteSurface("deploy", { env: ENV, fetch: fetchImpl });
		assert.equal(calls.length, 3);
		for (const call of calls) {
			assert.equal(call.url.href, "http://127.0.0.1:8137/api/extension/ui");
			assert.equal(call.init.method, "POST");
			assert.equal((call.init.headers as Record<string, string>).authorization, "Bearer secret-token");
		}
		assert.deepEqual(JSON.parse(String(calls[0]?.init.body)), {
			method: "surface.show",
			surfaceId: "deploy",
			payload,
		});
		assert.deepEqual(JSON.parse(String(calls[1]?.init.body)), {
			method: "surface.update",
			surfaceId: "deploy",
			payload: { ...payload, title: "Deploy v2" },
		});
		assert.deepEqual(JSON.parse(String(calls[2]?.init.body)), {
			method: "surface.delete",
			surfaceId: "deploy",
		});
	});

	it("uses an injected channel and forwards the abort signal", async () => {
		const seen: Array<{ op: string; surfaceId: string; payload: unknown; signal?: AbortSignal }> = [];
		const controller = new AbortController();
		const channel = {
			async request(op: string, surfaceId: string, payload: unknown, opts: { signal?: AbortSignal }) {
				seen.push({ op, surfaceId, payload, signal: opts.signal });
			},
		};
		await showSurface("s", { title: "x" }, { env: {}, channel, signal: controller.signal });
		await deleteSurface("s", { env: {}, channel });
		assert.deepEqual(seen, [
			{ op: "show", surfaceId: "s", payload: { title: "x" }, signal: controller.signal },
			{ op: "delete", surfaceId: "s", payload: undefined, signal: undefined },
		]);
	});

	it("maps HTTP, network and malformed-URL failures to typed errors", async () => {
		for (const status of [401, 404, 409, 413]) {
			const { fetchImpl } = recordingFetch(() => jsonResponse({ error: `detail-${status}` }, { status }));
			await assert.rejects(
				() => showSurface("s", {}, { env: ENV, fetch: fetchImpl }),
				(error) => {
					assert.ok(error instanceof PanelTransportError);
					assert.equal(error.kind, "http");
					assert.equal(error.status, status);
					assert.match(error.message, new RegExp(`detail-${status}`));
					return true;
				},
			);
		}
		const network = (async () => {
			throw new TypeError("connection refused");
		}) as typeof fetch;
		await assert.rejects(
			() => showSurface("s", {}, { env: ENV, fetch: network }),
			(error) => error instanceof PanelTransportError && error.kind === "network",
		);
		await assert.rejects(
			() => showSurface("s", {}, { env: { PIXIP_DAEMON_URL: "not a url", PIXIP_SESSION_TOKEN: "t" } }),
			(error) => error instanceof PanelTransportError && error.kind === "network",
		);
	});

	it("maps an aborted surface request to an aborted transport error", async () => {
		const controller = new AbortController();
		controller.abort();
		const fetchImpl = (async (_url: URL, init?: RequestInit) => {
			if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
			return jsonResponse({ ok: true });
		}) as typeof fetch;
		await assert.rejects(
			() => showSurface("s", {}, { env: ENV, fetch: fetchImpl, signal: controller.signal }),
			(error) => error instanceof PanelTransportError && error.kind === "aborted",
		);
	});
});
