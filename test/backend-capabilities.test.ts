import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import type { SessionInfo } from "../src/wire.ts";
import {
	FIXTURE,
	HOST_FIXTURE,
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

describe("Pi backend contract and capabilities", () => {
	it("consumes a valid hello as backend identity, version, and authoritative capabilities", async () => {
		const paths = await fixtureRoot("pixip-cap-hello-", { logName: "host.jsonl" });
		const hub = hubFor(paths, { piHostBin: HOST_FIXTURE, env: { FAKE_HOST_LOG: paths.logPath } });
		try {
			const created = await hub.create(paths.dir);
			assert.equal(created.backend?.kind, "pi-host");
			assert.equal(created.backend?.command, HOST_FIXTURE);
			assert.equal(created.backend?.protocol, 1);
			assert.equal(created.backend?.piVersion, "fake-host");
			assert.equal(created.backend?.versionSource, "hello");
			assert.deepEqual(created.backend?.capabilities, ["rpc-v1", "hello", "reload", "print-titles"]);

			const listed = (await hub.list()).find((info) => info.id === created.id);
			assert.deepEqual(listed?.backend, created.backend);
			assert.equal(
				(await spawns(paths)).some((record) => record["type"] === "version_probe"),
				false,
				"a hello version needs no probe",
			);
		} finally {
			await hub.shutdown();
		}
	});

	it("gives a no-hello RPC child baseline capabilities and probes its version once per command", async () => {
		const paths = await fixtureRoot("pixip-cap-baseline-");
		const hub = hubFor(paths);
		try {
			const first = await hub.create(paths.dir, "first");
			assert.equal(first.backend?.kind, "rpc");
			assert.equal(first.backend?.command, FIXTURE);
			assert.deepEqual(first.backend?.capabilities, ["rpc-v1", "print-titles"]);
			assert.equal(first.backend?.protocol, undefined);
			assert.equal(first.backend?.versionSource, undefined);

			await waitFor(async () => backendFor(await hub.list(), first.id)?.piVersion === "1.11.0");
			const probed = backendFor(await hub.list(), first.id);
			assert.equal(probed?.versionSource, "probe");
			assert.equal(probed?.capabilities.includes("reload"), false);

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

	it("falls back to the no-hello baseline when the host omits hello", async () => {
		const paths = await fixtureRoot("pixip-cap-no-hello-", { logName: "host.jsonl" });
		const hub = hubFor(paths, {
			piHostBin: HOST_FIXTURE,
			env: {
				FAKE_HOST_LOG: paths.logPath,
				FAKE_HOST_NO_HELLO: "1",
				FAKE_HOST_VERSION: "9.9.9",
			},
		});
		try {
			const created = await hub.create(paths.dir);
			assert.equal(created.backend?.kind, "pi-host");
			assert.deepEqual(created.backend?.capabilities, ["rpc-v1", "print-titles"]);
			assert.equal(created.backend?.protocol, undefined);
			await waitFor(async () => backendFor(await hub.list(), created.id)?.piVersion === "9.9.9");
			assert.equal(backendFor(await hub.list(), created.id)?.versionSource, "probe");
		} finally {
			await hub.shutdown();
		}
	});

	it("ignores an unsupported hello protocol with a warning and keeps the baseline", async () => {
		const paths = await fixtureRoot("pixip-cap-bad-hello-", { logName: "host.jsonl" });
		const logs: string[] = [];
		const hub = hubFor(
			paths,
			{ piHostBin: HOST_FIXTURE, log: (message) => logs.push(message) },
			{ FAKE_HOST_LOG: paths.logPath, FAKE_HOST_HELLO_PROTOCOL: "2" },
		);
		try {
			const created = await hub.create(paths.dir);
			assert.deepEqual(created.backend?.capabilities, ["rpc-v1", "print-titles"]);
			assert.equal(created.backend?.protocol, undefined);
			await waitFor(() => logs.some((line) => /unsupported protocol 2/.test(line)));
		} finally {
			await hub.shutdown();
		}
	});

	it("chooses respawn reload for a child without the reload capability", async () => {
		const paths = await fixtureRoot("pixip-cap-reload-rpc-");
		const file = await sessionFile(paths, [infoEntry("Gated reload")]);
		const hub = hubFor(paths);
		try {
			const attached = await hub.attach(file.id);
			assert.equal(attached.backend?.capabilities.includes("reload"), false);
			const results = await hub.reloadChildren();
			assert.equal(results[0]?.ok, true);
			assert.equal(results[0]?.migrated, true);
			const spawnRecords = (await spawns(paths)).filter((record) => record["type"] === "spawn");
			assert.equal(spawnRecords.length, 2, "the no-reload child was respawned from JSONL");
		} finally {
			await hub.shutdown();
		}
	});

	it("uses in-place reload when the child declares the reload capability", async () => {
		const paths = await fixtureRoot("pixip-cap-reload-host-", { logName: "host.jsonl" });
		const hub = hubFor(paths, { piHostBin: HOST_FIXTURE, env: { FAKE_HOST_LOG: paths.logPath } });
		try {
			const created = await hub.create(paths.dir);
			assert.equal(created.backend?.capabilities.includes("reload"), true);
			const results = await hub.reloadChildren();
			assert.equal(results[0]?.ok, true);
			assert.equal(results[0]?.migrated, undefined);
			const records = await spawns(paths);
			assert.equal(records.filter((record) => record["type"] === "spawn").length, 1);
			assert.equal(
				records.some((record) => record["type"] === "reload"),
				true,
			);
		} finally {
			await hub.shutdown();
		}
	});

	it("uses local fallback titles when hello does not declare print-titles", async () => {
		const paths = await fixtureRoot("pixip-cap-no-print-", { logName: "host.jsonl" });
		const logs: string[] = [];
		const hub = hubFor(
			paths,
			{ piHostBin: HOST_FIXTURE, log: (message) => logs.push(message) },
			{ FAKE_HOST_LOG: paths.logPath, FAKE_HOST_CAPABILITIES: '["reload"]' },
		);
		try {
			const created = await hub.create(paths.dir);
			assert.deepEqual(created.backend?.capabilities, ["rpc-v1", "hello", "reload"]);
			await hub.prompt(created.id, "Fix the login bug");
			await waitFor(
				async () => (await hub.list()).find((info) => info.id === created.id)?.name === "Fix the login bug",
			);
			assert.equal(
				(await spawns(paths)).some((record) => record["type"] === "title"),
				false,
			);
			assert.ok(logs.some((line) => /lacks print-titles/.test(line)));
		} finally {
			await hub.shutdown();
		}
	});
});
