import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import WebSocket from "ws";

import type { Hub } from "../src/hub.ts";
import { startServer, type RunningServer } from "../src/server.ts";
import { HOST_FIXTURE, cleanupRoots, fixtureRoot, hubFor, spawns, waitFor, type TestPaths } from "./helpers/harness.ts";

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
			// assertions would fail on a broken frame anyway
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

async function boot(
	paths: TestPaths,
	events: unknown[],
	viaHost = true,
	name: string | null = "host session",
): Promise<{ hub: Hub; server: RunningServer; id: string; url: string }> {
	const hub = hubFor(paths, {
		...(viaHost ? { piHostBin: HOST_FIXTURE } : {}),
		pendingUiGraceMs: 1000,
		env: { FAKE_HOST_LOG: paths.logPath, FAKE_HOST_ON_PROMPT: JSON.stringify(events) },
	});
	const server = await startServer({
		host: "127.0.0.1",
		port: 0,
		hub,
		clientDir: paths.clientDir,
		log: () => {},
	});
	const created = await hub.create(paths.dir, name ?? undefined);
	return { hub, server, id: created.id, url: server.url };
}

const events = (inbox: Inbox) =>
	inbox.frames
		.filter((frame) => frame["t"] === "event")
		.map((frame) => frame["ev"] as Record<string, unknown> | undefined)
		.filter((event): event is Record<string, unknown> => event !== undefined);

async function latestToken(paths: TestPaths): Promise<string> {
	await waitFor(async () =>
		(await spawns(paths)).some(
			(record) => record["type"] === "spawn" && typeof record["pixipSessionToken"] === "string",
		),
	);
	const records = (await spawns(paths)).filter(
		(record) => record["type"] === "spawn" && typeof record["pixipSessionToken"] === "string",
	);
	return String(records.at(-1)?.["pixipSessionToken"] ?? "");
}

function postPanel(url: string, token: string, payload: unknown): Promise<Response> {
	return fetch(new URL("api/extension/ui", url), {
		method: "POST",
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
		body: JSON.stringify({ method: "panel", payload }),
	});
}

after(async () => {
	await cleanupRoots();
});

describe("pixip-pi-host backend", () => {
	it("consumes hello, forwards events, and serves a direct panel over HTTP with replay and one answer", async () => {
		const paths = await fixtureRoot("pixip-host-", { logName: "host.jsonl" });
		const { hub, server, id, url } = await boot(paths, [
			{ type: "agent_start" },
			{ type: "message_start", message: { role: "user", content: "go" } },
		]);
		const first = await connect(url, id);
		let answer: Promise<Response> | undefined;
		try {
			await waitFor(() => first.frames.some((frame) => frame["t"] === "snapshot"));
			// The host handshake is not transcript data.
			assert.equal(
				events(first).some((event) => event.type === "hello"),
				false,
			);
			const spawn = (await spawns(paths)).find((record) => record["type"] === "spawn");
			const args = spawn?.["args"] as string[];
			assert.deepEqual(args.slice(0, 3), ["--mode", "rpc", "--session-dir"]);

			first.send({ t: "prompt", text: "go" });
			await waitFor(() => events(first).some((event) => event.type === "agent_start"));

			const token = await latestToken(paths);
			const payload = { title: "Review changes", mode: "inline" };
			answer = postPanel(url, token, payload);
			await waitFor(() => events(first).some((event) => event.method === "panel"));
			const opened = events(first).find((event) => event.method === "panel");
			const panelId = String(opened?.["id"] ?? "");
			assert.match(panelId, /^direct-/);
			assert.deepEqual(opened?.["payload"], payload);

			first.close();
			const second = await connect(url, id);
			try {
				await waitFor(() => events(second).some((event) => event.method === "panel"));
				const replay = events(second).find((event) => event.method === "panel");
				assert.equal(replay?.["id"], panelId);
				assert.deepEqual(replay?.["payload"], payload);
				second.send({ t: "ui", id: panelId, value: '{"action":"ok"}' });
				const response = await answer;
				assert.equal(response.status, 200);
				assert.deepEqual(await response.json(), { value: '{"action":"ok"}' });
				await new Promise((resolve) => setTimeout(resolve, 50));
				assert.equal(
					(await spawns(paths)).some(
						(record) => record["type"] === "extension_ui_response" && record["id"] === panelId,
					),
					false,
					"direct panel answers never go to the Pi child",
				);
			} finally {
				second.close();
			}

			const third = await connect(url, id);
			try {
				await waitFor(() => third.frames.some((frame) => frame["t"] === "footer"));
				await new Promise((resolve) => setTimeout(resolve, 100));
				assert.equal(
					events(third).some((event) => event.method === "panel"),
					false,
				);
			} finally {
				third.close();
			}

			await hub.stop(id);
			await waitFor(async () => (await hub.list()).find((info) => info.id === id)?.state === "stopped");
		} finally {
			first.close();
			void answer?.catch(() => undefined);
			await server.close();
			await hub.shutdown();
		}
	});

	it("serves a direct panel with a stock RPC child that has no panel method", async () => {
		const paths = await fixtureRoot("pixip-stock-panel-", { logName: "rpc.jsonl" });
		const { hub, server, id, url } = await boot(paths, [], false);
		const first = await connect(url, id);
		let answer: Promise<Response> | undefined;
		try {
			await waitFor(() => first.frames.some((frame) => frame["t"] === "snapshot"));
			const token = await latestToken(paths);
			const payload = { title: "Stock child panel", mode: "a2ui", messages: [] };
			answer = postPanel(url, token, payload);
			await waitFor(() => events(first).some((event) => event.method === "panel"));
			const opened = events(first).find((event) => event.method === "panel");
			const panelId = String(opened?.["id"] ?? "");
			assert.match(panelId, /^direct-/);
			assert.deepEqual(opened?.["payload"], payload);

			first.close();
			const second = await connect(url, id);
			try {
				await waitFor(() => events(second).some((event) => event.method === "panel"));
				const replay = events(second).find((event) => event.method === "panel");
				assert.equal(replay?.["id"], panelId);
				assert.deepEqual(replay?.["payload"], payload);
				second.send({ t: "ui", id: panelId, value: { action: "stock-ok" } });
				const response = await answer;
				assert.equal(response.status, 200);
				assert.deepEqual(await response.json(), { value: { action: "stock-ok" } });
				await new Promise((resolve) => setTimeout(resolve, 50));
				assert.equal(
					(await spawns(paths)).some(
						(record) => record["type"] === "extension_ui_response" && record["id"] === panelId,
					),
					false,
					"stock Pi never receives a synthetic panel response",
				);
			} finally {
				second.close();
			}
		} finally {
			first.close();
			void answer?.catch(() => undefined);
			await server.close();
			await hub.shutdown();
		}
	});

	it("labels sessions through the host print path, not the legacy --pi child", async () => {
		const paths = await fixtureRoot("pixip-host-title-", { logName: "host.jsonl" });
		const { hub, server, id, url } = await boot(
			paths,
			[{ type: "message_start", message: { role: "user", content: "Fix the login bug" } }],
			true,
			null,
		);
		const inbox = await connect(url, id);
		try {
			await waitFor(() => inbox.frames.some((frame) => frame["t"] === "snapshot"));
			inbox.send({ t: "prompt", text: "Fix the login bug" });
			await waitFor(async () => (await spawns(paths)).some((record) => record["type"] === "title"));
			const title = (await spawns(paths)).find((record) => record["type"] === "title");
			const args = title?.["args"] as string[];
			assert.equal(args[0], "--print");
			assert.ok(args.includes("--no-session"));
			assert.ok(args.includes("--no-extensions"));
			assert.ok(args.includes("--thinking"));
			assert.ok(args.includes("--model"));
			assert.ok(args.includes("fake/fake-model"));
			assert.equal(title?.["model"], "fake/fake-model");
			await waitFor(async () =>
				(await hub.list()).some((info) => info.id === id && info.name === "Host session label"),
			);
		} finally {
			inbox.close();
			await server.close();
			await hub.shutdown();
		}
	});
});
