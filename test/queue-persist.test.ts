import assert from "node:assert/strict";
import { access, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import WebSocket from "ws";

import type { Hub } from "../src/hub.ts";
import { readStoredQueue, queueFile } from "../src/queueStore.ts";
import { startServer, type RunningServer } from "../src/server.ts";
import { cleanupRoots, fixtureRoot, hubFor, sessionFile, waitFor, type TestPaths } from "./helpers/harness.ts";

const SESSION_ID = "01a1fb3f-aaaa-7664-b952-f6673a2c7a8c";

after(cleanupRoots);

interface QueueFrame {
	t?: string;
	steering?: string[];
	followUp?: string[];
}

async function boot(paths: TestPaths): Promise<{ hub: Hub; id: string; logicalId: string }> {
	await sessionFile(paths, [], { id: SESSION_ID });
	const hub = hubFor(paths);
	const info = await hub.attach(SESSION_ID);
	return { hub, id: info.id, logicalId: info.logicalId as string };
}

async function queueFrame(hub: Hub, id: string): Promise<QueueFrame> {
	return JSON.parse((await hub.queueFrames(id))[0] ?? "{}") as QueueFrame;
}

async function exists(path: string): Promise<boolean> {
	try {
		await access(path);
		return true;
	} catch {
		return false;
	}
}

describe("persisted pending queue", () => {
	it("replaces the record with each complete queue and removes it on clear", async () => {
		const paths = await fixtureRoot("pixip-queue-store-");
		const { hub, id, logicalId } = await boot(paths);
		try {
			await hub.steer(id, "first direction");
			await waitFor(async () => (await queueFrame(hub, id)).steering?.length === 1);
			await hub.steer(id, "second direction");
			await waitFor(async () => (await queueFrame(hub, id)).steering?.length === 2);

			const file = queueFile(paths.dataDir, logicalId);
			await waitFor(() => exists(file));
			assert.deepEqual(await readStoredQueue(paths.dataDir, logicalId), {
				steering: ["first direction", "second direction"],
				followUp: [],
			});

			const cleared = await hub.clearQueue(id);
			assert.deepEqual(cleared.steering, ["first direction", "second direction"]);
			assert.deepEqual(await queueFrame(hub, id), { t: "queue_state", steering: [], followUp: [] });
			assert.equal(await exists(file), false, "clear removes the persisted record");
		} finally {
			await hub.shutdown();
		}
	});

	it("restores a hub restart's queue without sending or duplicating it", async () => {
		const paths = await fixtureRoot("pixip-queue-restart-");
		const first = await boot(paths);
		await first.hub.steer(first.id, "keep going");
		await first.hub.steer(first.id, "and check the tests");
		await waitFor(async () => (await queueFrame(first.hub, first.id)).steering?.length === 2);
		await first.hub.shutdown();

		// A fresh Hub over the same data dir has no in-memory queue: the replay has
		// to come from <data-dir>/queue, through the same queue_state frame.
		const second = hubFor(paths);
		const info = await second.attach(SESSION_ID);
		try {
			assert.deepEqual(await queueFrame(second, info.id), {
				t: "queue_state",
				steering: ["keep going", "and check the tests"],
				followUp: [],
			});
			// Replaying again must not append or duplicate the restored texts.
			assert.deepEqual((await queueFrame(second, info.id)).steering, ["keep going", "and check the tests"]);
			// The clear (X) path still returns the restored texts to the composer.
			assert.deepEqual(await second.clearQueue(info.id), {
				steering: ["keep going", "and check the tests"],
				followUp: [],
			});
			assert.deepEqual(await queueFrame(second, info.id), { t: "queue_state", steering: [], followUp: [] });
		} finally {
			await second.shutdown();
		}
	});

	it("keeps a restored queue across a respawn instead of dropping or doubling it", async () => {
		const paths = await fixtureRoot("pixip-queue-respawn-");
		const { hub, id, logicalId } = await boot(paths);
		try {
			await hub.steer(id, "survive the respawn");
			await waitFor(() => exists(queueFile(paths.dataDir, logicalId)));
			await waitFor(async () => (await queueFrame(hub, id)).steering?.length === 1);

			const replacement = await hub.respawnSession(id);
			assert.deepEqual(await queueFrame(hub, replacement.id), {
				t: "queue_state",
				steering: ["survive the respawn"],
				followUp: [],
			});
			assert.deepEqual((await queueFrame(hub, replacement.id)).steering, ["survive the respawn"]);
		} finally {
			await hub.shutdown();
		}
	});

	it("removes the record when the session is archived or deleted", async () => {
		for (const action of ["archive", "delete"] as const) {
			const paths = await fixtureRoot(`pixip-queue-${action}-`);
			const { hub, id, logicalId } = await boot(paths);
			try {
				await hub.steer(id, `do not restore after ${action}`);
				const file = queueFile(paths.dataDir, logicalId);
				await waitFor(() => exists(file));
				if (action === "archive") await hub.archive(id);
				else await hub.deleteSession(id);
				assert.equal(await exists(file), false, `${action} removes the persisted record`);
			} finally {
				await hub.shutdown();
			}
		}
	});

	it("replays a persisted queue on socket attach after a hub restart", async () => {
		const paths = await fixtureRoot("pixip-queue-attach-");
		const first = await boot(paths);
		await first.hub.steer(first.id, "sent before the restart");
		await waitFor(async () => (await queueFrame(first.hub, first.id)).steering?.length === 1);
		await first.hub.shutdown();

		const hub = hubFor(paths);
		let server: RunningServer | undefined;
		let ws: WebSocket | undefined;
		try {
			server = await startServer({ host: "127.0.0.1", port: 0, hub, clientDir: paths.clientDir, log: () => {} });
			const frames: Array<Record<string, unknown>> = [];
			ws = new WebSocket(`${server.url}ws?session=${SESSION_ID}`);
			ws.on("message", (raw) => {
				try {
					frames.push(JSON.parse(String(raw)) as Record<string, unknown>);
				} catch {
					// a broken frame fails the assertion below
				}
			});
			await new Promise<void>((resolve, reject) => {
				ws?.once("open", () => resolve());
				ws?.once("error", reject);
			});
			await waitFor(() => frames.some((frame) => frame["t"] === "queue_state"));
			const replayed = frames.find((frame) => frame["t"] === "queue_state");
			assert.deepEqual(replayed?.["steering"], ["sent before the restart"]);
			assert.deepEqual(replayed?.["followUp"], []);
		} finally {
			ws?.close();
			await server?.close();
			await hub.shutdown();
		}
	});

	it("treats a malformed record as absent instead of failing the attach replay", async () => {
		const paths = await fixtureRoot("pixip-queue-broken-");
		const first = await boot(paths);
		const file = queueFile(paths.dataDir, first.logicalId);
		await mkdir(join(paths.dataDir, "queue"), { recursive: true });
		await writeFile(file, "{not json");
		await first.hub.shutdown();

		const hub = hubFor(paths);
		const info = await hub.attach(SESSION_ID);
		try {
			assert.deepEqual(await queueFrame(hub, info.id), { t: "queue_state", steering: [], followUp: [] });
		} finally {
			await hub.shutdown();
		}
	});
});
