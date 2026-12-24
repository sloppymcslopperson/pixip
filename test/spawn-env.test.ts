import assert from "node:assert/strict";
import { chmod, mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { spawnEnv } from "../src/spawnEnv.ts";
import { cleanupRoots, tempRoot } from "./helpers/harness.ts";

after(async () => {
	await cleanupRoots();
});

describe("spawnEnv", () => {
	it("drops inherited Pi session identity and keeps the rest of the environment", async () => {
		const runtime = await tempRoot("pixip-runtime-owned-");
		const env = spawnEnv(undefined, {
			PATH: "/usr/bin",
			HOME: "/home/someone",
			XDG_RUNTIME_DIR: runtime,
			PI_SESSION_ID: "01a1fb3f-aaaa-7664-b952-f6673a2c7a8c",
			PI_SESSION_FILE: "/sessions/caller.jsonl",
			PI_MODEL: "some-model",
			ANTHROPIC_API_KEY: "secret",
			HTTPS_PROXY: "http://proxy.invalid:8080",
		});

		assert.equal("PI_SESSION_ID" in env, false);
		assert.equal("PI_SESSION_FILE" in env, false);
		assert.equal(env["PATH"], "/usr/bin");
		assert.equal(env["HOME"], "/home/someone");
		assert.equal(env["XDG_RUNTIME_DIR"], runtime);
		assert.equal(env["PI_MODEL"], "some-model");
		assert.equal(env["ANTHROPIC_API_KEY"], "secret");
		assert.equal(env["HTTPS_PROXY"], "http://proxy.invalid:8080");
	});

	it("lets explicit extras win, including a fresh session identity", async () => {
		const runtime = await tempRoot("pixip-runtime-owned-");
		const env = spawnEnv(
			{
				PIXIP_SESSION_ID: "logical-id",
				PIXIP_INSIDE: "1",
				PI_SESSION_FILE: "/sessions/explicit.jsonl",
			},
			{
				XDG_RUNTIME_DIR: runtime,
				PI_SESSION_ID: "caller-id",
				PI_SESSION_FILE: "/sessions/caller.jsonl",
			},
		);

		assert.equal(env["PI_SESSION_ID"], undefined);
		assert.equal(env["PI_SESSION_FILE"], "/sessions/explicit.jsonl");
		assert.equal(env["PIXIP_SESSION_ID"], "logical-id");
		assert.equal(env["PIXIP_INSIDE"], "1");
	});

	it("disables Pi-Bolt background auto-update for every child unless explicitly overridden", async () => {
		const runtime = await tempRoot("pixip-runtime-owned-");
		const env = spawnEnv({}, { XDG_RUNTIME_DIR: runtime, PIBOLT_NO_AUTO_UPDATE: "0" });
		assert.equal(env["PIBOLT_NO_AUTO_UPDATE"], "1");
		const overridden = spawnEnv({ PIBOLT_NO_AUTO_UPDATE: "0" }, { XDG_RUNTIME_DIR: runtime });
		assert.equal(overridden["PIBOLT_NO_AUTO_UPDATE"], "0");
	});

	it("keeps an owned XDG_RUNTIME_DIR", async () => {
		const home = await tempRoot("pixip-runtime-home-");
		const runtime = await tempRoot("pixip-runtime-owned-");
		const env = spawnEnv({}, { HOME: home, XDG_RUNTIME_DIR: runtime });
		assert.equal(env["XDG_RUNTIME_DIR"], runtime);
	});

	it("falls back to <data-dir>/run without touching $HOME or the inherited env", async () => {
		const home = await tempRoot("pixip-runtime-home-");
		const dataDir = await tempRoot("pixip-runtime-data-");
		const base = { HOME: home, XDG_RUNTIME_DIR: join(home, "missing") };
		const env = spawnEnv({}, base, dataDir);

		assert.equal(env["XDG_RUNTIME_DIR"], join(dataDir, "run"));
		assert.equal(base.XDG_RUNTIME_DIR, join(home, "missing"));
		assert.equal((await stat(join(dataDir, "run"))).mode & 0o777, 0o700);
		await assert.rejects(stat(join(home, ".run")));
	});

	it("repairs a <data-dir>/run with the wrong mode", async () => {
		const dataDir = await tempRoot("pixip-runtime-data-");
		await mkdir(join(dataDir, "run"), { mode: 0o755 });
		const env = spawnEnv({}, { HOME: "/nonexistent" }, dataDir);

		assert.equal(env["XDG_RUNTIME_DIR"], join(dataDir, "run"));
		assert.equal((await stat(join(dataDir, "run"))).mode & 0o777, 0o700);
	});

	it("refuses a <data-dir>/run that is not a directory", async () => {
		const dataDir = await tempRoot("pixip-runtime-data-");
		await writeFile(join(dataDir, "run"), "not a directory");

		assert.throws(() => spawnEnv({}, {}, dataDir), /exists but is not a directory/);
	});

	it("spawns with a read-only $HOME by keeping the runtime dir under the data dir", async () => {
		const home = await tempRoot("pixip-runtime-home-");
		const dataDir = await tempRoot("pixip-runtime-data-");
		await chmod(home, 0o500);
		try {
			const env = spawnEnv({}, { HOME: home }, dataDir);
			assert.equal(env["XDG_RUNTIME_DIR"], join(dataDir, "run"));
		} finally {
			await chmod(home, 0o700);
		}
	});

	it("uses a temp runtime dir when the caller has no data dir", async () => {
		const home = await tempRoot("pixip-runtime-home-");
		const env = spawnEnv({}, { HOME: home });

		assert.match(env["XDG_RUNTIME_DIR"] ?? "", /pixip-runtime-/);
		await assert.rejects(stat(join(home, ".run")));
	});
});
