import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, describe, it } from "node:test";

import type { Hub } from "../src/hub.ts";
import { CONTINUE_PROMPT } from "../src/hubLive.ts";
import { interruptedFile, readInterrupted, writeInterrupted } from "../src/recoveryStore.ts";
import { cleanupRoots, fixtureRoot, hubFor, infoEntry, sessionFile, spawns, waitFor } from "./helpers/harness.ts";
import type { TestPaths } from "./helpers/harness.ts";

after(async () => {
	await cleanupRoots();
});

const FAST = {
	// Two automatic attempts, quick enough for a test but still a bounded retry.
	recoveryBackoffMs: [20, 40],
	recoveryAttempts: 2,
	recoveryResetMs: 5000,
};

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Frame {
	t?: string;
	session?: { id?: string; state?: string; interrupted?: boolean; logicalId?: string };
	message?: string;
}

function collect(hub: Hub, id: string) {
	const frames: Frame[] = [];
	const unsubscribe = hub.subscribe(id, (raw) => {
		try {
			frames.push(JSON.parse(raw) as Frame);
		} catch {
			// assertions only need valid frames
		}
	});
	return { frames, unsubscribe };
}

const spawnCount = async (paths: TestPaths) =>
	(await spawns(paths)).filter((record) => record["type"] === "spawn").length;

const promptTexts = async (paths: TestPaths) =>
	(await spawns(paths)).filter((record) => record["type"] === "prompt").map((record) => String(record["text"] ?? ""));

const crashed = async (paths: TestPaths) => (await spawns(paths)).filter((record) => record["type"] === "crash").length;

describe("crash recovery", () => {
	it("reattaches after a mid-turn exit, marks the turn interrupted and continues once", async () => {
		const paths = await fixtureRoot("pixip-crash-");
		const file = await sessionFile(paths, [infoEntry("Crashy")]);
		const marker = `${paths.dir}/crash-once`;
		const hub = hubFor(paths, FAST, {
			FAKE_PI_CRASH: "prompt",
			FAKE_PI_CRASH_ONCE: marker,
			FAKE_PI_CRASH_DELAY_MS: "20",
		});
		try {
			const attached = await hub.attach(file.id);
			const logicalId = attached.logicalId ?? file.id;
			const { frames, unsubscribe } = collect(hub, file.id);

			await hub.prompt(file.id, "do the thing");
			await waitFor(
				() =>
					frames.some(
						(frame) => frame.t === "status" && frame.session?.interrupted === true && frame.session?.state === "idle",
					),
				3000,
			);
			assert.equal(await crashed(paths), 1);
			assert.ok((await spawnCount(paths)) >= 2, "the child was reattached");
			for (const record of (await spawns(paths)).filter((entry) => entry["type"] === "spawn")) {
				assert.deepEqual((record["args"] as string[]).slice(0, 5), [
					"--mode",
					"rpc",
					"--session-dir",
					paths.sessionsDir,
					"--session",
				]);
			}
			assert.ok(await readInterrupted(paths.dataDir, logicalId), "the marker was persisted");

			await hub.continueSession(file.id);
			await waitFor(async () => (await promptTexts(paths)).includes(CONTINUE_PROMPT), 2000);
			assert.equal(
				(await promptTexts(paths)).filter((text) => text === CONTINUE_PROMPT).length,
				1,
				"exactly one continuation prompt",
			);
			await assert.rejects(hub.continueSession(file.id), /no interrupted turn/);
			await waitFor(async () => !(await readInterrupted(paths.dataDir, logicalId)), 2000);
			unsubscribe();
		} finally {
			await hub.shutdown();
		}
	});

	it("stops after the retry limit and stays in error without a spawn loop", async () => {
		const paths = await fixtureRoot("pixip-crash-loop-");
		const file = await sessionFile(paths, [infoEntry("Loop")]);
		const hub = hubFor(paths, FAST, { FAKE_PI_CRASH: "ready", FAKE_PI_CRASH_DELAY_MS: "20" });
		try {
			await hub.attach(file.id);
			const { frames } = collect(hub, file.id);
			await waitFor(async () => (await crashed(paths)) >= 3, 3000);
			await waitFor(() => frames.some((frame) => frame.session?.state === "error"), 3000);
			// Original child plus exactly two automatic attempts, then nothing.
			const stopped = await spawnCount(paths);
			assert.equal(stopped, 3);
			await delay(150);
			assert.equal(await spawnCount(paths), stopped, "recovery stayed stopped");
			assert.equal(hub.liveState(file.id), null);
			assert.ok(
				frames.some((frame) => /automatic recovery stopped/.test(String(frame.message ?? ""))),
				"the user is told recovery gave up",
			);
			await assert.rejects(hub.continueSession(file.id), /not attached|no interrupted/);
		} finally {
			await hub.shutdown();
		}
	});

	it("does not recover an intentional stop or daemon shutdown", async () => {
		const paths = await fixtureRoot("pixip-crash-intentional-");
		const file = await sessionFile(paths, [infoEntry("Stopped")]);
		const hub = hubFor(paths, FAST, { FAKE_PI_IS_STREAMING: "1", FAKE_PI_CRASH: "" });
		try {
			const first = await hub.attach(file.id);
			assert.equal(first.state, "busy");
			const before = await spawnCount(paths);
			await hub.stop(file.id);
			await delay(150);
			assert.equal(await spawnCount(paths), before, "stop closed the child without a retry");

			// Busy child + daemon shutdown is intentional too.
			const second = await hub.attach(file.id);
			assert.equal(second.state, "busy");
			await hub.shutdown();
			await delay(150);
			assert.equal(await spawnCount(paths), before + 1, "shutdown spawned no replacement");
		} finally {
			await hub.shutdown();
		}
	});

	it("reattaches an idle crash without claiming an interrupted turn", async () => {
		const paths = await fixtureRoot("pixip-crash-idle-");
		const file = await sessionFile(paths, [infoEntry("Idle")]);
		const marker = `${paths.dir}/idle-crash-once`;
		const hub = hubFor(paths, FAST, {
			FAKE_PI_CRASH: "ready",
			FAKE_PI_CRASH_ONCE: marker,
			FAKE_PI_CRASH_DELAY_MS: "20",
		});
		try {
			const info = await hub.attach(file.id);
			const logicalId = info.logicalId ?? file.id;
			await waitFor(() => hub.liveState(file.id) === "idle" && true, 3000);
			await waitFor(async () => (await spawnCount(paths)) >= 2, 3000);
			assert.equal(await crashed(paths), 1);
			const list = await hub.list();
			const row = list.find((entry) => entry.id === file.id || entry.logicalId === logicalId);
			assert.equal(row?.interrupted, undefined);
			assert.equal(await readInterrupted(paths.dataDir, logicalId), undefined);
		} finally {
			await hub.shutdown();
		}
	});

	it("restores a persisted marker when the session attaches after a restart", async () => {
		const paths = await fixtureRoot("pixip-crash-marker-");
		const file = await sessionFile(paths, [infoEntry("Marker")]);
		const first = hubFor(paths);
		const info = await first.attach(file.id);
		const logicalId = info.logicalId ?? file.id;
		await first.shutdown();

		await writeInterrupted(new Map(), paths.dataDir, logicalId, "1");
		assert.ok(await readFile(interruptedFile(paths.dataDir, logicalId), "utf8"));

		const second = hubFor(paths);
		try {
			const reattached = await second.attach(file.id);
			assert.equal(reattached.logicalId, logicalId);
			assert.equal(reattached.interrupted, true);

			// An intentional stop keeps the marker; Continue may still attach once
			// because the user explicitly chose it.
			await second.stop(file.id);
			assert.equal(second.liveState(file.id), null);
			await second.continueSession(file.id);
			await waitFor(async () => !(await readInterrupted(paths.dataDir, logicalId)), 2000);
			assert.ok((await promptTexts(paths)).includes(CONTINUE_PROMPT));
		} finally {
			await second.shutdown();
		}
	});
});
