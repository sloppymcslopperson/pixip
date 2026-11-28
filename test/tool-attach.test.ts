import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import WebSocket from "ws";

import type { Hub } from "../src/hub.ts";
import type { SessionInfo } from "../src/wire.ts";
import { startServer, type RunningServer } from "../src/server.ts";
import { cleanupRoots, fixtureRoot, hubFor, sessionFile, waitFor, type TestPaths } from "./helpers/harness.ts";

const SESSION_ID = "01a1fb3f-aaaa-7664-b952-f6673a2c7a8c";
const CALL_ID = "call-bash-1";

const START = {
	type: "tool_execution_start",
	toolCallId: CALL_ID,
	toolName: "bash",
	args: { command: "npm run check" },
};

const END = {
	type: "tool_execution_end",
	toolCallId: CALL_ID,
	toolName: "bash",
	isError: false,
	result: { content: [{ type: "text", text: "all green" }] },
};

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
			// a malformed frame fails the assertions below anyway
		}
	});
	await new Promise<void>((resolve, reject) => {
		ws.once("open", () => resolve());
		ws.once("error", reject);
	});
	return { frames, send: (frame) => ws.send(JSON.stringify(frame)), close: () => ws.close() };
}

/** Raw `event` payloads of one Pi record type, in arrival order. */
function events(inbox: Inbox, type: string): Array<Record<string, unknown>> {
	return inbox.frames
		.filter((frame) => frame["t"] === "event")
		.map((frame) => frame["ev"] as Record<string, unknown>)
		.filter((event) => event?.["type"] === type);
}

function toolEvents(inbox: Inbox, type: string, callId = CALL_ID): Array<Record<string, unknown>> {
	return events(inbox, type).filter((event) => event["toolCallId"] === callId);
}

/** Feed one Pi record through the hub's normal record path (as `rpc.ts` does). */
function feed(hub: Hub, info: SessionInfo, record: Record<string, unknown>): void {
	(hub as unknown as { onRecord: (info: SessionInfo, raw: string, record: unknown) => void }).onRecord(
		info,
		JSON.stringify(record),
		record,
	);
}

after(async () => {
	await cleanupRoots();
});

describe("running tool replay on attach", () => {
	it("replays the unresolved start once, then updates the same card with the end", async () => {
		const paths = await fixtureRoot("pixip-tool-attach-", { logName: "rpc.jsonl" });
		await sessionFile(paths, []);
		// The fake child enters a tool on the prompt and never ends it, so the
		// second client attaches while the call is genuinely still running.
		const { hub, server } = await boot(paths, { FAKE_PI_ON_PROMPT: JSON.stringify([START]) });
		const first = await connect(`${server.url}ws?session=${SESSION_ID}`);
		try {
			await waitFor(() => first.frames.some((frame) => frame["t"] === "snapshot"));
			first.send({ t: "prompt", text: "run the tests" });
			await waitFor(() => toolEvents(first, "tool_execution_start").length === 1);

			const info = await hub.attach(SESSION_ID);
			assert.equal(hub.toolFrames(info.id).length, 1, "the unresolved start is cached for the attach path");

			const late = await connect(`${server.url}ws?session=${SESSION_ID}`);
			try {
				await waitFor(() => late.frames.some((frame) => frame["t"] === "snapshot"));
				await waitFor(() => toolEvents(late, "tool_execution_start").length === 1);

				// Exactly one card for the call, replayed after the snapshot that repaints
				// the transcript, so the first paint shows the running tool.
				const snapshotAt = late.frames.findIndex((frame) => frame["t"] === "snapshot");
				const startAt = late.frames.findIndex(
					(frame) =>
						frame["t"] === "event" && (frame["ev"] as Record<string, unknown>)?.["type"] === "tool_execution_start",
				);
				assert.ok(snapshotAt >= 0 && startAt > snapshotAt, "the start replays after the snapshot");
				assert.equal(toolEvents(late, "tool_execution_start").length, 1, "no duplicate start card");
				assert.deepEqual(toolEvents(late, "tool_execution_start")[0], START, "the frame stays verbatim");

				// The end arrives while both sockets are attached: it is not dropped and
				// targets the replayed card instead of adding a second one.
				feed(hub, info, END);
				await waitFor(() => toolEvents(late, "tool_execution_end").length === 1);
				assert.equal(toolEvents(late, "tool_execution_start").length, 1, "still one card after the end");
				assert.deepEqual(toolEvents(late, "tool_execution_end")[0], END);
				assert.equal(toolEvents(first, "tool_execution_end").length, 1, "the live socket still gets its end");
				assert.deepEqual(hub.toolFrames(info.id), [], "an ended call is no longer replayed");
			} finally {
				late.close();
			}
		} finally {
			first.close();
			await server.close();
			await hub.shutdown();
		}
	});

	it("keeps one frame per running call and clears them when the run settles", async () => {
		const paths = await fixtureRoot("pixip-tool-state-", { logName: "rpc.jsonl" });
		await sessionFile(paths, []);
		const { hub, server } = await boot(paths);
		try {
			const info = await hub.attach(SESSION_ID);
			const second = { type: "tool_execution_start", toolCallId: "call-read-1", toolName: "read", args: { path: "a" } };
			feed(hub, info, START);
			feed(hub, info, second);

			// Concurrent tools replay in start order, one frame each.
			assert.deepEqual(
				hub.toolFrames(info.id).map((frame) => (JSON.parse(frame) as { ev: { toolCallId: string } }).ev.toolCallId),
				[CALL_ID, "call-read-1"],
			);

			feed(hub, info, END);
			assert.deepEqual(
				hub.toolFrames(info.id).map((frame) => (JSON.parse(frame) as { ev: { toolCallId: string } }).ev.toolCallId),
				["call-read-1"],
			);

			// A settled run cannot have a live tool: no phantom card on an idle session.
			feed(hub, info, { type: "agent_settled" });
			assert.deepEqual(hub.toolFrames(info.id), []);

			// A fresh run also drops a start left over from an aborted turn.
			feed(hub, info, START);
			assert.equal(hub.toolFrames(info.id).length, 1);
			feed(hub, info, { type: "agent_start" });
			assert.deepEqual(hub.toolFrames(info.id), []);

			await hub.stop(info.id);
			assert.deepEqual(hub.toolFrames(info.id), [], "a stopped session replays nothing");
		} finally {
			await server.close();
			await hub.shutdown();
		}
	});
});
