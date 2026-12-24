import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import {
	classifyModelEntrySupport,
	comparePiVersions,
	modelEntryTypeRequirement,
	parseComparablePiVersion,
} from "../src/backend.ts";
import { cleanupRoots, fixtureRoot, hubFor, spawns, waitFor } from "./helpers/harness.ts";

after(async () => {
	await cleanupRoots();
});

const TYPED_MODELS = JSON.stringify(
	{
		providers: {
			home: {
				baseUrl: "http://localhost:4000/v1",
				api: "openai-completions",
				apiKey: "home",
				models: [
					{ id: "gemma4" },
					{ type: "classifier", id: "decision", api: "typesafe-system-one" },
					{ type: "image", id: "painter", api: "pi-image" },
				],
			},
		},
	},
	null,
	2,
);

const UNKNOWN_MODELS = JSON.stringify({
	providers: {
		home: {
			models: [{ id: "chat-model" }, { type: "hologram", id: "future-model", api: "future-api" }],
		},
	},
});

async function agentDirWithModels(paths: Awaited<ReturnType<typeof fixtureRoot>>, content: string) {
	const agentDir = join(paths.dir, "agent-config");
	await mkdir(agentDir, { recursive: true });
	const path = join(agentDir, "models.json");
	await writeFile(path, content);
	return { agentDir, path };
}

describe("Pi typed model entry version policy", () => {
	it("requires Pi 1.11+ for classifier and image entries", () => {
		assert.equal(modelEntryTypeRequirement(undefined), undefined);
		assert.equal(modelEntryTypeRequirement("chat"), undefined);
		assert.equal(modelEntryTypeRequirement("classifier"), "1.11.0");
		assert.equal(modelEntryTypeRequirement("image"), "1.11.0");
		assert.equal(classifyModelEntrySupport("1.10.0", "classifier"), "unsupported");
		assert.equal(classifyModelEntrySupport("1.10.9", "image"), "unsupported");
		assert.equal(classifyModelEntrySupport("1.11.0", "classifier"), "supported");
		assert.equal(classifyModelEntrySupport("1.11.0-rc.1", "image"), "supported");
		assert.equal(classifyModelEntrySupport("1.12.0", "image"), "supported");
		assert.equal(classifyModelEntrySupport("1.11.0", "chat"), "supported");
		assert.equal(classifyModelEntrySupport("1.11.0", undefined), "supported");
		assert.equal(classifyModelEntrySupport(undefined, "classifier"), "unknown-version");
		assert.equal(classifyModelEntrySupport("fake-host", "classifier"), "uncomparable-version");
		assert.equal(classifyModelEntrySupport("1.11.0", "hologram"), "unknown-type");
	});

	it("compares semver-like Pi versions and ignores uncomparable strings", () => {
		assert.deepEqual(parseComparablePiVersion("v1.11.0+local"), [1, 11, 0]);
		assert.deepEqual(parseComparablePiVersion("1.10"), [1, 10, 0]);
		assert.equal(parseComparablePiVersion("fake-host"), undefined);
		assert.ok((comparePiVersions("1.10.0", "1.11.0") ?? 0) < 0);
		assert.equal(comparePiVersions("1.11.0", "1.11.0"), 0);
		assert.equal(comparePiVersions("fake-host", "1.11.0"), undefined);
	});
});

describe("models.json compatibility guard", () => {
	it("refuses a Pi 1.10 child when classifier or image entries are configured", async () => {
		const paths = await fixtureRoot("pixip-models-refuse-");
		const { agentDir, path } = await agentDirWithModels(paths, TYPED_MODELS);
		const logs: string[] = [];
		const hub = hubFor(
			paths,
			{ log: (message) => logs.push(message) },
			{ PI_CODING_AGENT_DIR: agentDir, FAKE_PI_VERSION: "1.10.0" },
		);
		try {
			await assert.rejects(
				() => hub.create(paths.dir),
				(error: Error) => {
					assert.match(error.message, /models\.json compatibility refused/);
					assert.match(error.message, /Pi 1\.10\.0/);
					assert.match(error.message, /classifier/);
					assert.match(error.message, /image/);
					assert.ok(error.message.includes(path));
					assert.match(error.message, /requires Pi 1\.11\.0\+/);
					return true;
				},
			);
			const records = await spawns(paths);
			assert.equal(
				records.some((record) => record["type"] === "spawn"),
				false,
				"the incompatible child is never spawned",
			);
		} finally {
			await hub.shutdown();
		}
	});

	it("loads compatible typed config unchanged on Pi 1.11+", async () => {
		const paths = await fixtureRoot("pixip-models-ok-");
		const { agentDir, path } = await agentDirWithModels(paths, TYPED_MODELS);
		const before = await readFile(path, "utf8");
		const hub = hubFor(paths, {}, { PI_CODING_AGENT_DIR: agentDir, FAKE_PI_VERSION: "1.11.0" });
		try {
			const created = await hub.create(paths.dir);
			assert.equal(created.backend?.piVersion, "1.11.0");
			assert.equal(created.backend?.compatibility?.status, "compatible");
			assert.deepEqual(created.backend?.compatibility?.issues, []);
			assert.equal(created.backend?.compatibility?.configPath, path);
			assert.equal(await readFile(path, "utf8"), before, "models.json is read-only");
			const records = await spawns(paths);
			assert.equal(
				records.some((record) => record["type"] === "spawn"),
				true,
			);
		} finally {
			await hub.shutdown();
		}
	});

	it("warns and continues for unknown future entry types", async () => {
		const paths = await fixtureRoot("pixip-models-future-");
		const { agentDir } = await agentDirWithModels(paths, UNKNOWN_MODELS);
		const logs: string[] = [];
		const hub = hubFor(
			paths,
			{ log: (message) => logs.push(message) },
			{ PI_CODING_AGENT_DIR: agentDir, FAKE_PI_VERSION: "1.10.0" },
		);
		try {
			const created = await hub.create(paths.dir);
			await waitFor(
				async () => (await hub.list()).find((entry) => entry.id === created.id)?.backend?.piVersion === "1.10.0",
			);
			const info = (await hub.list()).find((entry) => entry.id === created.id);
			assert.equal(info?.backend?.compatibility?.status, "warning");
			assert.equal(info?.backend?.compatibility?.issues[0]?.code, "unknown-entry-type");
			assert.match(info?.backend?.compatibility?.issues[0]?.message ?? "", /hologram/);
			assert.ok(logs.some((line) => /unknown models\.json entry type "hologram"/.test(line)));
			const records = await spawns(paths);
			assert.equal(
				records.some((record) => record["type"] === "spawn"),
				true,
			);
		} finally {
			await hub.shutdown();
		}
	});

	it("fails closed when a typed config's Pi version probe fails", async () => {
		const paths = await fixtureRoot("pixip-models-probe-fail-");
		const { agentDir, path } = await agentDirWithModels(paths, TYPED_MODELS);
		const logs: string[] = [];
		const hub = hubFor(
			paths,
			{ log: (message) => logs.push(message) },
			{ PI_CODING_AGENT_DIR: agentDir, FAKE_PI_VERSION_FAIL: "1" },
		);
		try {
			await assert.rejects(
				() => hub.create(paths.dir),
				(error: Error) => {
					assert.match(error.message, /models\.json compatibility refused/);
					assert.match(error.message, /version is unknown/);
					assert.ok(error.message.includes(path));
					return true;
				},
			);
			assert.ok(logs.some((line) => /pi version probe failed/.test(line)));
			const records = await spawns(paths);
			assert.equal(
				records.some((record) => record["type"] === "spawn"),
				false,
			);
		} finally {
			await hub.shutdown();
		}
	});

	it("warns and continues when a version string is present but uncomparable", async () => {
		const paths = await fixtureRoot("pixip-models-uncomparable-");
		const { agentDir } = await agentDirWithModels(paths, TYPED_MODELS);
		const logs: string[] = [];
		const hub = hubFor(
			paths,
			{ log: (message) => logs.push(message), versionProbe: () => Promise.resolve("fake-host") },
			{ PI_CODING_AGENT_DIR: agentDir },
		);
		try {
			const created = await hub.create(paths.dir);
			assert.equal(created.backend?.piVersion, "fake-host");
			assert.equal(created.backend?.compatibility?.status, "warning");
			assert.equal(created.backend?.compatibility?.issues[0]?.code, "version-uncomparable");
			assert.match(created.backend?.compatibility?.issues[0]?.message ?? "", /fake-host/);
			assert.ok(logs.some((line) => /cannot compare Pi version "fake-host"/.test(line)));
		} finally {
			await hub.shutdown();
		}
	});

	it("warns and continues for missing or malformed models.json", async () => {
		const paths = await fixtureRoot("pixip-models-malformed-");
		const { agentDir, path } = await agentDirWithModels(paths, "{ not json");
		const logs: string[] = [];
		const hub = hubFor(paths, { log: (message) => logs.push(message) }, { PI_CODING_AGENT_DIR: agentDir });
		try {
			const created = await hub.create(paths.dir);
			assert.equal(created.backend?.compatibility?.status, "warning");
			assert.equal(created.backend?.compatibility?.configPath, path);
			assert.equal(created.backend?.compatibility?.issues[0]?.code, "config-unreadable");
			assert.ok(logs.some((line) => /could not parse .*models\.json/.test(line)));
			const records = await spawns(paths);
			assert.equal(
				records.some((record) => record["type"] === "spawn"),
				true,
			);
		} finally {
			await hub.shutdown();
		}
	});
});
