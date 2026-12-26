import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import type { SessionInfo } from "../src/wire.ts";
import {
	FIXTURE,
	cleanupRoots,
	fixtureRoot,
	hubFor,
	infoEntry,
	sessionFile,
	spawns,
	waitFor,
} from "./helpers/harness.ts";

after(async () => {
	await cleanupRoots();
});

function backendFor(list: SessionInfo[], id: string) {
	return list.find((info) => info.id === id)?.backend;
}

describe("Pi backend contract", () => {
	it("gives every RPC child baseline capabilities and probes its version once per command", async () => {
		const paths = await fixtureRoot("pixip-cap-baseline-");
		const hub = hubFor(paths);
		try {
			const first = await hub.create(paths.dir, "first");
			assert.equal(first.backend?.kind, "rpc");
			assert.equal(first.backend?.command, FIXTURE);
			assert.deepEqual(first.backend?.capabilities, ["rpc-v1", "print-titles"]);
			assert.equal(first.backend?.piVersion, undefined);

			await waitFor(async () => backendFor(await hub.list(), first.id)?.piVersion === "1.11.0");
			const probed = backendFor(await hub.list(), first.id);
			assert.equal(probed?.versionSource, "probe");

			const second = await hub.create(paths.dir, "second");
			await waitFor(async () => backendFor(await hub.list(), second.id)?.piVersion === "1.11.0");
			const probes = (await spawns(paths)).filter((record) => record["type"] === "version_probe");
			assert.equal(probes.length, 1, "version probe is cached by command path");
		} finally {
			await hub.shutdown();
		}
	});

	it("keeps baseline capabilities and logs once when the version probe fails", async () => {
		const paths = await fixtureRoot("pixip-cap-probe-fail-");
		const logs: string[] = [];
		const hub = hubFor(paths, { log: (message) => logs.push(message) }, { FAKE_PI_VERSION_FAIL: "1" });
		try {
			const created = await hub.create(paths.dir);
			assert.equal(created.backend?.kind, "rpc");
			assert.deepEqual(created.backend?.capabilities, ["rpc-v1", "print-titles"]);
			await waitFor(() => logs.some((line) => /pi version probe failed/.test(line)));
			const info = (await hub.list()).find((entry) => entry.id === created.id);
			assert.equal(info?.backend?.piVersion, undefined);
			assert.equal(logs.filter((line) => /pi version probe failed/.test(line)).length, 1);
		} finally {
			await hub.shutdown();
		}
	});

	it("always respawns a child from JSONL on reload", async () => {
		const paths = await fixtureRoot("pixip-cap-reload-rpc-");
		const file = await sessionFile(paths, [infoEntry("Gated reload")]);
		const hub = hubFor(paths);
		try {
			const attached = await hub.attach(file.id);
			assert.equal(attached.backend?.capabilities.includes("reload"), false);
			const results = await hub.reloadChildren();
			assert.equal(results[0]?.ok, true);
			const spawnRecords = (await spawns(paths)).filter((record) => record["type"] === "spawn");
			assert.equal(spawnRecords.length, 2, "the child was respawned from JSONL");
		} finally {
			await hub.shutdown();
		}
	});
});
