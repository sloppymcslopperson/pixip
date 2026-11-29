import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import WebSocket from "ws";

import type { Hub } from "../src/hub.ts";
import { startServer, type RunningServer } from "../src/server.ts";
import { cleanupRoots, fixtureRoot, hubFor, waitFor, type TestPaths } from "./helpers/harness.ts";

const SESSION_ID = "01a1fb3f-aaaa-7664-b952-f6673a2c7a8c";

async function writeSession(paths: TestPaths): Promise<void> {
	const path = join(paths.sessionsDir, `2026-11-21T00-00-00-000Z_${SESSION_ID}.jsonl`);
	const header = JSON.stringify({
		type: "session",
		version: 3,
		id: SESSION_ID,
		cwd: paths.dir,
		timestamp: "2026-11-21T00:00:00.000Z",
	});
	const entry = JSON.stringify({
		type: "message",
		id: "e1",
		parentId: null,
		timestamp: "2026-11-21T00:00:01.000Z",
		message: { role: "user", timestamp: 101, content: [{ type: "text", text: "e1" }] },
	});
	await writeFile(path, `${header}\n${entry}\n`);
}

async function boot(paths: TestPaths, env: Record<string, string> = {}): Promise<{ hub: Hub; server: RunningServer }> {
	const hub = hubFor(paths, { log: () => {} }, { FAKE_PI_SESSION_ID: SESSION_ID, ...env });
	const server = await startServer({
		host: "127.0.0.1",
		port: 0,
		hub,
		clientDir: paths.clientDir,
		log: () => {},
	});
	return { hub, server };
}

interface Inbox {
	frames: Array<Record<string, unknown>>;
	send: (frame: Record<string, unknown>) => void;
	close: () => void;
}

async function connect(url: string): Promise<Inbox> {
	const ws = new WebSocket(url);
	const frames: Array<Record<string, unknown>> = [];
	ws.on("message", (raw) => {
		try {
			frames.push(JSON.parse(String(raw)) as Record<string, unknown>);
		} catch {
			// assertions fail on a broken frame anyway
		}
	});
	await new Promise<void>((resolve, reject) => {
		ws.once("open", () => resolve());
		ws.once("error", reject);
	});
	return { frames, send: (frame) => ws.send(JSON.stringify(frame)), close: () => ws.close() };
}

const pending = (frames: Array<Record<string, unknown>>) => frames.filter((frame) => frame["t"] === "pending_input");

after(async () => {
	await cleanupRoots();
});

describe("pending input convergence", () => {
	it("broadcasts an accepted prompt to another tab and retires it on Pi's echo", async () => {
		const paths = await fixtureRoot("pixip-pending-echo-", { logName: "rpc.jsonl" });
		await writeSession(paths);
		const { hub, server } = await boot(paths, {
			FAKE_PI_ON_PROMPT: JSON.stringify([
				{ type: "message_start", message: { role: "user", content: [{ type: "text", text: "hello both" }] } },
			]),
			FAKE_PI_SETTLE: JSON.stringify([{ type: "agent_settled" }]),
		});
		const a = await connect(`${server.url}ws?session=${SESSION_ID}`);
		let b: Inbox | undefined;
		try {
			await waitFor(() => a.frames.some((frame) => frame["t"] === "footer"));
			b = await connect(`${server.url}ws?session=${SESSION_ID}`);
			await waitFor(() => Boolean(b && (b?.frames ?? []).some((frame) => frame["t"] === "footer")));

			a.send({ t: "prompt", text: "hello both", requestId: "req-1" });
			await waitFor(() => pending(b?.frames ?? []).some((frame) => frame["op"] === "add" && frame["id"] === "req-1"));

			const add = pending(b?.frames ?? []).find((frame) => frame["op"] === "add" && frame["id"] === "req-1");
			assert.equal(add?.["text"], "hello both");
			assert.equal(add?.["kind"], "prompt");
			assert.equal(typeof add?.["session"], "string");
			assert.ok(String(add?.["session"]).length > 0);

			await waitFor(() => pending(a.frames).some((frame) => frame["op"] === "remove" && frame["id"] === "req-1"));
			await waitFor(() =>
				pending(b?.frames ?? []).some((frame) => frame["op"] === "remove" && frame["id"] === "req-1"),
			);
			// Both sockets saw exactly one add and one remove for this request.
			for (const inbox of [a, b].filter((item): item is Inbox => Boolean(item))) {
				const frames = pending(inbox.frames).filter(
					(frame) => frame["id"] === "req-1" && frame["t"] === "pending_input",
				);
				assert.deepEqual(
					frames.map((frame) => frame["op"]),
					["add", "remove"],
				);
			}
		} finally {
			a.close();
			b?.close();
			await server.close();
			await hub.shutdown();
		}
	});

	it("orders two identical steers and folds each into the queue chip", async () => {
		const paths = await fixtureRoot("pixip-pending-steer-", { logName: "rpc.jsonl" });
		await writeSession(paths);
		const { hub, server } = await boot(paths);
		const a = await connect(`${server.url}ws?session=${SESSION_ID}`);
		let b: Inbox | undefined;
		try {
			await waitFor(() => a.frames.some((frame) => frame["t"] === "footer"));
			b = await connect(`${server.url}ws?session=${SESSION_ID}`);
			await waitFor(() => Boolean(b && (b?.frames ?? []).some((frame) => frame["t"] === "footer")));

			a.send({ t: "steer", text: "same", requestId: "steer-1" });
			await waitFor(() => pending(b?.frames ?? []).some((frame) => frame["id"] === "steer-1" && frame["op"] === "add"));
			a.send({ t: "steer", text: "same", requestId: "steer-2" });
			await waitFor(() => pending(b?.frames ?? []).some((frame) => frame["id"] === "steer-2" && frame["op"] === "add"));

			const adds = pending(b?.frames ?? []).filter((frame) => frame["op"] === "add");
			assert.deepEqual(
				adds.map((frame) => frame["id"]),
				["steer-1", "steer-2"],
			);
			assert.ok(adds.every((frame) => frame["kind"] === "steer" && frame["text"] === "same"));
			// Pi reports the complete queue; the pending block becomes the chip.
			await waitFor(() =>
				pending(b?.frames ?? []).some((frame) => frame["id"] === "steer-1" && frame["op"] === "remove"),
			);
			assert.ok(
				(b?.frames ?? []).some(
					(frame) => frame["t"] === "event" && (frame["ev"] as { type?: string })?.type === "queue_update",
				),
			);
		} finally {
			a.close();
			b?.close();
			await server.close();
			await hub.shutdown();
		}
	});

	it("removes a rejected prompt from both tabs", async () => {
		const paths = await fixtureRoot("pixip-pending-reject-", { logName: "rpc.jsonl" });
		await writeSession(paths);
		const { hub, server } = await boot(paths, { FAKE_PI_PROMPT_RESPONSE_FAIL: "1" });
		const a = await connect(`${server.url}ws?session=${SESSION_ID}`);
		let b: Inbox | undefined;
		try {
			await waitFor(() => a.frames.some((frame) => frame["t"] === "footer"));
			b = await connect(`${server.url}ws?session=${SESSION_ID}`);
			await waitFor(() => Boolean(b && (b?.frames ?? []).some((frame) => frame["t"] === "footer")));
			a.send({ t: "prompt", text: "reject me", requestId: "bad-1" });
			await waitFor(() => pending(b?.frames ?? []).some((frame) => frame["op"] === "add" && frame["id"] === "bad-1"));
			await waitFor(() =>
				pending(b?.frames ?? []).some((frame) => frame["op"] === "remove" && frame["id"] === "bad-1"),
			);
			await waitFor(() => pending(a.frames).some((frame) => frame["op"] === "remove" && frame["id"] === "bad-1"));
		} finally {
			a.close();
			b?.close();
			await server.close();
			await hub.shutdown();
		}
	});

	it("replays a reset on reconnect and drops a delivered pending block", async () => {
		const paths = await fixtureRoot("pixip-pending-reset-", { logName: "rpc.jsonl" });
		await writeSession(paths);
		const { hub, server } = await boot(paths, { FAKE_PI_PROMPT_DELAY_MS: "150" });
		const a = await connect(`${server.url}ws?session=${SESSION_ID}`);
		let b: Inbox | undefined;
		try {
			await waitFor(() => a.frames.some((frame) => frame["t"] === "footer"));
			a.send({ t: "prompt", text: "still pending", requestId: "kept-1" });
			await waitFor(() => pending(a.frames).some((frame) => frame["op"] === "add" && frame["id"] === "kept-1"));

			// A fresh page attach (no cursor) must not replay an un-echoed prompt as a
			// stale block; a reconnect that already has the transcript does get the
			// reset so its cached list converges.
			const fresh = await connect(`${server.url}ws?session=${SESSION_ID}`);
			await waitFor(() => fresh.frames.some((frame) => frame["t"] === "footer"));
			assert.equal(
				fresh.frames.some((frame) => frame["t"] === "pending_input"),
				false,
				"a fresh attach does not replay a pending block",
			);
			fresh.close();

			b = await connect(`${server.url}ws?session=${SESSION_ID}&since=e1`);
			await waitFor(() => pending(b?.frames ?? []).some((frame) => frame["op"] === "reset"));
			const reset = pending(b?.frames ?? []).find((frame) => frame["op"] === "reset");
			const inputs = reset?.["inputs"] as Array<Record<string, unknown>>;
			assert.deepEqual(
				inputs.map((input) => input["id"]),
				["kept-1"],
			);

			// Deliver it, then reconnect again: the reset must be empty, so the new
			// tab cannot resurrect a block Pi already echoed.
			hub.dropPendingInput(SESSION_ID, "kept-1");
			await waitFor(() =>
				a.frames.some(
					(frame) => frame["t"] === "pending_input" && frame["op"] === "remove" && frame["id"] === "kept-1",
				),
			);
			b?.close();
			b = await connect(`${server.url}ws?session=${SESSION_ID}&since=e1`);
			await waitFor(() => pending(b?.frames ?? []).some((frame) => frame["op"] === "reset"));
			const next = pending(b?.frames ?? []).find((frame) => frame["op"] === "reset");
			assert.deepEqual(next?.["inputs"], []);
		} finally {
			a.close();
			b?.close();
			await server.close();
			await hub.shutdown();
		}
	});
});
