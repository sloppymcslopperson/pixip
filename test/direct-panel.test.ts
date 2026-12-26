import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

import WebSocket from "ws";

import type { Hub, HubOptions } from "../src/hub.ts";
import { startServer, type RunningServer } from "../src/server.ts";
import { addPendingReask, recoverablePendingReasks, type PendingUiRecord } from "../src/pendingReask.ts";
import { cleanupRoots, fixtureRoot, hubFor, spawns, waitFor, type TestPaths } from "./helpers/harness.ts";

interface Inbox {
	frames: Array<Record<string, unknown>>;
	send: (frame: Record<string, unknown>) => void;
	close: () => void;
}

async function connect(url: string, id: string): Promise<Inbox> {
	const ws = new WebSocket(`${url}ws?session=${encodeURIComponent(id)}`);
	const frames: Array<Record<string, unknown>> = [];
	ws.on("message", (raw) => {
		try {
			frames.push(JSON.parse(String(raw)) as Record<string, unknown>);
		} catch {
			// assertions fail on a malformed frame anyway
		}
	});
	await new Promise<void>((resolve, reject) => {
		ws.once("open", () => resolve());
		ws.once("error", reject);
	});
	return {
		frames,
		send: (frame) => ws.send(JSON.stringify(frame)),
		close: () => ws.close(),
	};
}

const uiRequests = (inbox: Inbox, method = "panel") =>
	inbox.frames
		.filter((frame) => frame["t"] === "event")
		.map((frame) => frame["ev"] as Record<string, unknown> | undefined)
		.filter(
			(event): event is Record<string, unknown> => event?.type === "extension_ui_request" && event["method"] === method,
		);

const widthdrawIds = (inbox: Inbox) =>
	inbox.frames.filter((frame) => frame["t"] === "ui_withdraw").map((frame) => String(frame["id"] ?? ""));

const loggedResponses = async (paths: TestPaths) =>
	(await spawns(paths)).filter((record) => record["type"] === "extension_ui_response");

const recordFileFor = (paths: TestPaths, logicalId: string) => join(paths.dataDir, "pending-ui", `${logicalId}.json`);

async function readRecords(paths: TestPaths, logicalId: string): Promise<Array<Record<string, unknown>>> {
	try {
		const raw = JSON.parse(await readFile(recordFileFor(paths, logicalId), "utf8"));
		return Array.isArray(raw) ? raw : [];
	} catch {
		return [];
	}
}

async function latestToken(paths: TestPaths): Promise<string> {
	const records = (await spawns(paths)).filter(
		(record) => record["type"] === "spawn" && typeof record["pixipSessionToken"] === "string",
	);
	const token = records.at(-1)?.["pixipSessionToken"];
	assert.equal(typeof token, "string");
	return token as string;
}

function postPanel(url: string, token: string, payload: unknown, signal?: AbortSignal): Promise<Response> {
	return fetch(new URL("api/extension/ui", url), {
		method: "POST",
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
		body: JSON.stringify({ method: "panel", payload }),
		...(signal ? { signal } : {}),
	});
}

async function boot(
	paths: TestPaths,
	env: Record<string, string> = {},
	extra: Partial<HubOptions> = {},
): Promise<{ hub: Hub; server: RunningServer; id: string; logicalId: string; url: string; token: string }> {
	const hub = hubFor(paths, { pendingUiGraceMs: 1000, reaskReplyMs: 1000, ...extra }, env);
	const server = await startServer({
		host: "127.0.0.1",
		port: 0,
		hub,
		clientDir: paths.clientDir,
		log: () => {},
	});
	const created = await hub.create(paths.dir);
	return {
		hub,
		server,
		id: created.id,
		logicalId: created.logicalId as string,
		url: server.url,
		token: await latestToken(paths),
	};
}

after(async () => {
	await cleanupRoots();
});

describe("direct extension panel channel", () => {
	it("validates auth, limits and body shape, and round-trips an opaque payload/value", async () => {
		const paths = await fixtureRoot("pixip-direct-panel-", { logName: "rpc.jsonl" });
		const { hub, server, id, url, token } = await boot(paths);
		const inbox = await connect(url, id);
		try {
			await waitFor(() => inbox.frames.some((frame) => frame["t"] === "snapshot"));
			const endpoint = new URL("api/extension/ui", url);
			assert.equal((await fetch(endpoint, { method: "POST", body: "{}" })).status, 401);
			assert.equal(
				(await fetch(endpoint, { method: "POST", headers: { authorization: "Bearer nope" }, body: "{}" })).status,
				401,
			);
			const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
			assert.equal((await fetch(endpoint, { method: "POST", headers: auth, body: "not json" })).status, 400);
			assert.equal(
				(await fetch(endpoint, { method: "POST", headers: auth, body: JSON.stringify({ method: "select" }) })).status,
				400,
			);
			const huge = JSON.stringify({ method: "panel", payload: "x".repeat(1024 * 1024 + 1) });
			assert.equal((await fetch(endpoint, { method: "POST", headers: auth, body: huge })).status, 413);

			const payload = {
				title: "Opaque panel",
				mode: "some-future-mode",
				nested: { messages: [{ $not: "a2ui", values: [1, true, null] }] },
			};
			const responsePromise = postPanel(url, token, payload);
			await waitFor(() => uiRequests(inbox).length === 1);
			const request = uiRequests(inbox)[0] as Record<string, unknown>;
			assert.equal(typeof request["id"], "string");
			assert.deepEqual(request["payload"], payload, "hub forwards the payload verbatim");

			const rawValue = { action: "keep", data: [1, "two", null] };
			inbox.send({ t: "ui", id: request["id"], value: rawValue });
			const response = await responsePromise;
			assert.equal(response.status, 200);
			assert.deepEqual(await response.json(), { value: rawValue });
			const directId = String(request["id"]);
			assert.equal(
				(await loggedResponses(paths)).some((entry) => entry["id"] === directId),
				false,
				"direct answers never go to Pi",
			);
		} finally {
			inbox.close();
			await server.close();
			await hub.shutdown();
		}
	});

	it("replays a direct panel on reattach, accepts the answer, and never replays after answer", async () => {
		const paths = await fixtureRoot("pixip-direct-replay-", { logName: "rpc.jsonl" });
		const { hub, server, id, logicalId, url, token } = await boot(paths);
		try {
			const responsePromise = postPanel(url, token, { title: "Replay me", custom: 42 });
			await waitFor(async () => (await readRecords(paths, logicalId)).length === 1);

			const first = await connect(url, id);
			try {
				await waitFor(() => uiRequests(first).length === 1);
				const request = uiRequests(first)[0] as Record<string, unknown>;
				assert.deepEqual(request["payload"], { title: "Replay me", custom: 42 });
			} finally {
				first.close();
			}

			const second = await connect(url, id);
			try {
				await waitFor(() => uiRequests(second).length === 1);
				const request = uiRequests(second)[0] as Record<string, unknown>;
				second.send({ t: "ui", id: request["id"], value: "answered" });
				const response = await responsePromise;
				assert.deepEqual(await response.json(), { value: "answered" });
			} finally {
				second.close();
			}

			const third = await connect(url, id);
			try {
				await waitFor(() => third.frames.some((frame) => frame["t"] === "footer"));
				await new Promise((resolve) => setTimeout(resolve, 100));
				assert.equal(uiRequests(third).length, 0);
			} finally {
				third.close();
			}
		} finally {
			await server.close();
			await hub.shutdown();
		}
	});

	it("withdraws on client abort, resolves cancelled, and ignores a late browser answer", async () => {
		const paths = await fixtureRoot("pixip-direct-abort-", { logName: "rpc.jsonl" });
		const { hub, server, id, logicalId, url, token } = await boot(paths);
		const inbox = await connect(url, id);
		try {
			await waitFor(() => inbox.frames.some((frame) => frame["t"] === "snapshot"));
			const controller = new AbortController();
			const responsePromise = postPanel(url, token, { title: "Abort me" }, controller.signal);
			await waitFor(() => uiRequests(inbox).length === 1);
			const request = uiRequests(inbox)[0] as Record<string, unknown>;
			const directId = String(request["id"]);
			controller.abort();
			await assert.rejects(responsePromise);
			await waitFor(() => widthdrawIds(inbox).includes(directId));
			await waitFor(async () => (await readRecords(paths, logicalId)).length === 0);
			await new Promise((resolve) => setTimeout(resolve, 50));
			assert.equal(uiRequests(inbox).length, 1, "withdraw does not re-ask");

			// A late answer for the withdrawn id is ignored: no Pi response and no re-ask record.
			inbox.send({ t: "ui", id: directId, value: "late" });
			await new Promise((resolve) => setTimeout(resolve, 100));
			assert.equal(
				(await loggedResponses(paths)).some((entry) => entry["id"] === directId),
				false,
			);
			assert.equal((await readRecords(paths, logicalId)).length, 0);
		} finally {
			inbox.close();
			await server.close();
			await hub.shutdown();
		}
	});

	it("times a direct panel out to cancelled and keeps the timed-out re-ask record", async () => {
		const paths = await fixtureRoot("pixip-direct-timeout-", { logName: "rpc.jsonl" });
		const yes = [{ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "YES" }] } }];
		const { hub, server, id, logicalId, url, token } = await boot(
			paths,
			{ FAKE_PI_ON_TIMEOUT_PROMPT: JSON.stringify(yes) },
			{ pendingUiGraceMs: 80, reaskReplyMs: 150 },
		);
		try {
			const response = await postPanel(url, token, { title: "Wait" });
			assert.equal(response.status, 200);
			assert.deepEqual(await response.json(), { cancelled: true });
			await waitFor(async () =>
				(await readRecords(paths, logicalId)).some(
					(record) => record["origin"] === "direct" && record["state"] === "timedOut",
				),
			);
			await waitFor(async () =>
				(await spawns(paths)).some(
					(record) =>
						record["type"] === "prompt" && String(record["text"] ?? "").includes("Should it be offered again"),
				),
			);
			const inbox = await connect(url, id);
			try {
				await waitFor(() => inbox.frames.some((frame) => frame["t"] === "reasks"));
				const frame = inbox.frames.find((entry) => entry["t"] === "reasks");
				const requests = frame?.["requests"] as Array<Record<string, unknown>>;
				assert.equal(requests[0]?.["method"], "panel");
				assert.equal(requests[0]?.["state"], "timedOut");
			} finally {
				inbox.close();
			}
		} finally {
			await server.close();
			await hub.shutdown();
		}
	});

	it("orders a direct panel alongside a Pi dialog and routes each answer to its owner", async () => {
		const paths = await fixtureRoot("pixip-direct-order-", { logName: "rpc.jsonl" });
		const piDialog = [
			{ type: "extension_ui_request", id: "pi-select", method: "select", title: "Pi dialog", options: ["A", "B"] },
		];
		const { hub, server, id, url, token } = await boot(paths, { FAKE_PI_ON_PROMPT: JSON.stringify(piDialog) });
		const inbox = await connect(url, id);
		try {
			await waitFor(() => inbox.frames.some((frame) => frame["t"] === "snapshot"));
			const responsePromise = postPanel(url, token, { title: "Direct first" });
			await waitFor(() => uiRequests(inbox).length === 1);
			const directId = String(uiRequests(inbox)[0]?.["id"] ?? "");

			inbox.send({ t: "prompt", text: "go" });
			await waitFor(() => uiRequests(inbox, "select").length === 1);
			const order = inbox.frames
				.filter((frame) => frame["t"] === "event")
				.map((frame) => frame["ev"] as Record<string, unknown>)
				.filter((event) => event?.["type"] === "extension_ui_request")
				.map((event) => String(event?.["method"] ?? ""));
			assert.deepEqual(order.slice(0, 2), ["panel", "select"]);

			inbox.send({ t: "ui", id: "pi-select", value: "A" });
			await waitFor(async () =>
				(await loggedResponses(paths)).some((record) => record["id"] === "pi-select" && record["value"] === "A"),
			);
			assert.equal(
				(await loggedResponses(paths)).some((record) => record["id"] === directId),
				false,
			);
			let resolved = false;
			void responsePromise.then(() => {
				resolved = true;
			});
			await new Promise((resolve) => setTimeout(resolve, 50));
			assert.equal(resolved, false, "answering the Pi dialog leaves the direct panel pending");

			inbox.send({ t: "ui", id: directId, value: "direct-value" });
			const response = await responsePromise;
			assert.deepEqual(await response.json(), { value: "direct-value" });
			assert.equal(
				(await loggedResponses(paths)).some((record) => record["id"] === directId),
				false,
			);
		} finally {
			inbox.close();
			await server.close();
			await hub.shutdown();
		}
	});

	it("withdraws and retires the token on stop, and reattach starts clean", async () => {
		const paths = await fixtureRoot("pixip-direct-stop-", { logName: "rpc.jsonl" });
		const { hub, server, id, url, token } = await boot(paths);
		const inbox = await connect(url, id);
		try {
			await waitFor(() => inbox.frames.some((frame) => frame["t"] === "snapshot"));
			const responsePromise = postPanel(url, token, { title: "Stop me" });
			await waitFor(() => uiRequests(inbox).length === 1);
			const directId = String(uiRequests(inbox)[0]?.["id"] ?? "");

			await hub.stop(id);
			const response = await responsePromise;
			assert.deepEqual(await response.json(), { cancelled: true });
			await waitFor(() => widthdrawIds(inbox).includes(directId));
			const retired = await postPanel(url, token, { title: "Too late" });
			assert.equal(retired.status, 409);
		} finally {
			inbox.close();
		}
		try {
			const reattached = await hub.attach(id);
			const next = await connect(url, reattached.id);
			try {
				await waitFor(() => next.frames.some((frame) => frame["t"] === "snapshot"));
				await new Promise((resolve) => setTimeout(resolve, 100));
				assert.equal(uiRequests(next).length, 0);
			} finally {
				next.close();
			}
			assert.notEqual(await latestToken(paths), token, "each spawn gets a fresh capability token");
		} finally {
			await server.close();
			await hub.shutdown();
		}
	});

	it("settles held direct waiters on hub shutdown", async () => {
		const paths = await fixtureRoot("pixip-direct-shutdown-", { logName: "rpc.jsonl" });
		const { hub, server, id, url, token } = await boot(paths);
		const inbox = await connect(url, id);
		try {
			await waitFor(() => inbox.frames.some((frame) => frame["t"] === "snapshot"));
			const responsePromise = postPanel(url, token, { title: "Shutdown" });
			await waitFor(() => uiRequests(inbox).length === 1);
			const directId = String(uiRequests(inbox)[0]?.["id"] ?? "");
			await hub.shutdown();
			const response = await responsePromise;
			assert.equal(response.status, 200);
			assert.deepEqual(await response.json(), { cancelled: true });
			await waitFor(() => widthdrawIds(inbox).includes(directId));
		} finally {
			inbox.close();
			await server.close();
		}
	});

	it("ignores a persisted direct live record after restart but keeps a timed-out one", async () => {
		const live: PendingUiRecord = {
			id: "direct-live",
			method: "panel",
			state: "live",
			origin: "direct",
			sessionId: "pi-1",
			logicalId: "logical-1",
			cwd: "/tmp/project",
			request: { type: "extension_ui_request", id: "direct-live", method: "panel", payload: { title: "Gone" } },
			raw: '{"type":"extension_ui_request","id":"direct-live","method":"panel","payload":{"title":"Gone"}}',
			startedAt: "2026-11-22T00:00:00.000Z",
		};
		const timedOut: PendingUiRecord = {
			...live,
			id: "direct-timeout",
			state: "timedOut",
			timedOutAt: "2026-11-22T00:01:00.000Z",
			timeoutMs: 60_000,
			attached: false,
		};
		const piLive: PendingUiRecord = { ...live, id: "pi-live", origin: "pi" };
		assert.deepEqual(
			recoverablePendingReasks([live, timedOut, piLive]).map((record) => record.id),
			["direct-timeout", "pi-live"],
		);

		const paths = await fixtureRoot("pixip-direct-restart-", { logName: "rpc.jsonl" });
		const first = await boot(paths);
		const logicalId = first.logicalId;
		await first.server.close();
		await first.hub.shutdown();
		await mkdir(join(paths.dataDir, "pending-ui"), { recursive: true });
		const writes = new Map<string, Promise<void>>();
		await addPendingReask(writes, paths.dataDir, logicalId, live);
		await addPendingReask(writes, paths.dataDir, logicalId, timedOut);

		const hub = hubFor(paths, { pendingUiGraceMs: 1000, reaskReplyMs: 1000 });
		const server = await startServer({
			host: "127.0.0.1",
			port: 0,
			hub,
			clientDir: paths.clientDir,
			log: () => {},
		});
		try {
			const info = await hub.attach(logicalId);
			const inbox = await connect(server.url, info.id);
			try {
				await waitFor(() => inbox.frames.some((frame) => frame["t"] === "snapshot"));
				await waitFor(() => inbox.frames.some((frame) => frame["t"] === "reasks"));
				const reaskIds = inbox.frames
					.filter((frame) => frame["t"] === "reasks")
					.flatMap((frame) => (frame["requests"] as Array<Record<string, unknown>>) ?? [])
					.map((request) => String(request["id"] ?? ""));
				assert.deepEqual(reaskIds, ["direct-timeout"]);
				assert.equal(uiRequests(inbox).length, 0);
			} finally {
				inbox.close();
			}
		} finally {
			await server.close();
			await hub.shutdown();
		}
	});

	it("withdraws a direct panel from other tabs and ignores late answers", async () => {
		const paths = await fixtureRoot("pixip-direct-multi-tab-", { logName: "rpc.jsonl" });
		const { hub, server, id, logicalId, url, token } = await boot(paths);
		const first = await connect(url, id);
		const second = await connect(url, id);
		try {
			await waitFor(() => first.frames.some((frame) => frame["t"] === "snapshot"));
			const responsePromise = postPanel(url, token, { title: "Multi tab" });
			await waitFor(() => uiRequests(first).length === 1);
			const directId = String(uiRequests(first)[0]?.["id"] ?? "");
			await waitFor(() => uiRequests(second).length === 1);

			first.send({ t: "ui", id: directId, value: "first" });
			const response = await responsePromise;
			assert.deepEqual(await response.json(), { value: "first" });
			await waitFor(() => widthdrawIds(second).includes(directId));
			const withdrawsBefore = widthdrawIds(second).filter((entry) => entry === directId).length;

			second.send({ t: "ui", id: directId, value: "late" });
			await new Promise((resolve) => setTimeout(resolve, 100));
			assert.equal(
				(await loggedResponses(paths)).some((entry) => entry["id"] === directId),
				false,
			);
			assert.equal(widthdrawIds(second).filter((entry) => entry === directId).length, withdrawsBefore);
			assert.equal((await readRecords(paths, logicalId)).length, 0);
		} finally {
			first.close();
			second.close();
			await server.close();
			await hub.shutdown();
		}
	});
});
