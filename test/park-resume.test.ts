import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import WebSocket from "ws";

import type { Hub } from "../src/hub.ts";
import { startServer, type RunningServer } from "../src/server.ts";
import { cleanupRoots, fixtureRoot, hubFor, spawns, waitFor, type TestPaths } from "./helpers/harness.ts";

const SESSION_ID = "01a1fb3f-aaaa-7664-b952-f6673a2c7a8c";
const NEXT_ID = "01a1fb3f-bbbb-7664-b952-f6673a2c7a8c";

interface EntryMessage {
	type: "message";
	id: string;
	parentId: string | null;
	timestamp: string;
	message: { role: string; timestamp: number; content: Array<{ type: string; text: string }> };
}

function entry(id: string, role: string, timestamp: number): EntryMessage {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: "2026-11-21T00:00:01.000Z",
		message: { role, timestamp, content: [{ type: "text", text: id }] },
	};
}

function messageEnd(timestamp: number, text = "late") {
	return { type: "message_end", message: { role: "assistant", timestamp, content: [{ type: "text", text }] } };
}

async function writeSession(paths: TestPaths, entries: EntryMessage[]): Promise<void> {
	const path = join(paths.sessionsDir, `2026-11-21T00-00-00-000Z_${SESSION_ID}.jsonl`);
	const header = JSON.stringify({
		type: "session",
		version: 3,
		id: SESSION_ID,
		cwd: paths.dir,
		timestamp: "2026-11-21T00:00:00.000Z",
	});
	await writeFile(path, [header, ...entries.map((item) => JSON.stringify(item))].join("\n") + "\n");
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
			// assertions below fail on a broken frame anyway
		}
	});
	await new Promise<void>((resolve, reject) => {
		ws.once("open", () => resolve());
		ws.once("error", reject);
	});
	return { frames, send: (frame) => ws.send(JSON.stringify(frame)), close: () => ws.close() };
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

after(async () => {
	await cleanupRoots();
});

describe("park / resume", () => {
	it("stays attached, sends no session frames while parked, then resumes with a cursor", async () => {
		const paths = await fixtureRoot("pixip-park-", { logName: "rpc.jsonl" });
		const entries = [entry("e1", "user", 101), entry("e2", "assistant", 102)];
		await writeSession(paths, entries);
		const { hub, server } = await boot(paths, {
			FAKE_PI_ENTRIES: JSON.stringify(entries),
			FAKE_PI_LEAF: "e2",
			// Real Pi starts the turn before any delta; the fixture needs to say so or
			// the hub cannot know the session is yellow when the park lands.
			FAKE_PI_ON_PROMPT: JSON.stringify([{ type: "agent_start" }]),
			FAKE_PI_SETTLE: JSON.stringify([messageEnd(444)]),
			FAKE_PI_SETTLE_DELAY_MS: "150",
		});
		const inbox = await connect(`${server.url}ws?session=${SESSION_ID}`);
		try {
			await waitFor(() => inbox.frames.some((frame) => frame["t"] === "footer"));
			const spawnsBefore = (await spawns(paths)).filter((record) => record["type"] === "spawn").length;

			inbox.send({ t: "prompt", text: "go" });
			inbox.send({ t: "park" });
			await delay(400);
			const parkedAt = inbox.frames.length;
			assert.equal(
				inbox.frames.some(
					(frame) => frame["t"] === "event" && (frame["ev"] as { type?: string })?.type === "message_end",
				),
				false,
			);

			// A command on a parked socket never reaches the child.
			inbox.send({ t: "copy" });
			await waitFor(() => inbox.frames.some((frame) => frame["t"] === "error"));
			assert.match(String(inbox.frames.find((frame) => frame["t"] === "error")?.["message"]), /parked/);

			const beforeResume = inbox.frames.length;
			inbox.send({ t: "resume", since: "e1" });
			await waitFor(() =>
				inbox.frames.slice(beforeResume).some((frame) => frame["t"] === "snapshot" && frame["resume"] === true),
			);
			const resume = inbox.frames
				.slice(beforeResume)
				.find((frame) => frame["t"] === "snapshot" && frame["resume"] === true);
			const sent = (resume?.["entries"] as Array<{ id: string }>).map((item) => item.id);
			assert.deepEqual(sent, ["e2"]);
			// The pre-resume frames are the parked error only; no events or list frames.
			const parkedFrames = inbox.frames.slice(parkedAt, beforeResume).filter((frame) => frame["t"] !== "error");
			assert.deepEqual(parkedFrames, []);

			const spawnsAfter = (await spawns(paths)).filter((record) => record["type"] === "spawn").length;
			assert.equal(spawnsAfter, spawnsBefore, "resume reuses the attached child");
			assert.ok(inbox.frames.some((frame) => frame["t"] === "policy"));
			assert.ok(inbox.frames.some((frame) => frame["t"] === "commands"));
		} finally {
			inbox.close();
			await server.close();
			await hub.shutdown();
		}
	});

	it("keeps a green park subscribed so the client store can apply frames with no resume", async () => {
		const paths = await fixtureRoot("pixip-park-green-", { logName: "rpc.jsonl" });
		const entries = [entry("e1", "user", 101)];
		await writeSession(paths, entries);
		const { hub, server } = await boot(paths, {
			FAKE_PI_ENTRIES: JSON.stringify(entries),
			FAKE_PI_LEAF: "e1",
		});
		const inbox = await connect(`${server.url}ws?session=${SESSION_ID}`);
		try {
			await waitFor(() => inbox.frames.some((frame) => frame["t"] === "footer"));
			inbox.send({ t: "park" });
			await delay(50);

			// A green (idle) park keeps the session subscription: a status change
			// reaches the parked socket so its per-session store stays current.
			const before = inbox.frames.length;
			await hub.setName(SESSION_ID, "green parked", "manual");
			await waitFor(() => inbox.frames.slice(before).some((frame) => frame["t"] === "status" && frame["session"]));

			// No snapshot is needed to switch back: a cursorless resume is the wake
			// signal for a green park, and the server answers it with nothing because
			// the client already applied every frame. The socket accepts commands again.
			const wakeAt = inbox.frames.length;
			inbox.send({ t: "resume" });
			inbox.send({ t: "copy" });
			await delay(80);
			const afterWake = inbox.frames.slice(wakeAt);
			assert.equal(
				afterWake.some((frame) => frame["t"] === "snapshot"),
				false,
				"a green wake requests no snapshot",
			);
			assert.equal(
				afterWake.some((frame) => frame["t"] === "error" && /parked/.test(String(frame["message"]))),
				false,
				"the woken socket accepts commands again",
			);
		} finally {
			inbox.close();
			await server.close();
			await hub.shutdown();
		}
	});

	it("mutes a green park as soon as the session leaves idle", async () => {
		const paths = await fixtureRoot("pixip-park-mute-", { logName: "rpc.jsonl" });
		const entries = [entry("e1", "user", 101)];
		await writeSession(paths, entries);
		const { hub, server } = await boot(paths, {
			FAKE_PI_ENTRIES: JSON.stringify(entries),
			FAKE_PI_LEAF: "e1",
			FAKE_PI_ON_PROMPT: JSON.stringify([{ type: "agent_start" }]),
			FAKE_PI_SETTLE: JSON.stringify([messageEnd(555)]),
			FAKE_PI_SETTLE_DELAY_MS: "300",
		});
		const inbox = await connect(`${server.url}ws?session=${SESSION_ID}`);
		try {
			await waitFor(() => inbox.frames.some((frame) => frame["t"] === "footer"));
			inbox.send({ t: "park" });
			await delay(50);

			// This tab is parked, but another client can still prompt the session.
			// The busy status is the last frame the parked socket gets, then the
			// streaming turn stays off the parked phone.
			await hub.prompt(SESSION_ID, "go");
			await waitFor(() =>
				inbox.frames.some(
					(frame) => frame["t"] === "status" && (frame["session"] as { state?: string })?.state === "busy",
				),
			);
			await delay(450);
			assert.equal(
				inbox.frames.some(
					(frame) =>
						frame["t"] === "event" &&
						(frame["ev"] as { type?: string })?.type === "message_end" &&
						String(
							(frame["ev"] as { message?: { content?: Array<{ text?: string }> } })?.message?.content?.[0]?.text,
						) === "late",
				),
				false,
				"a streamed turn never reaches a parked socket",
			);
		} finally {
			inbox.close();
			await server.close();
			await hub.shutdown();
		}
	});

	it("replays the hub-owned queue on resume so a drain while parked cannot leave stale chips", async () => {
		const paths = await fixtureRoot("pixip-park-queue-", { logName: "rpc.jsonl" });
		const entries = [entry("e1", "user", 101)];
		await writeSession(paths, entries);
		const { hub, server } = await boot(paths, {
			FAKE_PI_ENTRIES: JSON.stringify(entries),
			FAKE_PI_LEAF: "e1",
		});
		const inbox = await connect(`${server.url}ws?session=${SESSION_ID}`);
		const queueFrame = async () =>
			JSON.parse((await hub.queueFrames(SESSION_ID))[0] ?? "{}") as {
				t?: string;
				steering?: string[];
				followUp?: string[];
			};
		try {
			await waitFor(() => inbox.frames.some((frame) => frame["t"] === "footer"));
			assert.deepEqual((await queueFrame()).steering, [], "an empty queue is replayed on attach too");

			inbox.send({ t: "steer", text: "change direction" });
			await waitFor(() =>
				inbox.frames.some(
					(frame) =>
						frame["t"] === "event" &&
						(frame["ev"] as { type?: string; steering?: string[] })?.type === "queue_update" &&
						(frame["ev"] as { steering?: string[] })?.steering?.[0] === "change direction",
				),
			);
			inbox.send({ t: "park" });
			await delay(50);

			// Parked means no subscriber sees Pi's queue_update; the hub cache must
			// already hold the latest complete queue.
			assert.deepEqual((await queueFrame()).steering, ["change direction"]);
			const cleared = await hub.clearQueue(SESSION_ID);
			assert.deepEqual(cleared.steering, ["change direction"]);
			assert.deepEqual((await queueFrame()).steering, [], "clear_queue empties the hub cache");

			inbox.send({ t: "resume" });
			await delay(50);
			// A green park already applied the clear broadcast while the socket stayed
			// subscribed; the frame may land just before or just after the wake, so
			// assert the latest complete queue rather than a delivery-order race.
			const states = inbox.frames.filter((frame) => frame["t"] === "queue_state");
			assert.ok(states.length > 0, "the parked tab saw the hub-owned queue state");
			const resumed = states.at(-1);
			assert.deepEqual(resumed?.["steering"], []);
			assert.deepEqual(resumed?.["followUp"], []);
		} finally {
			inbox.close();
			await server.close();
			await hub.shutdown();
		}
	});

	it("tells a parked socket when another tab rekeys the session", async () => {
		const paths = await fixtureRoot("pixip-park-rekey-", { logName: "rpc.jsonl" });
		const entries = [entry("e1", "user", 101)];
		await writeSession(paths, entries);
		const { hub, server } = await boot(paths, {
			FAKE_PI_ENTRIES: JSON.stringify(entries),
			FAKE_PI_LEAF: "e1",
			FAKE_PI_NEW_SESSION_ID_AFTER: NEXT_ID,
		});
		const inbox = await connect(`${server.url}ws?session=${SESSION_ID}`);
		try {
			await waitFor(() => inbox.frames.some((frame) => frame["t"] === "footer"));
			inbox.send({ t: "park" });
			await delay(50);
			await hub.newSession(SESSION_ID);
			await waitFor(() => inbox.frames.some((frame) => frame["t"] === "opened"));
			const opened = inbox.frames.find((frame) => frame["t"] === "opened");
			assert.equal(opened?.["rekey"], true);
			assert.equal((opened?.["session"] as { id?: string })?.id, NEXT_ID);
		} finally {
			inbox.close();
			await server.close();
			await hub.shutdown();
		}
	});
});
